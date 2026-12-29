"""Schemi Pydantic di ricette e preparazioni (PR-12a, docs/design/recipes-labels-backend.md)."""
from datetime import date, datetime
from typing import Any, Dict, List, Literal, Optional

from pydantic import AwareDatetime, BaseModel, Field, field_validator, model_validator

from app.schemas.movement import VoidReason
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

    @model_validator(mode="after")
    def at_least_one_ingredient(self) -> "RecipeIn":
        # Una ricetta senza ingredienti produce etichette senza ingredienti né allergeni.
        # Validatore di modello: vale anche quando "ingredients" manca dal payload.
        if not self.ingredients:
            raise ValueError("La ricetta deve avere almeno un ingrediente")
        return self


class RecipeUpdateIn(RecipeIn):
    """Modifica: con `expected_updated_at` (l'`updated_at` letto aprendo la ricetta) il server rifiuta
    di sovrascrivere le modifiche fatte nel frattempo da altri (D53). Assente: nessun controllo."""
    expected_updated_at: Optional[AwareDatetime] = None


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
    # Allergeni del prodotto e loro verifica (D49): False = la preparazione verrebbe rifiutata.
    allergens: List[str] = Field(default_factory=list)
    may_contain: List[str] = Field(default_factory=list)
    allergens_verified: bool = False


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


class UsableLotOut(BaseModel):
    lot_id: int
    lot_number: str
    supplier_name: Optional[str] = None
    expiry_date: Optional[datetime] = None
    # Senza data e False = scadenza non indicata (D66).
    no_expiry: bool
    expired: bool
    # Giacenza del lotto (IN - OUT del ledger), nell'unità del prodotto.
    stock: float
    unit: str


class UsableLotsOut(BaseModel):
    """Lotti con giacenza di un ingrediente, nell'ordine in cui proporli (D69)."""
    product_id: int
    lots: List[UsableLotOut]


class IngredientLotsIn(BaseModel):
    product_id: int = Field(..., description="Ingrediente")
    lot_ids: List[int] = Field(..., max_length=100, description="Lotti di magazzino usati, anche nessuno")


class PreparationIn(BaseModel):
    produced_at: Optional[date] = Field(None, description="Data di produzione (default: oggi nel fuso del laboratorio)")
    produced_quantity: Quantity = Field(..., gt=0)
    produced_unit: Optional[str] = Field(None, min_length=1, max_length=20, description="Default: unità di resa della ricetta")
    net_quantity_label: Optional[str] = Field(None, max_length=100)
    shelf_life_preset: ShelfLifePreset
    date_type: LabelDateType
    storage_condition: StorageCondition
    nutrition: Optional[Dict[str, float]] = Field(None, description="Valori nutrizionali facoltativi (Q-R9)")
    ingredient_lots: Optional[List[IngredientLotsIn]] = Field(
        None, max_length=200, description="Lotti usati (D69): un ingrediente assente non ha il lotto indicato"
    )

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
    reason: VoidReason


class PreparationLotsIn(BaseModel):
    """Correzione dei lotti (D69): l'insieme nuovo intero e i lotti che chi corregge aveva davanti."""
    ingredient_lots: List[IngredientLotsIn] = Field(..., max_length=200)
    seen_lot_ids: List[int]


class IngredientLotOut(BaseModel):
    product_id: int
    product_name: str
    lot_id: int
    # Numero attuale del lotto e numero che aveva quando è stato indicato.
    lot_number: str
    recorded_lot_number: str
    # Quello del lotto, poi quelli dei suoi carichi validi se diversi.
    supplier_names: List[str]
    expiry_date: Optional[datetime] = None
    no_expiry: bool
    expired_when_used: bool
    # Carico annullato (D67) e non rifatto: quel giorno di produzione non risulta che il lotto ci fosse.
    load_voided: bool
    added_by_name: Optional[str] = None
    added_at: datetime


