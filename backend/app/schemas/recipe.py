"""Schemi Pydantic di ricette e preparazioni (PR-12a, docs/design/recipes-labels-backend.md)."""
from datetime import date, datetime
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field, field_validator

from app.schemas.quantity import Quantity

ShelfLifePreset = Literal["3_days", "7_days", "2_years"]
LabelDateType = Literal["best_before", "use_by"]
StorageCondition = Literal["refrigerated", "dry_place"]


class RecipeIngredientIn(BaseModel):
    product_id: int = Field(..., description="Prodotto del magazzino")
    quantity: Quantity = Field(..., gt=0, description="Quantità per lotto di produzione")
    unit: str = Field(..., min_length=1, max_length=20)


class RecipeIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    description: Optional[str] = Field(None, max_length=5000)
    expected_yield: Quantity = Field(..., gt=0)
    yield_unit: str = Field(..., min_length=1, max_length=20)
    ingredients: List[RecipeIngredientIn] = Field(default_factory=list, max_length=200)

    @field_validator("name")
    @classmethod
    def strip_name(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Il nome non può essere vuoto")
        return v

    @field_validator("ingredients")
    @classmethod
    def unique_products(cls, v: List[RecipeIngredientIn]) -> List[RecipeIngredientIn]:
        ids = [i.product_id for i in v]
        if len(ids) != len(set(ids)):
            raise ValueError("Lo stesso prodotto compare più volte tra gli ingredienti")
        return v


class RecipeIngredientOut(BaseModel):
    id: int
    product_id: int
    product_name: str
    quantity: float
    unit: str
    position: int
    # Giacenza del prodotto (somma IN - OUT del ledger), nella sua unità: solo informativa.
    available_quantity: Optional[float] = None
    product_unit: Optional[str] = None


class RecipeListItem(BaseModel):
    id: int
    name: str
    description: Optional[str] = None
    expected_yield: float
    yield_unit: str
    ingredient_count: int
    archived_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime


class RecipeOut(RecipeListItem):
    ingredients: List[RecipeIngredientOut]
    preparation_count: int


class PreparationIn(BaseModel):
    produced_at: Optional[date] = Field(None, description="Data di produzione (default: oggi)")
    produced_quantity: Quantity = Field(..., gt=0)
    produced_unit: Optional[str] = Field(None, min_length=1, max_length=20, description="Default: unità di resa della ricetta")
    net_quantity_label: Optional[str] = Field(None, max_length=100)
    shelf_life_preset: ShelfLifePreset
    date_type: LabelDateType
    storage_condition: StorageCondition
    nutrition: Optional[Dict[str, float]] = Field(None, description="Valori nutrizionali facoltativi (Q-R9)")

    @field_validator("nutrition")
    @classmethod
    def known_nutrition_keys(cls, v: Optional[Dict[str, float]]) -> Optional[Dict[str, float]]:
        allowed = {"energyKj", "energyKcal", "fat", "saturates", "carbohydrate", "sugars", "protein", "salt"}
        if v is not None:
            unknown = set(v) - allowed
            if unknown:
                raise ValueError(f"Valori nutrizionali sconosciuti: {', '.join(sorted(unknown))}")
            if any(x < 0 for x in v.values()):
                raise ValueError("I valori nutrizionali non possono essere negativi")
        return v


class PreparationVoidIn(BaseModel):
    reason: str = Field(..., min_length=3, max_length=500)


class PreparationOut(BaseModel):
    id: int
    recipe_id: int
    lot_code: str
    produced_at: date
    expires_at: date
    produced_quantity: float
    produced_unit: str
    operator_name: str
    plant_code: str
    voided_at: Optional[datetime] = None
    void_reason: Optional[str] = None
    created_at: datetime
    # Dati dell'etichetta nella forma di RecipePreparation del frontend (immutabili).
    label: Dict[str, Any]
