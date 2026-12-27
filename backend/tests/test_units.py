"""Conversione delle unità di magazzino (audit D47). Stessi casi in src/util/units.test.ts."""
import pytest

from app.units import UnitConversionError, canonical_unit, convert_quantity


@pytest.mark.parametrize("quantity, source, target, expected", [
    (500, "g", "kg", 0.5),
    (0.5, "kg", "g", 500),
    (1500, "ml", "l", 1.5),
    (0.33, "l", "ml", 330),
    (1, "g", "kg", 0.001),
    (12, "pz", "pezzi", 12),
    (2, "kg", " Kg ", 2),
    (250, "gr", "KG", 0.25),
    (6.5, "kg", "kg", 6.5),
    (3, "cartoni", "cartoni", 3),
])
def test_convert(quantity, source, target, expected):
    assert convert_quantity(quantity, source, target) == expected


@pytest.mark.parametrize("quantity, source, target", [
    (20, "pz", "kg"), (1, "kg", "l"), (1, "ml", "g"), (3, "cartoni", "pz"), (3, "pz", "cartoni"),
    (0.5, "g", "kg"), (1.5, "ml", "l"),
])
def test_not_convertible(quantity, source, target):
    with pytest.raises(UnitConversionError):
        convert_quantity(quantity, source, target)


def test_canonical_unit():
    assert [canonical_unit(u) for u in (" KG", "Litri", "gr.", "Pezzi", "Cartoni ")] == ["kg", "l", "g", "pz", "cartoni"]
