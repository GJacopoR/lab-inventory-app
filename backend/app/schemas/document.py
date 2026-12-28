"""Pydantic schemas for Document API."""
from pydantic import BaseModel, Field
from typing import Optional, Literal, List
from datetime import datetime

from app.schemas.quantity import Quantity


class DocumentBase(BaseModel):
    file_name: str = Field(..., description="Nome del file del documento")
    stored_filename: str = Field(..., description="Nome file salvato su disco")
    storage_path: str = Field(..., description="Percorso relativo del file")
    mime_type: str = Field(..., description="Tipo MIME del file")
    file_size: int = Field(..., description="Dimensione in byte")
    file_hash: str = Field(..., description="Hash SHA-256 del contenuto")
    status: str = Field(default="draft", description="Stato del documento: draft o saved")


class DocumentUpdate(BaseModel):
    file_name: Optional[str] = Field(None, description="Nome del file del documento")
    status: Optional[str] = Field(None, description="Stato del documento: draft o saved")


class DocumentResponse(DocumentBase):
    id: int
    created_at: datetime
    updated_at: datetime

    # OCR result fields (populated by POST /documents/{id}/ocr)
    raw_text: Optional[str] = Field(None, description="Testo grezzo estratto dall'OCR")
    ocr_header_json: Optional[str] = Field(None, description="Header OCR serializzato in JSON")
    ocr_items_json: Optional[str] = Field(None, description="Righe OCR serializzate in JSON")
    ocr_engine: Optional[str] = Field(None, description="Motore OCR utilizzato")
    ocr_processing_ms: Optional[int] = Field(None, description="Tempo di elaborazione OCR in ms")
    ocr_error: Optional[str] = Field(None, description="Errore OCR se presente")

    # Review fields (populated by PUT /documents/{id}/review)
    review_version: int = Field(0, description="Versione della review (ottimismo lock)")
    has_review: bool = Field(False, description="True se il documento è stato revisionato")

    model_config = {"from_attributes": True}


class ReviewHeader(BaseModel):
    """Header revisionato dall'operatore.

    Campi noti opzionali con tipi controllati; campi extra sono ammessi
    (es. originalValues, isModified gestiti dal frontend).
    Nessuna regola di business: validazione strutturale solo a 14B.
    """
    documentNumber: Optional[str] = None
    documentDate: Optional[str] = None
    supplierName: Optional[str] = None
    notes: Optional[str] = None
    needsReview: Optional[bool] = None
    supplierNeedsReview: Optional[bool] = None
    supplierConfidence: Optional[str] = None
    supplierSource: Optional[str] = None
    recipientName: Optional[str] = None
    recipientConfidence: Optional[str] = None
    documentLotCode: Optional[str] = None
    documentLotCodeSource: Optional[str] = None
    documentLotCodeNeedsReview: Optional[bool] = None

    model_config = {"extra": "allow"}


class ReviewItem(BaseModel):
    """Singola riga revisionata dall'operatore.

    Campi noti con tipi controllati; campi extra sono ammessi
    (es. originalValues, isModified gestiti dal frontend).
    Nessuna regola di business: validazione strutturale solo a 14C.
    """
    productName: Optional[str] = None
    quantity: Optional[float] = None
    unit: Optional[str] = None
    lotCode: Optional[str] = None
    expiryDate: Optional[str] = None
    notes: Optional[str] = None
    confidence: Optional[Literal["high", "medium", "low"]] = None
    needsReview: Optional[bool] = None
    lotCodeNeedsReview: Optional[bool] = None
    lotCodeSource: Optional[str] = None
    suggestedLotCode: Optional[str] = None
    suggestedLotCodeSource: Optional[str] = None

    model_config = {"extra": "allow"}


class ReviewUpdate(BaseModel):
    """Corpo della richiesta PUT /documents/{id}/review."""

    header: ReviewHeader = Field(..., description="Header revisionato")
    items: List[ReviewItem] = Field(..., max_length=500, description="Righe revisionate (max 500)")
    version: int = Field(..., description="Versione attesa (letto dal client)")

    model_config = {"from_attributes": True}


