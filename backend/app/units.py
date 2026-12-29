"""Unità di misura delle quantità di magazzino (audit D47).

Lotti e movimenti non hanno un'unità propria: la loro quantità è sempre nell'unità del prodotto
(`products.default_unit`). Una quantità scritta in un'altra unità va convertita prima di salvarla.
Si convertono solo unità della stessa grandezza (kg/g, l/ml): mai peso in volume o in pezzi.
Stesse regole in src/util/units.ts.
"""
from decimal import Decimal

from app.schemas.quantity import normalize_quantity

# Unità canonica -> (grandezza, fattore verso l'unità base).
_UNITS = {
    "kg": ("peso", Decimal(1000)),
    "g": ("peso", Decimal(1)),
    "l": ("volume", Decimal(1000)),
    "ml": ("volume", Decimal(1)),
    "pz": ("pezzi", Decimal(1)),
}
# default_unit è testo libero: scritture comuni della stessa unità.
_ALIASES = {
    "kg.": "kg", "chilogrammi": "kg", "chilogrammo": "kg",
    "gr": "g", "gr.": "g", "g.": "g", "grammi": "g", "grammo": "g",
    "lt": "l", "lt.": "l", "l.": "l", "litri": "l", "litro": "l",
    "ml.": "ml", "millilitri": "ml",
    "pz.": "pz", "pezzi": "pz", "pezzo": "pz",
}


class UnitConversionError(ValueError):
    """Quantità non esprimibile nell'unità del prodotto; il testo è per l'operatore."""


def canonical_unit(unit: str) -> str:
    """Forma canonica di un'unità nota; le altre tornano senza spazi e in minuscolo."""
    value = unit.strip().lower()
    return _ALIASES.get(value, value)


def is_known_unit(unit: str) -> bool:
    return canonical_unit(unit) in _UNITS


def convert_quantity(quantity: float, from_unit: str, to_unit: str) -> float:
    """`quantity` da `from_unit` a `to_unit`, con al massimo 3 decimali (numeric(14,3))."""
    source, target = canonical_unit(from_unit), canonical_unit(to_unit)
    if source == target:
        return quantity
    if source not in _UNITS or target not in _UNITS or _UNITS[source][0] != _UNITS[target][0]:
        raise UnitConversionError(
            f"il prodotto si misura in {to_unit.strip()}: una quantità in {from_unit.strip()} non si può convertire. "
            f"Scrivi la quantità in {to_unit.strip()} o scegli un altro prodotto"
        )
    converted = float(Decimal(str(quantity)) * _UNITS[source][1] / _UNITS[target][1])
    try:
        return normalize_quantity(converted)
    except ValueError as exc:
        raise UnitConversionError(
            f"{quantity:g} {source} in {target} ha più di 3 decimali: arrotonda la quantità"
        ) from exc
