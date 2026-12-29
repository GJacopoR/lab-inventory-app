"""Document CRUD API endpoints."""
import hashlib
import json
import logging
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import List, Optional

import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, status, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from sqlalchemy import and_, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user, require_capability
from app.config import settings
from app.database import get_db
from app.db_errors import LOT_UNIQUE_CONSTRAINT, SKU_UNIQUE_INDEX, violated_constraint
from app.storage import InvalidStoragePath, document_file_path, ensure_upload_dir
from app.units import UnitConversionError, canonical_unit, convert_quantity
from app.models import CapabilityEnum, Document, Lot, Movement, Product, Supplier, User
from app.schemas.document import (
    CreateLotsRequest,
    CreateLotsResponse,
    CreatedLot,
    CreatedMovement,
    CreatedProduct,
    DocumentListItem,
    DocumentResponse,
    DocumentUpdate,
    LotAlreadyExists,
    NewProductInput,
    OCRExtractResponse,
    ReviewResponse,
    ReviewUpdate,
    VALID_UNITS,
)

VALID_DOCUMENT_STATUSES = {"draft", "saved"}
# Stati in cui la review è modificabile (D04): dopo "linked" i lotti sono già stati creati,
# durante "processing" l'OCR è in corso.
REVIEWABLE_DOCUMENT_STATUSES = ("ocr_done", "reviewed")
REVIEW_BLOCKED_MESSAGES = {
    "linked": "Review non modificabile: i lotti di questo documento sono già stati creati.",
    "processing": "Review non modificabile: elaborazione OCR in corso per questo documento.",
}
# Carico annullato (D67): il documento resta "linked" e non si ricarica da qui.
VOIDED_LOAD_MESSAGE = "Il carico di questo documento è stato annullato: per rifarlo carica di nuovo il documento."
VALID_MIME_TYPES = {"application/pdf", "image/png", "image/jpeg"}
MAX_FILE_SIZE = 50 * 1024 * 1024  # 50 MB
# Limite ragionevole per il payload della review (circa 1 MB).
MAX_REVIEW_PAYLOAD_BYTES = 1024 * 1024
# Campi che il CRUD generico (PATCH /documents/{id}) non deve mai modificare:
# sono gestiti esclusivamente dagli endpoint OCR/review.
PROTECTED_DOCUMENT_FIELDS = {
    "status",
    "review_version",
    "reviewed_by",
    "reviewed_at",
    "reviewed_header_json",
    "reviewed_items_json",
    "raw_text",
    "ocr_header_json",
    "ocr_items_json",
    "ocr_engine",
    "ocr_processing_ms",
    "ocr_error",
    "created_at",
    "updated_at",
    "id",
}

# Margine (secondi) aggiunto al timeout di estrazione per considerare
# scaduto uno stato "processing" lasciato da un backend interrotto.
OCR_PROCESSING_EXPIRY_MARGIN_SECONDS = 30

logger = logging.getLogger("app.documents")

router = APIRouter(prefix="/documents", tags=["documents"])

# 413 e 422 come numeri: in starlette i nomi sono cambiati (HTTP_413_CONTENT_TOO_LARGE,
# HTTP_422_UNPROCESSABLE_CONTENT) e quelli vecchi sono deprecati; i valori funzionano con le
# versioni prima e dopo PR-11.
HTTP_413_TOO_LARGE = 413
HTTP_422_UNPROCESSABLE = 422


def _validate_document_status(status_value: Optional[str]) -> None:
    if status_value is not None and status_value.lower() not in VALID_DOCUMENT_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Stato documento non valido: usa 'draft' o 'saved'",
        )


@router.get("", response_model=List[DocumentListItem])
async def list_documents(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    search: Optional[str] = Query(None, description="Cerca per nome file"),
) -> List[DocumentListItem]:
    """List documents with optional search, pagination."""
    stmt = select(Document).order_by(Document.id)
    if search:
        stmt = stmt.where(Document.file_name.ilike(f"%{search}%"))
    stmt = stmt.offset(skip).limit(limit)
    result = await db.execute(stmt)
    documents = result.scalars().all()
    return [DocumentListItem.model_validate(doc) for doc in documents]


@router.get("/{document_id}", response_model=DocumentResponse)
async def get_document(
    document_id: int,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
) -> DocumentResponse:
    """Get a single document by ID."""
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")
    response = DocumentResponse.model_validate(document)
    # Il risultato OCR è di chi fa la revisione (canCreate, decisione Q14): lettura vede solo i
    # metadati, come per /ocr/result e /review (D55).
    if CapabilityEnum.CAN_CREATE not in current_user.get_capabilities():
        response.raw_text = response.ocr_header_json = response.ocr_items_json = None
    return response


