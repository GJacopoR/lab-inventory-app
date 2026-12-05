"""Pydantic schemas for Document API."""
from pydantic import BaseModel, Field
from typing import Optional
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
