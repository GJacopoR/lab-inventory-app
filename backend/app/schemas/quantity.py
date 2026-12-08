"""Quantità in ingresso (PR-9, audit D08).

Nel DB le quantità sono numeric(14,3). In ingresso restano numeri JSON (float), validati qui:
valori finiti, al massimo 11 cifre intere e 3 decimali. Il rumore della virgola mobile
(es. 0.1 + 0.2 = 0.30000000000000004) viene arrotondato a 3 decimali; un valore con più
decimali significativi (es. 1.2345) è rifiutato con 422 invece di essere arrotondato dal DB.
"""
import math
from typing import Annotated

from pydantic import AfterValidator

QUANTITY_DECIMALS = 3
QUANTITY_LIMIT = 10 ** 11
_FLOAT_NOISE = 1e-9


def normalize_quantity(value: float) -> float:
    if not math.isfinite(value):
        raise ValueError("la quantità deve essere un numero finito")
    if abs(value) >= QUANTITY_LIMIT:
        raise ValueError("la quantità supera il limite di 11 cifre intere")
    rounded = round(value, QUANTITY_DECIMALS)
    if abs(value - rounded) > _FLOAT_NOISE * max(1.0, abs(value)):
        raise ValueError(f"la quantità ammette al massimo {QUANTITY_DECIMALS} decimali")
    return rounded


Quantity = Annotated[float, AfterValidator(normalize_quantity)]