# Un documento nasce solo da un file caricato: percorso e stato li decide il server, il tipo è uno
# dei VALID_MIME_TYPES. Il vecchio POST /documents, che li prendeva dal client, è stato tolto (D55).
@router.post("/upload", response_model=DocumentResponse, status_code=status.HTTP_201_CREATED)
async def upload_document(
    file: UploadFile = File(...),
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> DocumentResponse:
    """Upload a document file and store it on the local filesystem."""
    # Validate file type
    content_type = file.content_type or "application/octet-stream"
    if content_type not in VALID_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Tipo di file non supportato: {content_type}. Formati accettati: PDF, PNG, JPEG.",
        )

    # Read file content
    contents = await file.read()
    file_size = len(contents)

    # Validate file size
    if file_size > MAX_FILE_SIZE:
        raise HTTPException(
            status_code=HTTP_413_TOO_LARGE,
            detail=f"File troppo grande: {file_size} byte. Limite: {MAX_FILE_SIZE} byte.",
        )

    # Compute SHA-256 hash
    file_hash = hashlib.sha256(contents).hexdigest()

    # Generate safe stored filename: UUID + original extension
    original_filename = file.filename or "document.pdf"
    _, ext = os.path.splitext(original_filename)
    stored_filename = f"{uuid.uuid4().hex}{ext.lower()}"

    # Il file va nella cartella UPLOAD_DIR; nel DB resta il percorso logico "uploads/<nome>".
    upload_dir = ensure_upload_dir()
    storage_path = os.path.join("uploads", stored_filename)
    full_path = os.path.join(upload_dir, stored_filename)

    # Write file to disk
    with open(full_path, "wb") as f:
        f.write(contents)

    # Create document record
    document = Document(
        file_name=original_filename,
        stored_filename=stored_filename,
        storage_path=storage_path,
        mime_type=content_type,
        file_size=file_size,
        file_hash=file_hash,
        status="saved",
    )
    db.add(document)
    await db.commit()
    await db.refresh(document)
    return DocumentResponse.model_validate(document)


