"""Ricerca per numero di lotto (D69): "AB-1234/5" sul sacco è "ab 12345" per chi lo scrive al telefono."""
from sqlalchemy import case, func, or_

# Spazi, trattini (anche quelli lunghi che mettono i telefoni e l'OCR), barre, punti e trattini bassi.
# Stesso elenco in src/util/lotNumber.ts.
SEPARATORS = " \u00a0-\u2013\u2014/._"


def plain_number(text: str) -> str:
    """Il testo cercato, senza separatori."""
    return "".join(c for c in text if c not in SEPARATORS)


def _plain(number):
    return func.translate(number, SEPARATORS, "")


def number_contains(number, term: str):
    """Condizione: `number` (colonna) contiene il testo, senza badare a maiuscole e separatori."""
    return _plain(number).icontains(plain_number(term), autoescape=True)


def whole_number_first(term: str, *numbers):
    """Prima chi ha proprio quel numero: con venti più nuovi che lo contengono non si troverebbe mai.

    Quello scritto uguale viene prima di quello uguale solo senza separatori.
    """
    return case(
        (or_(*(func.lower(number) == func.lower(term) for number in numbers)), 0),
        (or_(*(func.lower(_plain(number)) == func.lower(plain_number(term)) for number in numbers)), 1),
        else_=2,
    )
