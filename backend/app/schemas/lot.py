"""Pydantic schemas for Lot API."""
from pydantic import BaseModel, Field, model_validator
from typing import Optional

from app.schemas.quantity import Quantity
from datetime import datetime


def _check_expiry_choice(lot):
    if lot.no_expiry and lot.expiry_date is not None:
        raise ValueError("un lotto senza scadenza non può avere una data di scadenza")
    return lot


class LotBase(BaseModel):
    product_id: int = Field(..., description="ID del prodotto referenziato (obbligatorio)")
    supplier_id: Optional[int] = Field(None, description="ID del fornitore (opzionale)")
    quantity: Quantity = Field(..., ge=0, description="Quantità del lotto, >= 0")
    expiry_date: Optional[datetime] = Field(None, description="Data di scadenza (opzionale)")
    no_expiry: bool = Field(False, description="Senza scadenza, per scelta: alternativa a expiry_date (D66)")
    lot_number: str = Field(..., min_length=1, max_length=100, description="Numero di lotto, non vuoto")


class LotCreate(LotBase):
    @model_validator(mode="after")
    def _one_expiry_choice(self):
        return _check_expiry_choice(self)


class LotUpdate(BaseModel):
    product_id: Optional[int] = Field(None, description="ID del prodotto referenziato")
    supplier_id: Optional[int] = Field(None, description="ID del fornitore")
    quantity: Optional[Quantity] = Field(None, ge=0, description="Quantità del lotto, >= 0")
    expiry_date: Optional[datetime] = Field(None, description="Data di scadenza (toglie \"senza scadenza\")")
    no_expiry: Optional[bool] = Field(None, description="true = senza scadenza (toglie la data)")
    lot_number: Optional[str] = Field(None, min_length=1, max_length=100, description="Numero di lotto")

    @model_validator(mode="after")
    def _one_expiry_choice(self):
        return _check_expiry_choice(self)


class LotResponse(LotBase):
    id: int
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class LotListItem(BaseModel):
    id: int
    product_id: int
    supplier_id: Optional[int] = None
    supplier_name: Optional[str] = None
    quantity: float
    expiry_date: Optional[datetime] = None
    no_expiry: bool = False
    lot_number: str

    model_config = {"from_attributes": True}
