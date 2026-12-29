"""Movement API endpoints. Un movimento non si elimina né si riscrive: si annulla (D67)."""
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import and_, case, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.auth.dependencies import require_capability
from app.config import settings
from app.database import get_db
from app.models import CapabilityEnum, Document, Movement, Product, Supplier, Lot, User
from app.schemas.movement import (
    MovementCreate,
    MovementListItem,
    MovementResponse,
    MovementUpdate,
    MovementVoidIn,
    StockItem,
    StockByDocument,
)
from app.units import canonical_unit

VALID_MOVEMENT_TYPES = {"IN", "OUT"}

# Tolleranza per il confronto tra Float: le quantità sono arrotondate a 6 decimali.
STOCK_DECIMALS = 6


def _stock_quantity_expr():
    """Giacenza derivata: somma IN meno somma OUT, senza gli annullati (stessa logica di GET /movements/stock)."""
    valid = Movement.voided_at.is_(None)
    return func.coalesce(
        func.sum(case((and_(valid, Movement.type == "IN"), Movement.quantity), else_=0.0))
        - func.sum(case((and_(valid, Movement.type == "OUT"), Movement.quantity), else_=0.0)),
        0.0,
    )


async def _bucket_stock(db: AsyncSession, product_id: int, lot_id: Optional[int]) -> float:
    """Giacenza della coppia (prodotto, lotto), come una riga di GET /movements/stock.

    Un movimento senza lotto appartiene alla riga (prodotto, lotto nullo): la giacenza
    caricata su un lotto non è disponibile per uno scarico senza lotto, altrimenti la
    riga senza lotto di /movements/stock diventerebbe negativa.
    """
    stmt = select(_stock_quantity_expr()).where(Movement.product_id == product_id)
    stmt = stmt.where(Movement.lot_id.is_(None) if lot_id is None else Movement.lot_id == lot_id)
    result = await db.execute(stmt)
    return float(result.scalar_one() or 0.0)


async def _lock_stock_buckets(db: AsyncSession, buckets) -> None:
    """Serializza le operazioni che riducono la giacenza (SELECT ... FOR UPDATE).

    Ordine fisso (prodotti per id, poi lotti per id) per evitare deadlock: il lock sul
    prodotto copre anche i movimenti senza lotto, quello sul lotto i movimenti del lotto.
    Il lock resta fino al commit/rollback della transazione corrente.
    """
    product_ids = sorted({b[0] for b in buckets if b[0] is not None})
    lot_ids = sorted({b[1] for b in buckets if b[1] is not None})
    if product_ids:
        await db.execute(
            select(Product.id).where(Product.id.in_(product_ids)).order_by(Product.id).with_for_update()
        )
    if lot_ids:
        await db.execute(select(Lot.id).where(Lot.id.in_(lot_ids)).order_by(Lot.id).with_for_update())


def _insufficient_stock(message: str, available: float, requested: float) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={
            "code": "insufficient_stock",
            "message": message,
            "available": round(available, STOCK_DECIMALS),
            "requested": round(requested, STOCK_DECIMALS),
        },
    )


def _plain(quantity: float) -> str:
    """Quantità per un messaggio: al massimo 3 decimali (come nel DB), con la virgola."""
    return f"{quantity:.3f}".rstrip("0").rstrip(".").replace(".", ",")


def _signed(type_value: str, quantity: float) -> float:
    return quantity if type_value == "IN" else -quantity


async def _ensure_no_negative_stock(db: AsyncSession, old: Optional[tuple], new: Optional[tuple], action: str) -> None:
    """Verifica che un annullamento non porti sotto zero nessuna riga di giacenza.

    old/new: (product_id, lot_id, type, quantity) del movimento prima e dopo
    (new=None per l'annullamento). Calcolo aritmetico sulla giacenza attuale, senza
    scrivere: in caso di rifiuto non c'è nulla da ripristinare.
    """
    buckets = {(m[0], m[1]) for m in (old, new) if m is not None}
    await _lock_stock_buckets(db, buckets)
    for bucket in sorted(buckets, key=lambda b: (b[0], b[1] if b[1] is not None else -1)):
        before = await _bucket_stock(db, bucket[0], bucket[1])
        after = before
        if old is not None and (old[0], old[1]) == bucket:
            after -= _signed(old[2], old[3])
        if new is not None and (new[0], new[1]) == bucket:
            after += _signed(new[2], new[3])
        if round(after, STOCK_DECIMALS) < 0:
            raise _insufficient_stock(
                f"Impossibile {action}: questa merce è già stata usata (ne restano {_plain(before)}, "
                f"da togliere {_plain(before - after)}). Annulla prima gli scarichi.",
                available=before,
                requested=before - after,
            )


