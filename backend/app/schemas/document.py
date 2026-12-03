"""Pydantic schemas for Document API."""
from pydantic import BaseModel, Field
from typing import Optional, Literal, List
from datetime import datetime


class DocumentBase(BaseModel):
    file_name: str = Field(..., description="Nome del file del documento")
    stored_filename: str = Field(..., description="Nome file salvato su disco")
    storage_path: str = Field(..., description="Percorso relativo del file")
    mime_type: str = Field(..., description="Tipo MIME del file")
    file_size: int = Field(..., description="Dimensione in byte")
    file_hash: str = Field(..., description="Hash SHA-256 del contenuto")
    status: str = Field(default="draft", description="Stato del documento: draft o saved")


class DocumentCreate(DocumentBase):
    pass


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