@router.get("/{document_id}/file")
async def get_document_file(
    document_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
):
    """Download/view a document file by ID."""
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")

    try:
        full_path = document_file_path(document.storage_path)
    except InvalidStoragePath:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Percorso file non valido.")

    if not os.path.exists(full_path):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File non trovato")

    # Il frontend apre il file nell'origine dell'app: mai HTML o altri tipi, che una riga creata
    # prima di D55 può ancora dichiarare (anche mime_type NULL: il tipo verrebbe dal nome).
    if document.mime_type not in VALID_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Tipo di file non consentito: si aprono solo PDF, PNG e JPEG.",
        )

    # inline: il browser mostra PDF e immagini invece di scaricarli (D41); no-store: è un
    # file autenticato, né il browser né un proxy lo conservano; nosniff: vale il tipo dichiarato.
    return FileResponse(
        path=full_path,
        media_type=document.mime_type,
        filename=document.file_name,
        content_disposition_type="inline",
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.post("/{document_id}/ocr", response_model=DocumentResponse, status_code=status.HTTP_200_OK)
async def run_ocr(
    document_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> DocumentResponse:
    """Esegue l'OCR sul file di un documento e persiste il risultato."""
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")

    # Idempotente: se OCR già completato (ocr_done o reviewed), restituisce il
    # risultato esistente senza rieseguire l'OCR e senza toccare originali,
    # stato di review né review_version.
    if document.ocr_header_json is not None:
        return DocumentResponse.model_validate(document)

    now = datetime.now(timezone.utc)
    expiry_seconds = settings.ocr_extract_timeout_seconds + OCR_PROCESSING_EXPIRY_MARGIN_SECONDS
    cutoff = now - timedelta(seconds=expiry_seconds)

    # 409 se OCR già in corso e non scaduto (controllo rapido prima dell'update atomico).
    if document.status == "processing" and document.updated_at and document.updated_at > cutoff:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Elaborazione OCR già in corso per questo documento.",
        )

    # Aggiornamento atomico dello stato a "processing": passa solo se il
    # documento non è già in elaborazione non scaduta. Questo evita la race
    # condition tra due richieste concorrenti sullo stesso documento.
    stmt = (
        update(Document)
        .where(Document.id == document_id)
        .where(
            or_(
                Document.status != "processing",
                and_(Document.status == "processing", Document.updated_at < cutoff),
            )
        )
        .values(status="processing", ocr_error=None, updated_at=now)
        .returning(Document)
    )
    result = await db.execute(stmt)
    await db.commit()
    updated_doc = result.scalar_one_or_none()
    if updated_doc is None:
        # Non è stato possibile impostare processing: gara con un'altra richiesta
        # (processing non scaduto) o documento scomparso.
        result2 = await db.execute(select(Document).where(Document.id == document_id))
        doc2 = result2.scalar_one_or_none()
        if not doc2:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Elaborazione OCR già in corso per questo documento.",
        )

    # Legge il file dallo storage con protezioni path traversal (C6).
    try:
        full_path = document_file_path(document.storage_path)
    except InvalidStoragePath:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Percorso file non valido.")
    if not os.path.exists(full_path):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File del documento non trovato")

    try:
        async with httpx.AsyncClient(timeout=settings.ocr_extract_timeout_seconds) as client:
            with open(full_path, "rb") as f:
                files = {"file": (document.file_name, f, document.mime_type)}
                resp = await client.post(f"{settings.ocr_service_url}/ocr/extract", files=files)

        if resp.status_code >= 400:
            # D42: 422 = il file non è elaborabile (cambiare file o foto), 502 = l'OCR non è
            # riuscito, 503 = OCR non raggiungibile, 504 = timeout. Prima ogni errore dell'OCR
            # diventava 502 "Servizio OCR non disponibile", anche per una foto troppo grande.
            code, detail = _ocr_error_detail(resp)
            document.status = "ocr_error"
            document.ocr_error = detail
            await db.commit()
            raise HTTPException(status_code=code, detail=detail)

        data = resp.json()

        document.raw_text = data.get("rawText")
        document.ocr_header_json = json.dumps(data.get("header")) if data.get("header") is not None else None
        document.ocr_items_json = json.dumps(data.get("items")) if data.get("items") is not None else None
        document.ocr_engine = data.get("engine")
        document.ocr_processing_ms = data.get("processingTimeMs")
        document.status = "ocr_done"
        document.ocr_error = None
        await db.commit()
        await db.refresh(document)
        return DocumentResponse.model_validate(document)

    except httpx.TimeoutException:
        document.status = "ocr_error"
        document.ocr_error = "Timeout nell'elaborazione OCR."
        await db.commit()
        raise HTTPException(status_code=status.HTTP_504_GATEWAY_TIMEOUT, detail="Timeout nell'elaborazione OCR.")
    except httpx.ConnectError:
        document.status = "ocr_error"
        document.ocr_error = "Servizio OCR non raggiungibile."
        await db.commit()
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Servizio OCR non raggiungibile.")
    except HTTPException:
        raise
    except Exception:
        document.status = "ocr_error"
        document.ocr_error = "Errore durante l'elaborazione OCR."
        await db.commit()
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Errore durante l'elaborazione OCR.")


_PIXELS_RE = re.compile(r"Image size \((\d+) pixels\) exceeds limit")


def _ocr_error_detail(resp: "httpx.Response") -> tuple:
    """Stato HTTP e messaggio per l'utente da una risposta di errore del servizio OCR.

    Il dettaglio grezzo dell'OCR si inoltra solo per i 4xx (messaggi sul file, già pensati per il
    client); per i 5xx mai (C4: niente percorsi interni né stack trace).
    """
    raw = ""
    try:
        raw = str(resp.json().get("detail") or "")
    except Exception:
        pass
    if 400 <= resp.status_code < 500:
        return HTTP_422_UNPROCESSABLE, raw[:300] or "File non elaborabile dal servizio OCR."
    pixels = _PIXELS_RE.search(raw)
    if pixels:
        megapixels = round(int(pixels.group(1)) / 1_000_000)
        return HTTP_422_UNPROCESSABLE, (
            f"Immagine troppo grande per l'OCR ({megapixels} megapixel): caricala a una risoluzione "
            "minore (fino a circa 170 megapixel; per i documenti bastano 12)."
        )
    return status.HTTP_502_BAD_GATEWAY, "Il servizio OCR non è riuscito a elaborare il documento."