async def _validate_document_ref(db: AsyncSession, document_id: Optional[int]) -> None:
    # 400 come per prodotto/fornitore/lotto di riferimento inesistenti (stesso endpoint).
    if document_id is None:
        return
    result = await db.execute(select(Document.id).where(Document.id == document_id))
    if result.scalar_one_or_none() is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Documento di riferimento non esistente",
        )


async def _movement_response(db: AsyncSession, movement: Movement) -> MovementResponse:
    """Movimento con i nomi di chi l'ha registrato e di chi l'ha annullato."""
    response = MovementResponse.model_validate(movement)
    user_ids = {movement.created_by, movement.voided_by} - {None}
    if user_ids:
        rows = await db.execute(select(User.id, User.username).where(User.id.in_(user_ids)))
        names = {user_id: username for user_id, username in rows.all()}
        response.created_by_name = names.get(movement.created_by)
        response.voided_by_name = names.get(movement.voided_by)
    return response


async def _lock_valid_movement(db: AsyncSession, movement_id: int) -> Movement:
    """Movimento da annullare o modificare, con la riga bloccata: 404 se manca, 409 se già annullato."""
    result = await db.execute(select(Movement).where(Movement.id == movement_id).with_for_update())
    movement = result.scalar_one_or_none()
    if not movement:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Movimento non trovato")
    if movement.voided_at is not None:
        raise _conflict("movement_voided", "Questo movimento è già stato annullato.")
    return movement


def _conflict(code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"code": code, "message": message})


router = APIRouter(prefix="/movements", tags=["movements"])


def _validate_movement_type(type_value: Optional[str]) -> None:
    if type_value is not None and type_value.upper() not in VALID_MOVEMENT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tipo movimento non valido: usa 'IN' o 'OUT'",
        )


@router.get("", response_model=List[MovementListItem])
async def list_movements(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    search: Optional[str] = Query(None, description="Cerca per tipo movimento"),
    product_id: Optional[int] = Query(None, description="Filtra per prodotto"),
    supplier_id: Optional[int] = Query(None, description="Filtra per fornitore"),
    lot_id: Optional[int] = Query(None, description="Filtra per lotto"),
    document_id: Optional[int] = Query(None, description="Filtra per documento di origine"),
    before_id: Optional[int] = Query(None, ge=1, description="Solo movimenti con id minore (pagina successiva)"),
    include_voided: bool = Query(True, description="false = senza i movimenti annullati"),
) -> List[MovementListItem]:
    """List movements, newest first, with optional search, pagination, and filters.

    Pagina successiva: `before_id` = id dell'ultima riga ricevuta. A differenza di `skip` non
    ripete righe se intanto arrivano movimenti nuovi in cima (D52). Gli annullati restano al loro
    posto, con autore, data e motivo (D67).
    """
    author, voider = aliased(User), aliased(User)
    stmt = (
        select(
            Movement.id,
            Movement.product_id,
            Movement.supplier_id,
            Movement.lot_id,
            Movement.document_id,
            Movement.type,
            Movement.quantity,
            Movement.note,
            Movement.created_at,
            Product.name.label("product_name"),
            Product.default_unit.label("product_unit"),
            Lot.lot_number,
            Supplier.name.label("supplier_name"),
            author.username.label("created_by_name"),
            Movement.voided_at,
            voider.username.label("voided_by_name"),
            Movement.void_reason,
        )
        .join(Product, Product.id == Movement.product_id)
        .outerjoin(Lot, Lot.id == Movement.lot_id)
        .outerjoin(Supplier, Supplier.id == Movement.supplier_id)
        .outerjoin(author, author.id == Movement.created_by)
        .outerjoin(voider, voider.id == Movement.voided_by)
    )
    if search:
        stmt = stmt.where(Movement.type.ilike(f"%{search}%"))
    if product_id is not None:
        stmt = stmt.where(Movement.product_id == product_id)
    if supplier_id is not None:
        stmt = stmt.where(Movement.supplier_id == supplier_id)
    if lot_id is not None:
        stmt = stmt.where(Movement.lot_id == lot_id)
    if document_id is not None:
        stmt = stmt.where(Movement.document_id == document_id)
    if before_id is not None:
        stmt = stmt.where(Movement.id < before_id)
    if not include_voided:
        stmt = stmt.where(Movement.voided_at.is_(None))
    stmt = stmt.order_by(Movement.id.desc()).offset(skip).limit(limit)
    result = await db.execute(stmt)
    return [MovementListItem.model_validate(row) for row in result.all()]


