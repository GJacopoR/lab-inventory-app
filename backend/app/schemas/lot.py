"""Pydantic schemas for Lot API."""
from pydantic import BaseModel, Field
from typing import Optional

from app.schemas.quantity import Quantity
from datetime import datetime


class LotBase(BaseModel):
    product_id: int = Field(..., description="ID del prodotto referenziato (obbligatorio)")
    supplier_id: Optional[int] = Field(None, description="ID del fornitore (opzionale)")
    quantity: Quantity = Field(..., ge=0, description="Quantità del lotto, >= 0")
    expiry_date: Optional[datetime] = Field(None, description="Data di scadenza (opzionale)")
    lot_number: str = Field(..., min_length=1, max_length=100, description="Numero di lotto, non vuoto")


class LotCreate(LotBase):
    pass


class LotUpdate(BaseModel):
    product_id: Optional[int] = Field(None, description="ID del prodotto referenziato")
    supplier_id: Optional[int] = Field(None, description="ID del fornitore")
    quantity: Optional[Quantity] = Field(None, ge=0, description="Quantità del lotto, >= 0")
    expiry_date: Optional[datetime] = Field(None, description="Data di scadenza")
    lot_number: Optional[str] = Field(None, min_length=1, max_length=100, description="Numero di lotto")


class LotResponse(LotBase):
    id: int
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class LotListItem(BaseModel):
    id: int
    product_id: int
    supplier_id: Optional[int] = None
    quantity: float
    expiry_date: Optional[datetime] = None
    lot_number: str

    model_config = {"from_attributes": True}
