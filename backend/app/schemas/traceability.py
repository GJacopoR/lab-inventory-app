"""Schemi Pydantic della tracciabilità per lotto (D69)."""
from datetime import date, datetime
from typing import List, Optional

from pydantic import BaseModel


class TracedLot(BaseModel):
    lot_id: int
    lot_number: str
    product_id: int
    product_name: str
    # Quello del lotto, poi quelli dei suoi carichi validi se diversi.
    supplier_names: List[str]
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


class PreparationWithoutLot(PreparationWithLot):
    """Preparazione che indicava il lotto, tolto con una correzione."""
    removed_by_name: Optional[str] = None
    removed_at: datetime


class LotUnload(BaseModel):
    """Uscita (movimento OUT) del lotto, non annullata: dove è andata la merce lo dice solo la nota."""
    movement_id: int
    created_at: datetime
    quantity: float
    note: Optional[str] = None
    created_by_name: Optional[str] = None

    model_config = {"from_attributes": True}


class LotLoad(BaseModel):
    """Carico (movimento IN) del lotto, anche annullato."""
    movement_id: int
    created_at: datetime
    quantity: float
    supplier_name: Optional[str] = None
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
    # Preparazioni da cui il lotto è stato tolto e che adesso non lo indicano.
    removed_from: List[PreparationWithoutLot]
    removed_from_total: int
    # Preparazioni con il prodotto che non indicano questo lotto ma potrebbero averlo usato: senza alcun
    # lotto del prodotto e prodotte da `possible_since` in poi; oppure, di qualunque giorno, con almeno un
    # lotto del prodotto che quel giorno non risulta arrivato (carico annullato e nessuno valido fino ad
    # allora), anche se gli altri c'erano. Senza questo elenco, `preparations` vuoto non dice che il lotto
    # non è stato usato.
    possible_since: date
    possible_preparations: List[TracedPreparation]
    possible_preparations_total: int
    # Una preparazione non scarica il magazzino: la merce venduta o ceduta si trova solo qui.
    unloads: List[LotUnload]
    unloads_total: int