@router.get("/{document_id}/ocr/result", response_model=OCRExtractResponse, status_code=status.HTTP_200_OK)
async def get_ocr_result(
    document_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> OCRExtractResponse:
    """Restituisce il risultato OCR salvato per un documento."""
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")

    if not document.ocr_header_json:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Risultato OCR non disponibile per questo documento.",
        )

    return OCRExtractResponse(
        rawText=document.raw_text or "",
        header=json.loads(document.ocr_header_json),
        items=json.loads(document.ocr_items_json) if document.ocr_items_json else [],
        engine=document.ocr_engine or "",
        processingTimeMs=document.ocr_processing_ms or 0,
    )


@router.put("/{document_id}/review", response_model=DocumentResponse, status_code=status.HTTP_200_OK)
async def save_review(
    document_id: int,
    review_in: ReviewUpdate,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> DocumentResponse:
    """Salva la review operatore sul risultato OCR (ottimismo lock su review_version)."""
    # 1. Carica il documento.
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")

    # 2. Stato: dopo "linked" (lotti creati) o durante "processing" la review è bloccata,
    # così un documento già caricato non può tornare "reviewed" ed essere ricaricato (D04).
    if document.status in REVIEW_BLOCKED_MESSAGES:
        voided = document.status == "linked" and await _load_voided(db, document_id)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=VOIDED_LOAD_MESSAGE if voided else REVIEW_BLOCKED_MESSAGES[document.status],
        )

    # L'OCR deve essere completato prima di poter revisionare.
    # Lo status puo' essere "ocr_done" o gia' "reviewed":
    # conta che esistano gli originali OCR.
    if not document.ocr_header_json:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="OCR non completato per questo documento.",
        )

    # 3. Validazione strutturale già effettuata da Pydantic (ReviewHeader, ReviewItem,
    #    con campi extra ammessi e max 500 item).

    # 4. Limite dimensione payload.
    payload_bytes = len(
        json.dumps({
            "header": review_in.header.model_dump(),
            "items": [item.model_dump() for item in review_in.items],
        }).encode("utf-8")
    )
    if payload_bytes > MAX_REVIEW_PAYLOAD_BYTES:
        raise HTTPException(
            status_code=HTTP_413_TOO_LARGE,
            detail=f"Payload review troppo grande: {payload_bytes} byte. Limite: {MAX_REVIEW_PAYLOAD_BYTES} byte.",
        )

    # 5. Update atomico con optimistic lock su review_version. La condizione sullo stato
    # chiude anche la gara con una create-lots concorrente (reviewed -> linked).
    now = datetime.now(timezone.utc)
    stmt = (
        update(Document)
        .where(Document.id == document_id)
        .where(Document.review_version == review_in.version)
        .where(Document.status.in_(REVIEWABLE_DOCUMENT_STATUSES))
        .values(
            reviewed_header_json=json.dumps(review_in.header.model_dump()),
            reviewed_items_json=json.dumps([item.model_dump() for item in review_in.items]),
            review_version=Document.review_version + 1,
            reviewed_by=current_user.id,
            reviewed_at=now,
            status="reviewed",
        )
        .returning(Document)
    )
    result = await db.execute(stmt)
    await db.commit()
    updated = result.scalar_one_or_none()
    if updated is None:
        # 0 righe aggiornate: versione obsoleta (stale) o gara concorrente.
        result2 = await db.execute(select(Document).where(Document.id == document_id))
        doc2 = result2.scalar_one_or_none()
        if not doc2:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")
        if doc2.status in REVIEW_BLOCKED_MESSAGES:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=REVIEW_BLOCKED_MESSAGES[doc2.status])
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Versione review obsoleta. Versione corrente: {doc2.review_version}",
        )

    return DocumentResponse.model_validate(updated)


@router.get("/{document_id}/review", response_model=ReviewResponse, status_code=status.HTTP_200_OK)
async def get_review(
    document_id: int,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> ReviewResponse:
    """Restituisce la review salvata per un documento."""
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")

    if not document.reviewed_header_json:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Review non disponibile per questo documento.",
        )

    return ReviewResponse(
        header=json.loads(document.reviewed_header_json),
        items=json.loads(document.reviewed_items_json) if document.reviewed_items_json else [],
        version=document.review_version,
        reviewed_at=document.reviewed_at,
        reviewed_by=document.reviewed_by,
    )


async def _load_voided(db: AsyncSession, document_id: int) -> bool:
    """True se dal documento è stata caricata merce e tutti i suoi movimenti sono annullati (D67)."""
    result = await db.execute(select(Movement.voided_at).where(Movement.document_id == document_id))
    voided = result.scalars().all()
    return bool(voided) and all(voided)