@router.get("/stock", response_model=List[StockItem])
async def read_stock(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    product_id: Optional[int] = Query(None, description="Filtra per prodotto"),
    lot_id: Optional[int] = Query(None, description="Filtra per lotto"),
) -> List[StockItem]:
    """Return derived stock per product/lot from movements.

    Stock is computed as sum of IN quantities minus sum of OUT quantities
    grouped by (product_id, lot_id). No automatic stock column is stored;
    this is a read-only derivation from the movement ledger. Voided movements never count (D67).
    """
    stmt = select(
        Movement.product_id,
        Movement.lot_id,
        func.sum(
            case((Movement.type == "IN", Movement.quantity), else_=0.0)
        ).label("in_qty"),
        func.sum(
            case((Movement.type == "OUT", Movement.quantity), else_=0.0)
        ).label("out_qty"),
        func.count(Movement.id).label("movements_count"),
        func.max(Movement.created_at).label("last_movement_at"),
    ).where(Movement.voided_at.is_(None))
    if product_id is not None:
        stmt = stmt.where(Movement.product_id == product_id)
    if lot_id is not None:
        stmt = stmt.where(Movement.lot_id == lot_id)
    stmt = stmt.group_by(Movement.product_id, Movement.lot_id)

    result = await db.execute(stmt)
    rows = result.all()
    return [
        StockItem(
            product_id=r.product_id,
            lot_id=r.lot_id,
            quantity=float((r.in_qty or 0.0) - (r.out_qty or 0.0)),
            movements_count=r.movements_count,
            last_movement_at=r.last_movement_at,
        )
        for r in rows
    ]


@router.get("/stock-by-document", response_model=List[StockByDocument])
async def read_stock_by_document(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    document_id: Optional[int] = Query(None, description="Filtra per documento specifico"),
) -> List[StockByDocument]:
    """Return derived stock per document from movements.

    For each document that has at least one linked movement, returns the
    total IN quantity, total OUT quantity, and net quantity
    (sum of IN minus sum of OUT). This is a read-only derivation from the
    movement ledger; no stock column is stored. Voided movements never count (D67).
    """
    stmt = select(
        Movement.document_id,
        func.sum(
            case((Movement.type == "IN", Movement.quantity), else_=0.0)
        ).label("total_in"),
        func.sum(
            case((Movement.type == "OUT", Movement.quantity), else_=0.0)
        ).label("total_out"),
        func.count(Movement.id).label("movements_count"),
        func.max(Movement.created_at).label("last_movement_at"),
    ).where(Movement.voided_at.is_(None)).group_by(Movement.document_id)

    if document_id is not None:
        stmt = stmt.where(Movement.document_id == document_id)

    result = await db.execute(stmt)
    rows = result.all()
    return [
        StockByDocument(
            document_id=r.document_id,
            document_number=None,
            total_in=float(r.total_in or 0.0),
            total_out=float(r.total_out or 0.0),
            net_quantity=float((r.total_in or 0.0) - (r.total_out or 0.0)),
            movements_count=r.movements_count,
            last_movement_at=r.last_movement_at,
        )
        for r in rows
    ]


@router.get("/{movement_id}", response_model=MovementResponse)
async def get_movement(
    movement_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
) -> MovementResponse:
    """Get a single movement by ID."""
    result = await db.execute(select(Movement).where(Movement.id == movement_id))
    movement = result.scalar_one_or_none()
    if not movement:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Movimento non trovato")
    return await _movement_response(db, movement)


