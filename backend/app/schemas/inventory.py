"""Pydantic schemas for the read-only Inventory API (PR-6, audit D06)."""
from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel


class InventoryItem(BaseModel):
    """Una riga di inventario: un prodotto con giacenza derivata positiva."""

    product_id: int
    name: str
    sku: Optional[str] = None
    unit: str
    total_quantity: float
    unlotted_quantity: float
    lot_count: int
    earliest_expiry: Optional[datetime] = None


class InventoryLotRow(BaseModel):
    """Giacenza derivata di un lotto del prodotto (IN − OUT dei movimenti del lotto)."""

    lot_id: int
    lot_number: str
    quantity: float
    expiry_date: Optional[datetime] = None
    no_expiry: bool = False
    supplier_id: Optional[int] = None
    supplier_name: Optional[str] = None


class InventoryDetail(BaseModel):
    product_id: int
    name: str
    sku: Optional[str] = None
    unit: str
    total_quantity: float
    unlotted_quantity: float
    lots: List[InventoryLotRow]