async def _build_create_lots_response(
    db: AsyncSession, document_id: int
) -> CreateLotsResponse:
    """Ricostruisce la risposta create-lots dai movimenti validi esistenti (documento già linked)."""
    result = await db.execute(
        select(Movement, Lot, Product)
        .join(Lot, Movement.lot_id == Lot.id, isouter=True)
        .join(Product, Lot.product_id == Product.id, isouter=True)
        .where(Movement.document_id == document_id, Movement.voided_at.is_(None))
        .order_by(Movement.id)
    )
    rows = result.all()
    created_lots: list[CreatedLot] = []
    created_movements: list[CreatedMovement] = []
    created_products_map: dict[int, CreatedProduct] = {}
    for idx, (movement, lot, product) in enumerate(rows):
        created_movements.append(
            CreatedMovement(
                lineIndex=idx,
                movementId=movement.id,
                type=movement.type,
                quantity=movement.quantity,
            )
        )
        if lot:
            created_lots.append(
                CreatedLot(
                    lineIndex=idx,
                    lotId=lot.id,
                    lotNumber=lot.lot_number,
                    productId=lot.product_id,
                    quantity=lot.quantity,
                    unit=None,
                )
            )
            if product and product.id not in created_products_map:
                created_products_map[product.id] = CreatedProduct(
                    lineIndex=idx,
                    productId=product.id,
                    name=product.name,
                )
    return CreateLotsResponse(
        documentId=document_id,
        status="linked",
        createdProducts=list(created_products_map.values()),
        createdLots=created_lots,
        createdMovements=created_movements,
    )


def _line_error(line_index: int, code: str, message: str) -> HTTPException:
    """422 legato a una riga: il frontend lo mostra sulla riga `lineIndex` (da 0)."""
    return HTTPException(
        status_code=HTTP_422_UNPROCESSABLE,
        detail={"code": code, "lineIndex": line_index, "message": f"Riga {line_index + 1}: {message}."},
    )


async def _lot_exists(db: AsyncSession, product_id: int, lot_number: str) -> bool:
    """Verifica applicativa (check-then-insert) di un lotto già esistente per (prodotto, numero)."""
    result = await db.execute(
        select(Lot.id).where(Lot.product_id == product_id, Lot.lot_number == lot_number).limit(1)
    )
    return result.first() is not None