@router.post("", response_model=MovementResponse, status_code=status.HTTP_201_CREATED)
async def create_movement(
    movement_in: MovementCreate,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> MovementResponse:
    """Create a new movement.

    `unit` è l'unità vista da chi scrive la quantità: se intanto è cambiata il movimento è rifiutato
    con 409, mai convertito (D70). Assente = nessun controllo (telefoni con l'app precedente).
    """
    _validate_movement_type(movement_in.type)
    movement_type = movement_in.type.upper()
    if movement_type == "OUT":
        # Lock di uno scarico presi subito e non dopo il KEY SHARE qui sotto: due scarichi che lo
        # avessero entrambi si aspetterebbero a vicenda per passare a FOR UPDATE (deadlock).
        await _lock_stock_buckets(db, {(movement_in.product_id, movement_in.lot_id)})

    # Validate product exists (mandatory). FOR KEY SHARE: l'unità letta qui non cambia fino al commit (D70).
    result = await db.execute(
        select(Product.id, Product.default_unit)
        .where(Product.id == movement_in.product_id)
        .with_for_update(read=True, key_share=True)
    )
    product = result.first()
    if product is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Prodotto di riferimento non esistente",
        )
    if movement_in.unit is not None and canonical_unit(movement_in.unit) != canonical_unit(product.default_unit):
        raise _conflict(
            "product_unit_changed",
            f"L'unità di questo prodotto è cambiata da {movement_in.unit.strip()} a {product.default_unit.strip()} "
            "mentre la finestra era aperta: controlla la quantità e salva di nuovo.",
        )

    # Validate supplier exists if provided (optional)
    if movement_in.supplier_id is not None:
        result = await db.execute(select(Supplier).where(Supplier.id == movement_in.supplier_id))
        if result.scalar_one_or_none() is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Fornitore di riferimento non esistente",
            )

    # Validate lot exists if provided (optional). Di un altro prodotto falserebbe la giacenza per (prodotto, lotto).
    if movement_in.lot_id is not None:
        result = await db.execute(
            select(Lot.product_id).where(Lot.id == movement_in.lot_id).with_for_update(read=True, key_share=True)
        )
        lot_product_id = result.scalar_one_or_none()
        if lot_product_id is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Lotto di riferimento non esistente",
            )
        if lot_product_id != movement_in.product_id:
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "lot_not_of_product",
                    "message": "Questo lotto è di un altro prodotto: scegli un lotto del prodotto indicato.",
                },
            )

    await _validate_document_ref(db, movement_in.document_id)

    if movement_type == "OUT":
        # Scarico: blocco con 409 se supera la giacenza della stessa riga (prodotto, lotto).
        # Il lock preso all'inizio serializza gli scarichi concorrenti fino al commit.
        available = await _bucket_stock(db, movement_in.product_id, movement_in.lot_id)
        if round(movement_in.quantity, STOCK_DECIMALS) > round(available, STOCK_DECIMALS):
            raise _insufficient_stock(
                "Giacenza insufficiente per lo scarico: disponibili "
                f"{round(available, STOCK_DECIMALS):g}, richiesti {round(movement_in.quantity, STOCK_DECIMALS):g}"
                + (" (lotto indicato)." if movement_in.lot_id is not None else " (movimenti senza lotto)."),
                available=available,
                requested=movement_in.quantity,
            )

    movement = Movement(
        product_id=movement_in.product_id,
        supplier_id=movement_in.supplier_id,
        lot_id=movement_in.lot_id,
        document_id=movement_in.document_id,
        type=movement_type,
        quantity=movement_in.quantity,
        note=movement_in.note,
        created_by=current_user.id,
    )
    db.add(movement)
    await db.commit()
    await db.refresh(movement)
    return await _movement_response(db, movement)


@router.patch("/{movement_id}", response_model=MovementResponse)
async def update_movement(
    movement_id: int,
    movement_in: MovementUpdate,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_EDIT)),
    db: AsyncSession = Depends(get_db),
) -> MovementResponse:
    """Cambia la nota: il resto di un movimento non si riscrive (D67).

    I valori uguali a quelli salvati sono accettati: chi rimanda la riga intera non viene rifiutato.
    """
    movement = await _lock_valid_movement(db, movement_id)
    update_data = movement_in.model_dump(exclude_unset=True)
    if update_data.get("type") is not None:
        update_data["type"] = update_data["type"].upper()
    if any(field != "note" and value != getattr(movement, field) for field, value in update_data.items()):
        raise _conflict(
            "movement_immutable",
            "Di un movimento si può cambiare solo la nota: per correggere il resto annullalo e registrane uno nuovo.",
        )
    if "note" in update_data:
        movement.note = update_data["note"]
    await db.commit()
    await db.refresh(movement)
    return await _movement_response(db, movement)


@router.post("/{movement_id}/void", response_model=MovementResponse)
async def void_movement(
    movement_id: int,
    data: MovementVoidIn,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_DELETE)),
    db: AsyncSession = Depends(get_db),
) -> MovementResponse:
    """Annulla un movimento (D67): resta in elenco con data, autore e motivo e non conta più nella giacenza."""
    movement = await _lock_valid_movement(db, movement_id)
    if movement.type == "IN":
        # Annullare un carico riduce la giacenza: non deve portarla sotto zero.
        await _ensure_no_negative_stock(
            db, (movement.product_id, movement.lot_id, movement.type, movement.quantity), None,
            "annullare il carico",
        )
    movement.voided_at = datetime.now(timezone.utc)
    movement.voided_by = current_user.id
    movement.void_reason = data.reason
    await db.commit()
    await db.refresh(movement)
    return await _movement_response(db, movement)


@router.delete("/{movement_id}", status_code=status.HTTP_409_CONFLICT)
async def delete_movement(
    movement_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_DELETE)),
) -> None:
    """Rifiuta sempre: resta per i telefoni con l'app vecchia, che mostrano questo messaggio."""
    raise _conflict(
        "movement_void_required",
        "I movimenti non si eliminano: si annullano con un motivo. Aggiorna l'app.",
    )
