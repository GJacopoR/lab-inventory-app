"""Controlli di integrità dei dati, in sola lettura (PR-9, audit D08).

Ogni controllo è una SELECT che conta le righe che violerebbero un vincolo della migrazione
012 e restituisce al massimo 10 id di esempio. Nessun controllo modifica dati: la sessione
gira in una transazione READ ONLY.

Le query funzionano sia prima della 012 (quantità `double precision`) sia dopo (`numeric`).
Usato da `python -m app.cli check-data` (e da `npm run e2e:db:check`) e dai test.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

SAMPLE_LIMIT = 10
QUANTITY_DECIMALS = 3
# Numeric(14, 3): al massimo 11 cifre intere.
QUANTITY_LIMIT = 10 ** 11
DOCUMENT_STATUSES = ("draft", "saved", "processing", "ocr_done", "ocr_error", "reviewed", "linked")
MOVEMENT_TYPES = ("IN", "OUT")


def _in_list(values: tuple[str, ...]) -> str:
    return ", ".join(f"'{v}'" for v in values)


def _out_of_range(col: str) -> str:
    return f"(abs({col}::float8) >= {QUANTITY_LIMIT} OR {col}::float8 = 'NaN'::float8)"


def _too_many_decimals(col: str) -> str:
    # CASE: il cast a numeric si valuta solo per valori finiti e nel limite.
    return (
        f"(CASE WHEN abs({col}::float8) < {QUANTITY_LIMIT} "
        f"THEN {col}::numeric <> round({col}::numeric, {QUANTITY_DECIMALS}) ELSE false END)"
    )


@dataclass(frozen=True)
class Check:
    key: str
    description: str
    # SELECT che restituisce una colonna `sample` per riga in violazione.
    rows_sql: str


CHECKS: tuple[Check, ...] = (
    Check(
        "lots_duplicate_product_lot_number",
        "Lotti duplicati per (product_id, lot_number): gruppi con più di un lotto (id dei lotti)",
        "SELECT string_agg(id::text, ',' ORDER BY id) AS sample FROM lots "
        "GROUP BY product_id, lot_number HAVING count(*) > 1 ORDER BY min(id)",
    ),
    Check(
        "products_duplicate_sku",
        "SKU duplicati non vuoti: gruppi con più di un prodotto (id dei prodotti)",
        "SELECT string_agg(id::text, ',' ORDER BY id) AS sample FROM products "
        "WHERE sku IS NOT NULL AND sku <> '' GROUP BY sku HAVING count(*) > 1 ORDER BY min(id)",
    ),
    Check(
        "movements_quantity_not_positive",
        "Movimenti con quantità <= 0 (id dei movimenti)",
        "SELECT id::text AS sample FROM movements WHERE quantity <= 0 ORDER BY id",
    ),
    Check(
        "movements_type_invalid",
        "Movimenti con tipo diverso da IN/OUT (id dei movimenti)",
        f"SELECT id::text AS sample FROM movements WHERE type NOT IN ({_in_list(MOVEMENT_TYPES)}) ORDER BY id",
    ),
    Check(
        "lots_quantity_negative",
        "Lotti con quantità < 0 (id dei lotti)",
        "SELECT id::text AS sample FROM lots WHERE quantity < 0 ORDER BY id",
    ),
    Check(
        "lots_quantity_too_many_decimals",
        f"Lotti con quantità con più di {QUANTITY_DECIMALS} decimali (id dei lotti)",
        f"SELECT id::text AS sample FROM lots WHERE {_too_many_decimals('quantity')} ORDER BY id",
    ),
    Check(
        "movements_quantity_too_many_decimals",
        f"Movimenti con quantità con più di {QUANTITY_DECIMALS} decimali (id dei movimenti)",
        f"SELECT id::text AS sample FROM movements WHERE {_too_many_decimals('quantity')} ORDER BY id",
    ),
    Check(
        "lots_quantity_out_of_range",
        "Lotti con quantità non finita o oltre 11 cifre intere (id dei lotti)",
        f"SELECT id::text AS sample FROM lots WHERE {_out_of_range('quantity')} ORDER BY id",
    ),
    Check(
        "movements_quantity_out_of_range",
        "Movimenti con quantità non finita o oltre 11 cifre intere (id dei movimenti)",
        f"SELECT id::text AS sample FROM movements WHERE {_out_of_range('quantity')} ORDER BY id",
    ),
    Check(
        "documents_status_invalid",
        "Documenti con stato fuori dall'insieme previsto (id dei documenti)",
        f"SELECT id::text AS sample FROM documents WHERE status NOT IN ({_in_list(DOCUMENT_STATUSES)}) ORDER BY id",
    ),
)


@dataclass
class CheckResult:
    key: str
    description: str
    count: int
    samples: list[str] = field(default_factory=list)


@dataclass
class DataReport:
    results: list[CheckResult]
    document_statuses: dict[str, int]
    movement_types: dict[str, int]
    revision: Optional[str]

    @property
    def violations(self) -> int:
        return sum(r.count for r in self.results)


async def run_checks(conn: AsyncConnection) -> DataReport:
    """Esegue tutti i controlli in una transazione READ ONLY. Non modifica nulla."""
    await conn.execute(text("SET TRANSACTION READ ONLY"))
    results: list[CheckResult] = []
    for check in CHECKS:
        count = (await conn.execute(text(f"SELECT count(*) FROM ({check.rows_sql}) AS v"))).scalar_one()
        samples = (
            (await conn.execute(text(f"{check.rows_sql} LIMIT {SAMPLE_LIMIT}"))).scalars().all() if count else []
        )
        results.append(CheckResult(check.key, check.description, int(count), list(samples)))

    statuses = dict(
        (await conn.execute(text("SELECT status, count(*) FROM documents GROUP BY status ORDER BY status"))).all()
    )
    types = dict((await conn.execute(text("SELECT type, count(*) FROM movements GROUP BY type ORDER BY type"))).all())
    has_version = (
        await conn.execute(text("SELECT to_regclass('public.alembic_version') IS NOT NULL"))
    ).scalar_one()
    revision = (
        (await conn.execute(text("SELECT version_num FROM alembic_version"))).scalar_one_or_none()
        if has_version
        else None
    )
    return DataReport(results, statuses, types, revision)


def format_report(report: DataReport, database: str) -> str:
    """Testo del rapporto: nessun segreto, solo nome del DB, conteggi e id."""
    lines = [f"Controllo dati (sola lettura) sul database {database!r}, revisione Alembic {report.revision}"]
    for r in report.results:
        mark = "OK " if r.count == 0 else "KO "
        lines.append(f"  {mark} {r.key}: {r.count}  — {r.description}")
        if r.samples:
            lines.append(f"       esempi (max {SAMPLE_LIMIT}): {' | '.join(r.samples)}")
    lines.append("  Valori di documents.status: " + (", ".join(f"{k}={v}" for k, v in report.document_statuses.items()) or "nessun documento"))
    lines.append("  Valori di movements.type: " + (", ".join(f"{k}={v}" for k, v in report.movement_types.items()) or "nessun movimento"))
    if report.violations:
        lines.append(f"ESITO: {report.violations} violazioni. La migrazione 012 si fermerebbe: correggere i dati prima dell'upgrade.")
    elif report.revision and report.revision >= "012":
        lines.append("ESITO: nessuna violazione. I vincoli della migrazione 012 sono già applicati e rispettati.")
    else:
        lines.append("ESITO: nessuna violazione. La migrazione 012 può essere applicata.")
    return "\n".join(lines)