async def _lock_voided_lot(db: AsyncSession, product_id: int, lot_number: str) -> Optional[Lot]:
    """Lotto esistente da riusare: ha movimenti e sono tutti annullati (D67). Altrimenti None.

    Dopo un carico annullato la stessa merce si ricarica con lo stesso numero di lotto. Lock nello
    stesso ordine di app.api.v1.movements (prodotto, poi lotto): niente stallo con uno scarico o un
    annullamento contemporaneo, e due carichi insieme non riusano entrambi il lotto.
    """
    await db.execute(select(Product.id).where(Product.id == product_id).with_for_update(read=True, key_share=True))
    result = await db.execute(
        select(Lot)
        .where(Lot.product_id == product_id, Lot.lot_number == lot_number)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    lot = result.scalar_one_or_none()
    if lot is None:
        return None
    voided = (await db.execute(select(Movement.voided_at).where(Movement.lot_id == lot.id))).scalars().all()
    return lot if voided and all(voided) else None


async def _create_lot_with_movement(
    db: AsyncSession,
    product_id: int,
    supplier_id: Optional[int],
    lot_number: str,
    quantity: float,
    unit: str,
    expiry_date: Optional[datetime],
    no_expiry: bool,
    document_id: int,
    note: Optional[str] = None,
    created_by: Optional[int] = None,
) -> tuple[Lot, Movement]:
    """Crea un lotto e il relativo movimento di carico (IN), in un'unica transazione.

    `quantity` è già nell'unità del prodotto (`unit`), vedi app.units.

    Solleva LotAlreadyExists se (product_id, lot_number) esiste già: prima con il controllo
    applicativo (primo filtro), poi con il vincolo UNIQUE del DB (migrazione 012), che copre
    anche due richieste concorrenti sullo stesso lotto. Un lotto con i soli movimenti annullati
    si riusa, con quantità, fornitore e scadenza del carico nuovo (D67).
    Usa flush (non commit) per permettere il rollback totale del chiamante.
    """
    # Primo filtro applicativo; il vincolo UNIQUE del DB resta la garanzia finale.
    if await _lot_exists(db, product_id, lot_number):
        lot = await _lock_voided_lot(db, product_id, lot_number)
        if lot is None:
            raise LotAlreadyExists(lot_number)
        lot.supplier_id = supplier_id
        lot.quantity = quantity
        lot.expiry_date = expiry_date
        lot.no_expiry = no_expiry
    else:
        lot = Lot(
            product_id=product_id,
            supplier_id=supplier_id,
            quantity=quantity,
            expiry_date=expiry_date,
            no_expiry=no_expiry,
            lot_number=lot_number,
        )
        db.add(lot)
    try:
        await db.flush()  # ottiene lot.id senza committare
    except IntegrityError as exc:
        if violated_constraint(exc) == LOT_UNIQUE_CONSTRAINT:
            raise LotAlreadyExists(lot_number) from exc
        raise

    movement = Movement(
        product_id=product_id,
        supplier_id=supplier_id,
        lot_id=lot.id,
        document_id=document_id,
        type="IN",
        quantity=quantity,
        note=note or f"Carico da documento {document_id}",
        created_by=created_by,
    )
    db.add(movement)
    await db.flush()  # ottiene movement.id
    return lot, movement


@router.post(
    "/{document_id}/create-lots",
    response_model=CreateLotsResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_lots(
    document_id: int,
    lots_in: CreateLotsRequest,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> CreateLotsResponse:
    """Crea lotti e movimenti di carico (IN) da un documento revisionato.

    Transazione atomica unica: prodotti nuovi + lotti + movimenti +
    transizione stato documento reviewed -> linked. Qualsiasi errore
    provoca rollback totale. L'idempotenza e' garantita dalla
    transizione atomica reviewed -> linked e da un documento gia'
    collegato che restituisce 200 con il risultato esistente, o 409
    se nel frattempo il carico e' stato annullato (D67).
    """
    # --- Carica documento ------------------------------------------------
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")

    # --- Se già collegato, restituisce esistente (idempotente) ---------
    if document.status == "linked":
        # Risposta persa e carico annullato nel frattempo: "lotti creati" sarebbe falso.
        if await _load_voided(db, document_id):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"code": "load_voided", "message": VOIDED_LOAD_MESSAGE},
            )
        response_data = await _build_create_lots_response(db, document_id)
        return JSONResponse(status_code=200, content=response_data.model_dump())

    # --- Deve essere in stato reviewed ----------------------------------
    if document.status != "reviewed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Documento non revisionato (stato attuale: {document.status})",
        )

    # --- Validazione business di tutti i item (prima di modificare DB) --
    validated_items: list[dict] = []
    for item in lots_in.items:
        if item.productId is not None and item.newProduct is not None:
            raise HTTPException(
                status_code=HTTP_422_UNPROCESSABLE,
                detail=f"Riga {item.lineIndex + 1}: specifica solo uno tra productId e newProduct",
            )
        if item.productId is None and item.newProduct is None:
            raise HTTPException(
                status_code=HTTP_422_UNPROCESSABLE,
                detail=f"Riga {item.lineIndex + 1}: specifica productId o newProduct",
            )
        if item.quantity is None or item.quantity <= 0:
            raise HTTPException(
                status_code=HTTP_422_UNPROCESSABLE,
                detail=f"Riga {item.lineIndex + 1}: quantità deve essere positiva",
            )
        if item.unit not in VALID_UNITS:
            raise HTTPException(
                status_code=HTTP_422_UNPROCESSABLE,
                detail=f"Riga {item.lineIndex + 1}: unità non valida '{item.unit}'",
            )
        expiry_dt: Optional[datetime] = None
        if item.expiryDate:
            try:
                expiry_dt = datetime.fromisoformat(item.expiryDate)
                # Un giorno senza ora è la mezzanotte UTC, qualunque sia il fuso della macchina: sul server
                # LAN (UTC) era già così, altrove il giorno salvato poteva essere quello prima.
                if expiry_dt.tzinfo is None:
                    expiry_dt = expiry_dt.replace(tzinfo=timezone.utc)
            except ValueError:
                raise HTTPException(
                    status_code=HTTP_422_UNPROCESSABLE,
                    detail=f"Riga {item.lineIndex + 1}: data di scadenza non valida",
                )
        # Scadenza obbligatoria oppure "senza scadenza" per scelta (D66): un lotto senza nessuna delle
        # due non verrebbe mai segnalato in scadenza e nessuno se ne accorgerebbe.
        if expiry_dt is not None and item.noExpiry:
            raise _line_error(item.lineIndex, "expiry_conflict", "indica la scadenza oppure «Senza scadenza», non entrambe")
        if expiry_dt is None and not item.noExpiry:
            raise _line_error(
                item.lineIndex, "expiry_missing",
                "indica la scadenza oppure scegli «Senza scadenza» (se non vedi questa scelta, aggiorna l'app)",
            )
        if item.newProduct is not None and canonical_unit(item.newProduct.unit) not in VALID_UNITS:
            raise _line_error(
                item.lineIndex, "invalid_unit",
                f"unità del nuovo prodotto non valida '{item.newProduct.unit}': usa kg, g, l, ml o pz",
            )
        lot_number = item.lotNumber or f"LOT-{document_id}-{item.lineIndex}"
        validated_items.append(
            {
                "lineIndex": item.lineIndex,
                "productId": item.productId,
                "newProduct": item.newProduct,
                "lotNumber": lot_number,
                "quantity": item.quantity,
                "unit": item.unit,
                "expiryDate": expiry_dt,
                "noExpiry": item.noExpiry,
            }
        )

    # --- Transizione atomica reviewed -> linked --------------------------
    now = datetime.now(timezone.utc)
    stmt = (
        update(Document)
        .where(Document.id == document_id)
        .where(Document.status == "reviewed")
        .values(status="linked", updated_at=now)
        .returning(Document)
    )
    result = await db.execute(stmt)
    if result.scalar_one_or_none() is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Documento già collegato o non più in stato reviewed",
        )

    # --- Crea prodotti, lotti e movimenti --------------------------------
    created_products: list[CreatedProduct] = []
    created_lots: list[CreatedLot] = []
    created_movements: list[CreatedMovement] = []

    for item in validated_items:
        product_id = item["productId"]
        if product_id is None:
            np = item["newProduct"]
            if np.default_supplier_id is not None:
                result = await db.execute(
                    select(Supplier).where(Supplier.id == np.default_supplier_id)
                )
                if result.scalar_one_or_none() is None:
                    raise HTTPException(
                        status_code=HTTP_422_UNPROCESSABLE,
                        detail=f"Riga {item['lineIndex'] + 1}: fornitore predefinito non esistente",
                    )
            product = Product(
                name=np.name,
                sku=np.sku,
                default_unit=canonical_unit(np.unit),
                default_supplier_id=np.default_supplier_id,
            )
            db.add(product)
            try:
                await db.flush()
            except IntegrityError as exc:
                if violated_constraint(exc) != SKU_UNIQUE_INDEX:
                    raise
                # Rollback totale tramite get_db (eccezione dell'endpoint).
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Riga {item['lineIndex'] + 1}: SKU già esistente '{np.sku}'",
                ) from exc
            product_id = product.id
            created_products.append(
                CreatedProduct(lineIndex=item["lineIndex"], productId=product_id, name=np.name)
            )

        # Valida che il prodotto esista. FOR KEY SHARE: l'unità letta qui non cambia fino al commit (D68);
        # senza, 5 kg convertiti mentre il Catalogo passa il prodotto a g diventerebbero 5 g.
        result = await db.execute(
            select(Product).where(Product.id == product_id).with_for_update(read=True, key_share=True)
        )
        product_row = result.scalar_one_or_none()
        if product_row is None:
            raise HTTPException(
                status_code=HTTP_422_UNPROCESSABLE,
                detail=f"Riga {item['lineIndex'] + 1}: prodotto non esistente",
            )

        # Lotto e movimento sono nell'unità del prodotto (D47): 500 g su un prodotto in kg = 0,5.
        product_unit = product_row.default_unit
        try:
            quantity = convert_quantity(item["quantity"], item["unit"], product_unit)
        except UnitConversionError as exc:
            raise _line_error(item["lineIndex"], "unit_mismatch", str(exc)) from exc
        note = f"Carico da documento {document_id}"
        if canonical_unit(item["unit"]) != canonical_unit(product_unit):
            note += f" ({item['quantity']:g} {item['unit']} nel documento)"

        # Valida fornitore comune se fornito.
        supplier_id = lots_in.supplierId
        if supplier_id is not None:
            result = await db.execute(select(Supplier).where(Supplier.id == supplier_id))
            if result.scalar_one_or_none() is None:
                raise HTTPException(
                    status_code=HTTP_422_UNPROCESSABLE,
                    detail="Fornitore comune non esistente",
                )

        try:
            lot, movement = await _create_lot_with_movement(
                db,
                product_id,
                supplier_id,
                item["lotNumber"],
                quantity,
                product_unit,
                item["expiryDate"],
                item["noExpiry"],
                document_id,
                note,
                created_by=current_user.id,
            )
        except LotAlreadyExists:
            # Rollback totale tramite get_db (eccezione dell'endpoint): nessun prodotto, lotto o
            # movimento creato e documento ancora "reviewed".
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Riga {item['lineIndex'] + 1}: lotto già esistente '{item['lotNumber']}'",
            )

        created_lots.append(
            CreatedLot(
                lineIndex=item["lineIndex"],
                lotId=lot.id,
                lotNumber=lot.lot_number,
                productId=product_id,
                quantity=lot.quantity,
                unit=product_unit,
            )
        )
        created_movements.append(
            CreatedMovement(
                lineIndex=item["lineIndex"],
                movementId=movement.id,
                type=movement.type,
                quantity=movement.quantity,
            )
        )

    await db.commit()

    return CreateLotsResponse(
        documentId=document_id,
        status="linked",
        createdProducts=created_products,
        createdLots=created_lots,
        createdMovements=created_movements,
    )


