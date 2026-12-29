"""Schemi Pydantic della tracciabilità per lotto (D69)."""
from datetime import date, datetime
from typing import List, Optional

from pydantic import BaseModel


class TracedLot(BaseModel):
    lot_id: int
    lot_number: str
    product_id: int
    product_name: str
    supplier_name: Optional[str] = None
    expiry_date: Optional[datetime] = None
    # Senza data e False = scadenza non indicata (D66).
    no_expiry: bool
    # Il lotto ha solo movimenti annullati: la merce non risulta mai arrivata (D67).
    load_voided: bool

    model_config = {"from_attributes": True}


class FoundLot(TracedLot):
    # Numero indicato in una preparazione che corrisponde alla ricerca, se poi il lotto è stato corretto.
    recorded_lot_number: Optional[str] = None


class LotDetail(TracedLot):
    expired: bool
    stock: float
    unit: str


class TracedPreparation(BaseModel):
    id: int
    recipe_id: int
    # Nome stampato sull'etichetta: la ricetta può aver cambiato nome.
    recipe_name: str
    lot_code: str
    produced_at: date
    expires_at: date
    produced_quantity: float
    produced_unit: str
    operator_name: str
    voided_at: Optional[datetime] = None
    # Importata dal vecchio archivio: non ha i lotti degli ingredienti.
    imported: bool

    model_config = {"from_attributes": True}


class PreparationWithLot(TracedPreparation):
    # Numero che il lotto aveva quando è stato indicato.
    recorded_lot_number: str


class LotLoad(BaseModel):
    """Carico (movimento IN) del lotto, anche annullato."""
    movement_id: int
    created_at: datetime
    quantity: float
    document_id: Optional[int] = None
    document_name: Optional[str] = None
    created_by_name: Optional[str] = None
    voided_at: Optional[datetime] = None
    voided_by_name: Optional[str] = None
    void_reason: Optional[str] = None

    model_config = {"from_attributes": True}


class TraceabilitySearch(BaseModel):
    lots: List[FoundLot]
    more_lots: bool
    preparations: List[TracedPreparation]
    more_preparations: bool


class LotTrace(BaseModel):
    lot: LotDetail
    loads: List[LotLoad]
    # Elenchi di al massimo 200 righe; i totali contano tutto.
    preparations: List[PreparationWithLot]
    preparations_total: int
    # Preparazioni con il prodotto ma senza lotto indicato, prodotte da `possible_since` in poi, o che di
    # quel prodotto indicano solo lotti con il carico annullato, di qualunque giorno: potrebbero averlo usato. Un elenco vuoto qui sopra non basta a dire che il lotto non è stato usato.
    possible_since: date
    possible_preparations: List[TracedPreparation]
    possible_preparations_total: int
