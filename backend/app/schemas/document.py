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

    model_config = {"from_attributes": True}


class DocumentListItem(BaseModel):
    id: int
    file_name: str
    status: str
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}