@router.patch("/{document_id}", response_model=DocumentResponse)
async def update_document(
    document_id: int,
    document_in: DocumentUpdate,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_EDIT)),
    db: AsyncSession = Depends(get_db),
) -> DocumentResponse:
    """Update an existing document."""
    result = await db.execute(select(Document).where(Document.id == document_id))
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")

    _validate_document_status(document_in.status)

    update_data = document_in.model_dump(exclude_unset=True)
    if "status" in update_data and update_data["status"] is not None:
        update_data["status"] = update_data["status"].lower()
    # I campi protetti non sono modificabili tramite il CRUD generico.
    for field, value in update_data.items():
        if field in PROTECTED_DOCUMENT_FIELDS:
            continue
        setattr(document, field, value)
    await db.commit()
    await db.refresh(document)
    return DocumentResponse.model_validate(document)


async def _file_used_by_others(db: AsyncSession, document_id: int, full_path: str) -> bool:
    """True se un altro documento indica lo stesso file (possibile per righe create prima di D55).

    Del percorso salvato conta solo il nome del file, come in document_file_path.
    """
    name = os.path.basename(full_path)
    result = await db.execute(
        select(Document.storage_path).where(
            Document.id != document_id, Document.storage_path.endswith(name, autoescape=True)
        )
    )
    return any(os.path.basename(path) == name for path in result.scalars())


