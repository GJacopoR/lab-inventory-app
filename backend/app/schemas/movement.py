"""Pydantic schemas for Movement API."""
from pydantic import BaseModel, Field, StringConstraints
from typing import Annotated, Optional

from app.schemas.quantity import Quantity
from datetime import datetime


class MovementBase(BaseModel):
    product_id: int = Field(..., description="ID del prodotto referenziato (obbligatorio)")
    supplier_id: Optional[int] = Field(None, description="ID del fornitore (opzionale)")
    lot_id: Optional[int] = Field(None, description="ID del lotto referenziato (opzionale)")
    document_id: Optional[int] = Field(None, description="ID del documento di origine (opzionale)")
    type: str = Field(..., min_length=1, max_length=10, description="Tipo movimento: IN o OUT")
    quantity: Quantity = Field(..., gt=0, description="Quantità del movimento, > 0")
    note: Optional[str] = Field(None, max_length=500, description="Nota opzionale")


class MovementCreate(MovementBase):
    # Unità vista a schermo accanto alla quantità (D70): si confronta con quella del prodotto, non si salva.
    unit: Optional[str] = Field(None, min_length=1, max_length=20, description="Unità vista da chi scrive la quantità")


class MovementUpdate(BaseModel):
    product_id: Optional[int] = Field(None, description="ID del prodotto referenziato")
    supplier_id: Optional[int] = Field(None, description="ID del fornitore")
    lot_id: Optional[int] = Field(None, description="ID del lotto referenziato")
    document_id: Optional[int] = Field(None, description="ID del documento di origine (opzionale)")
    type: Optional[str] = Field(None, min_length=1, max_length=10, description="Tipo movimento: IN o OUT")
    quantity: Optional[Quantity] = Field(None, gt=0, description="Quantità del movimento, > 0")
    note: Optional[str] = Field(None, max_length=500, description="Nota opzionale")


# Motivo di un annullamento: 3-500 caratteri senza contare gli spazi ai bordi (D67).
VoidReason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=500)]


class MovementVoidIn(BaseModel):
    reason: VoidReason


class MovementResponse(MovementBase):
    id: int
    created_at: datetime
    updated_at: datetime
    # Autore (None = sconosciuto) e annullamento (voided_at None = movimento valido).
    created_by_name: Optional[str] = None
    voided_at: Optional[datetime] = None
    voided_by_name: Optional[str] = None
    void_reason: Optional[str] = None

    model_config = {"from_attributes": True}


class MovementListItem(BaseModel):
    id: int
    product_id: int
    supplier_id: Optional[int] = None
    lot_id: Optional[int] = None
    document_id: Optional[int] = None
    type: str
    quantity: float
    note: Optional[str] = None
    created_at: datetime
    # Nomi letti con una join (D52): l'elenco si legge senza altre richieste.
    product_name: str
    product_unit: str
    lot_number: Optional[str] = None
    supplier_name: Optional[str] = None
    created_by_name: Optional[str] = None
    # Annullamento (D67): la riga resta in elenco ma non conta nella giacenza.
    voided_at: Optional[datetime] = None
    voided_by_name: Optional[str] = None
    void_reason: Optional[str] = None

    model_config = {"from_attributes": True}


class StockItem(BaseModel):
    product_id: int
    lot_id: Optional[int] = None
    quantity: float
    movements_count: int
    last_movement_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


class StockByDocument(BaseModel):
    document_id: Optional[int]
    document_number: Optional[str] = None
    total_in: float
    total_out: float
    net_quantity: float
    movements_count: int
    last_movement_at: Optional[datetime] = None

    model_config = {"from_attributes": True}

