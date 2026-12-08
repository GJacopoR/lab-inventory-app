"""Riconoscimento dei vincoli DB violati (PR-9, audit D08).

Gli endpoint che devono tradurre una violazione specifica in un 409 con contesto (es. il
lineIndex di create-lots) usano `violated_constraint`. Le violazioni non gestite finiscono
nell'handler globale di IntegrityError (409 `integrity_conflict`, app/main.py).
"""
from typing import Optional

from sqlalchemy.exc import IntegrityError

LOT_UNIQUE_CONSTRAINT = "uq_lots_product_id_lot_number"
SKU_UNIQUE_INDEX = "uq_products_sku_not_empty"


def violated_constraint(exc: IntegrityError) -> Optional[str]:
    """Nome del vincolo violato (asyncpg lo espone come `constraint_name`), se disponibile."""
    orig = exc.orig
    for candidate in (orig, getattr(orig, "__cause__", None)):
        name = getattr(candidate, "constraint_name", None)
        if name:
            return name
    text = str(orig) if orig is not None else ""
    for known in (LOT_UNIQUE_CONSTRAINT, SKU_UNIQUE_INDEX):
        if f'"{known}"' in text:
            return known
    return None