@router.delete("/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(
    document_id: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete a document and its file.

    canDelete: qualsiasi documento. canCreate (operatore): solo un documento in "ocr_error"
    (D42), che non ha lotti e altrimenti resterebbe senza uscita in cronologia.
    Nessuno elimina un documento da cui è stata caricata merce: è la prova di origine (D67).
    """
    capabilities = current_user.get_capabilities()
    can_delete = CapabilityEnum.CAN_DELETE in capabilities
    if not can_delete and CapabilityEnum.CAN_CREATE not in capabilities:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Permesso richiesto: {CapabilityEnum.CAN_DELETE.value}")
    # Riga bloccata: un carico confermato nello stesso istante si vede nel controllo qui sotto.
    result = await db.execute(select(Document).where(Document.id == document_id).with_for_update())
    document = result.scalar_one_or_none()
    if not document:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Documento non trovato")
    if not can_delete and document.status != "ocr_error":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Puoi eliminare solo i documenti con errore OCR; per gli altri serve un amministratore.",
        )

    has_movements = (
        await db.execute(select(Movement.id).where(Movement.document_id == document_id).limit(1))
    ).first()
    if document.status == "linked" or has_movements:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "document_in_use",
                "message": "Il documento non si può eliminare: da qui è stata caricata della merce e resta per la "
                "tracciabilità. Se il carico è sbagliato, annulla i suoi movimenti.",
            },
        )

    # Il file sta solo dentro UPLOAD_DIR: un percorso non valido non cancella nulla.
    try:
        full_path = document_file_path(document.storage_path)
    except InvalidStoragePath:
        full_path = None

    await db.delete(document)
    await db.commit()

    # Solo a eliminazione confermata: se il commit fallisce il documento resta con il suo file (D67).
    # Un file usato da un altro documento resta.
    if full_path and os.path.exists(full_path) and not await _file_used_by_others(db, document_id, full_path):
        try:
            os.remove(full_path)
        except OSError as exc:
            logger.warning("Documento %s eliminato, file rimasto su disco: %s", document_id, type(exc).__name__)