class RemovedLotOut(BaseModel):
    """Lotto tolto con una correzione e non più indicato nella preparazione."""
    product_id: int
    lot_id: int
    lot_number: str
    recorded_lot_number: str
    removed_by_name: Optional[str] = None
    removed_at: datetime

    model_config = {"from_attributes": True}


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
    voided_by_name: Optional[str] = None
    void_reason: Optional[str] = None
    created_at: datetime
    # Dati dell'etichetta nella forma di RecipePreparation del frontend (immutabili).
    label: Dict[str, Any]
    # Lotti degli ingredienti (D69), fuori dall'etichetta. Vuoto = non indicati, non "nessuno".
    ingredient_lots: List[IngredientLotOut]
    removed_lots: List[RemovedLotOut]
    # False se annullata o importata dal vecchio archivio (`imported`), che non ha prodotti reali.
    lots_editable: bool
    imported: bool


# --- Import una tantum dai browser (PR-12c, pagina Migrazione) -----------------------------------
class ImportIngredientIn(BaseModel):
    """Riga di una ricetta locale: il prodotto si abbina per nome esatto lato server."""
    product_name: str = Field(..., min_length=1, max_length=200)
    quantity: Quantity = Field(..., gt=0)
    unit: str = Field(..., min_length=1, max_length=20)


class ImportRecipeIn(BaseModel):
    legacy_id: str = Field(..., min_length=1, max_length=64, description="Id della ricetta in Dexie")
    name: str = Field(..., min_length=1, max_length=200)
    description: Optional[str] = Field(None, max_length=5000)
    expected_yield: Quantity = Field(..., gt=0)
    yield_unit: str = Field(..., min_length=1, max_length=20)
    ingredients: List[ImportIngredientIn] = Field(default_factory=list, max_length=200)


class ImportPreparationIn(BaseModel):
    legacy_id: str = Field(..., min_length=1, max_length=64, description="Id della preparazione in Dexie")
    recipe_legacy_id: str = Field(..., min_length=1, max_length=64)
    lot_code: str = Field(..., min_length=1, max_length=30)
    produced_at: date
    expires_at: date
    produced_quantity: Quantity = Field(..., gt=0)
    produced_unit: str = Field(..., min_length=1, max_length=20)
    net_quantity_label: Optional[str] = Field(None, max_length=100)
    shelf_life_preset: ShelfLifePreset
    date_type: LabelDateType
    storage_condition: StorageCondition
    operator_name: str = Field("", max_length=200)
    plant_code: str = Field("", max_length=50)
    created_at: Optional[datetime] = None
    snapshot: Dict[str, Any] = Field(..., description="Etichetta locale (RecipePreparation) così come stampata")

    @field_validator("snapshot")
    @classmethod
    def label_shape(cls, v: Dict[str, Any]) -> Dict[str, Any]:
        if not isinstance(v.get("foodNameSnapshot"), str) or not isinstance(v.get("ingredientSnapshot"), list):
            raise ValueError("Snapshot dell'etichetta non valido (foodNameSnapshot, ingredientSnapshot)")
        return v


class ImportIn(BaseModel):
    recipes: List[ImportRecipeIn] = Field(default_factory=list, max_length=1000)
    preparations: List[ImportPreparationIn] = Field(default_factory=list, max_length=500)


class ImportReport(BaseModel):
    recipes_created: int = 0
    recipes_existing: int = 0
    recipes_renamed: List[Dict[str, str]] = Field(default_factory=list)
    ingredients_unmatched: List[Dict[str, str]] = Field(default_factory=list)
    # Nomi delle ricette importate senza alcuna riga: da completare, il server non le prepara (D60).
    recipes_without_ingredients: List[str] = Field(default_factory=list)
    preparations_created: int = 0
    preparations_existing: int = 0
    preparations_without_recipe: List[str] = Field(default_factory=list)
    lot_codes_renamed: List[Dict[str, str]] = Field(default_factory=list)
