"""Pydantic schemas for Product API."""
from pydantic import BaseModel, Field, field_validator
from typing import List, Optional
from datetime import datetime

from app.models import ALLERGEN_CODES


def _check_allergens(values: Optional[List[str]]) -> Optional[List[str]]:
    """Codici dei 14 allergeni UE (PR-12a), senza duplicati, in ordine di elenco."""
    if values is None:
        return None
    unknown = sorted(set(values) - set(ALLERGEN_CODES))
    if unknown:
        raise ValueError(f"Allergeni sconosciuti: {', '.join(unknown)}")
    return [code for code in ALLERGEN_CODES if code in set(values)]


class ProductBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    sku: Optional[str] = Field(None, max_length=100)
    default_unit: str = Field(..., min_length=1, max_length=20)
    default_supplier_id: Optional[int] = None
    label_name: Optional[str] = Field(None, max_length=200, description="Nome in etichetta (default: name)")
    allergens: List[str] = Field(default_factory=list, description="Codici dei 14 allergeni UE")
    may_contain: List[str] = Field(default_factory=list, description="Tracce: \"può contenere\"")

    _allergens = field_validator("allergens", "may_contain")(_check_allergens)


class ProductCreate(ProductBase):
    pass


class ProductUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=200)
    sku: Optional[str] = Field(None, max_length=100)
    default_unit: Optional[str] = Field(None, min_length=1, max_length=20)
    default_supplier_id: Optional[int] = None
    label_name: Optional[str] = Field(None, max_length=200)
    allergens: Optional[List[str]] = None
    may_contain: Optional[List[str]] = None
    # Elenchi visti dal dispositivo che salva (D58), mai scritti: se nel DB sono cambiati la modifica
    # è rifiutata con 409. Assenti = nessun controllo.
    seen_allergens: Optional[List[str]] = None
    seen_may_contain: Optional[List[str]] = None

    _allergens = field_validator("allergens", "may_contain", "seen_allergens", "seen_may_contain")(_check_allergens)


class AllergensConfirm(BaseModel):
    """Conferma dell'elenco visto a schermo (D49): se nel DB è cambiato, la conferma è rifiutata."""
    allergens: List[str] = Field(..., description="Allergeni visti da chi conferma")
    may_contain: List[str] = Field(..., description="Tracce viste da chi conferma")
    no_allergens: bool = Field(False, description="Scelta esplicita \"nessun allergene\", obbligatoria se allergens è vuoto")

    _allergens = field_validator("allergens", "may_contain")(_check_allergens)


class ProductResponse(ProductBase):
    id: int
    allergens_verified_at: Optional[datetime] = None
    allergens_verified_by: Optional[int] = None
    # Nome utente di chi ha confermato: solo nel dettaglio e dopo una modifica o una conferma.
    allergens_verified_by_name: Optional[str] = None
    # Ha lotti o movimenti: l'unità non si cambia più (D68). Calcolato negli stessi casi del nome qui sopra.
    unit_locked: bool = False
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class ProductListItem(BaseModel):
    id: int
    name: str
    sku: Optional[str] = None
    default_unit: str
    default_supplier_id: Optional[int] = None
    default_supplier_name: Optional[str] = None
    label_name: Optional[str] = None
    allergens: List[str] = Field(default_factory=list)
    may_contain: List[str] = Field(default_factory=list)
    allergens_verified_at: Optional[datetime] = None

    model_config = {"from_attributes": True}