class ReviewResponse(BaseModel):
    """Risposta GET /documents/{id}/review."""

    header: dict = Field(..., description="Header revisionato (JSON parsato)")
    items: List[dict] = Field(..., description="Righe revisionate (JSON parsato)")
    version: int = Field(..., description="Versione corrente della review")
    reviewed_at: Optional[datetime] = Field(None, description="Timestamp dell'ultima review")
    reviewed_by: Optional[int] = Field(None, description="ID utente che ha effettuato l'ultima review")

    model_config = {"from_attributes": True}


# Unità di misura valide (allineate con quelle gestite dal frontend OCR).
VALID_UNITS = {"kg", "g", "l", "ml", "pz"}


class NewProductInput(BaseModel):
    """Prodotto da creare ex-novo durante la creazione lotti da documento."""
    name: str = Field(..., min_length=1, max_length=200, description="Nome del prodotto")
    sku: Optional[str] = Field(None, max_length=100, description="SKU opzionale")
    unit: str = Field(..., min_length=1, max_length=20, description="Unità di misura predefinita")
    default_supplier_id: Optional[int] = Field(None, description="Fornitore predefinito opzionale")


class CreateLotItem(BaseModel):
    """Singola riga da convertire in lotto durante la creazione da documento."""
    lineIndex: int = Field(..., ge=0, description="Indice della riga nel documento (per errori)")
    productId: Optional[int] = Field(None, description="ID prodotto esistente (alternativa a newProduct)")
    newProduct: Optional[NewProductInput] = Field(None, description="Prodotto da creare (alternativa a productId)")
    lotNumber: Optional[str] = Field(None, max_length=100, description="Numero lotto (se omesso, generato)")
    quantity: Quantity = Field(..., description="Quantità del lotto")
    unit: str = Field(..., min_length=1, max_length=20, description="Unità di misura")
    expiryDate: Optional[str] = Field(None, description="Data di scadenza (ISO): obbligatoria, salvo noExpiry")
    noExpiry: bool = Field(False, description="Scelta esplicita \"senza scadenza\", alternativa a expiryDate (D66)")

    model_config = {"extra": "allow"}


class CreateLotsRequest(BaseModel):
    """Richiesta POST /documents/{id}/create-lots."""
    items: List[CreateLotItem] = Field(..., max_length=500, description="Righe da convertire in lotti (max 500)")
    supplierId: Optional[int] = Field(None, description="Fornitore comune opzionale a tutti i lotti")

    model_config = {"extra": "allow"}


class CreatedProduct(BaseModel):
    lineIndex: int
    productId: int
    name: str


class CreatedLot(BaseModel):
    lineIndex: int
    lotId: int
    lotNumber: str
    productId: int
    quantity: float
    unit: Optional[str] = None


class CreatedMovement(BaseModel):
    lineIndex: int
    movementId: int
    type: str
    quantity: float


class CreateLotsResponse(BaseModel):
    """Risposta POST /documents/{id}/create-lots."""
    documentId: int
    status: str = "linked"
    createdProducts: List[CreatedProduct]
    createdLots: List[CreatedLot]
    createdMovements: List[CreatedMovement]


class LotAlreadyExists(Exception):
    """Eccezione interna: lotto già esistente per (prodotto, numero lotto)."""
    def __init__(self, lot_number: str):
        self.lot_number = lot_number
        super().__init__(f"Lotto già esistente: {lot_number}")


class OCRExtractResponse(BaseModel):
    """Risposta OCR allineata al contratto docs/ocr-api-contract.md."""
    rawText: str = Field(..., description="Testo grezzo estratto dall'OCR")
    header: dict = Field(..., description="Header del documento estratto")
    items: list = Field(..., description="Righe di documento estratte")
    engine: str = Field(..., description="Motore OCR utilizzato")
    processingTimeMs: int = Field(..., description="Tempo di elaborazione in ms")


class DocumentListItem(BaseModel):
    id: int
    file_name: str
    status: str
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}
