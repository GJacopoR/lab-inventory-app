"""Migrazione 012 (vincoli DB, quantità numeric) e controllo dati in sola lettura (PR-9, D08).

Girano sul DB di test inventory_test: portano lo schema indietro (011 o base) e lo
riportano alla head; in ogni caso, anche se un'asserzione fallisce, lo schema torna alla head
per i test successivi. Alembic gira in un sottoprocesso, come in produzione.
"""
import os
import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

BACKEND_DIR = Path(__file__).resolve().parents[1]
REV_011 = "011_review_document_fields"
REV_012 = "012_db_constraints"


def _head_revision() -> str:
    """Head attuale della catena Alembic (dopo la 012 ne arrivano altre, es. 013 in PR-12a)."""
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    return ScriptDirectory.from_config(Config(str(BACKEND_DIR / "alembic.ini"))).get_current_head()


REV_HEAD = _head_revision()


def _run(database_url: str, *args: str) -> subprocess.CompletedProcess:
    env = {**os.environ, "DATABASE_URL": database_url, "ENVIRONMENT": "test",
           "JWT_SECRET": "test-secret-key-for-testing-only-32chars"}
    return subprocess.run([sys.executable, "-m", *args], cwd=BACKEND_DIR, env=env, capture_output=True, text=True)


def _alembic(database_url: str, *args: str) -> subprocess.CompletedProcess:
    return _run(database_url, "alembic", *args)


def _ok(result: subprocess.CompletedProcess) -> None:
    assert result.returncode == 0, f"{result.args}:\n{result.stdout[-2000:]}\n{result.stderr[-3000:]}"


async def _sql(statement: str, params: dict = None):
    """Una connessione nuova per istruzione (NullPool): lo schema cambia tra un passo e l'altro
    e asyncpg non deve riusare piani di query preparati sulla struttura precedente."""
    from app.config import settings

    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    try:
        async with engine.begin() as conn:
            result = await conn.execute(text(statement), params or {})
            return result.all() if result.returns_rows else None
    finally:
        await engine.dispose()


async def _scalar(statement: str):
    return (await _sql(statement))[0][0]


async def _restore_head(database_url: str) -> None:
    """Svuota le tabelle (eventuali dati non validi) e riporta lo schema alla head."""
    from app.models import Base

    if await _scalar("SELECT version_num FROM alembic_version") != REV_HEAD:
        # Solo le tabelle che esistono alla revisione corrente (es. a 011 mancano quelle della 013).
        existing = {r[0] for r in await _sql("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")}
        tables = ", ".join(f'"{t.name}"' for t in Base.metadata.sorted_tables if t.name in existing)
        await _sql(f"TRUNCATE TABLE {tables} RESTART IDENTITY CASCADE")
        _ok(_alembic(database_url, "upgrade", "head"))


async def _insert_document(status: str) -> int:
    rows = await _sql(
        "INSERT INTO documents (file_name, stored_filename, storage_path, mime_type, file_size, file_hash, "
        "status, created_at, updated_at) VALUES ('d.pdf', 'd.pdf', 'uploads/d.pdf', 'application/pdf', 1, "
        "'sha256:x', :s, now(), now()) RETURNING id",
        {"s": status},
    )
    return rows[0][0]


async def _insert_product(name: str, sku) -> int:
    rows = await _sql(
        "INSERT INTO products (name, sku, default_unit, created_at, updated_at) "
        "VALUES (:n, :s, 'kg', now(), now()) RETURNING id",
        {"n": name, "s": sku},
    )
    return rows[0][0]


async def _insert_lot(product_id: int, lot_number: str, quantity: float) -> int:
    rows = await _sql(
        "INSERT INTO lots (product_id, lot_number, quantity, created_at, updated_at) "
        "VALUES (:p, :n, :q, now(), now()) RETURNING id",
        {"p": product_id, "n": lot_number, "q": quantity},
    )
    return rows[0][0]


async def _insert_movement(product_id: int, type_: str, quantity: float, lot_id=None) -> int:
    rows = await _sql(
        "INSERT INTO movements (product_id, lot_id, type, quantity, created_at, updated_at) "
        "VALUES (:p, :l, :t, :q, now(), now()) RETURNING id",
        {"p": product_id, "l": lot_id, "t": type_, "q": quantity},
    )
    return rows[0][0]


async def _quantity_type(table: str) -> str:
    return await _scalar(
        f"SELECT data_type FROM information_schema.columns WHERE table_name = '{table}' AND column_name = 'quantity'"
    )


@pytest.mark.asyncio
class TestMigration012:
    async def test_upgrade_downgrade_upgrade_and_no_drift(self, migrated_database):
        try:
            _ok(_alembic(migrated_database, "downgrade", "base"))
            _ok(_alembic(migrated_database, "upgrade", "head"))
            _ok(_alembic(migrated_database, "downgrade", REV_011))
            assert await _quantity_type("lots") == "double precision"
            _ok(_alembic(migrated_database, "upgrade", "head"))
            assert await _quantity_type("lots") == "numeric"
            # Modelli e schema allineati: alembic check non rileva differenze.
            _ok(_alembic(migrated_database, "check"))
        finally:
            await _restore_head(migrated_database)

    async def test_valid_data_at_011_is_migrated_and_preserved(self, migrated_database):
        try:
            _ok(_alembic(migrated_database, "downgrade", REV_011))
            p1 = await _insert_product("Con SKU", "SKU-1")
            await _insert_product("SKU vuoto 1", "")
            await _insert_product("SKU vuoto 2", "")
            await _insert_product("SKU nullo 1", None)
            await _insert_product("SKU nullo 2", None)
            p2 = await _insert_product("Altro", "SKU-2")
            lot_a = await _insert_lot(p1, "L-1", 10.5)
            await _insert_lot(p2, "L-1", 0)  # stesso numero, prodotto diverso
            await _insert_movement(p1, "IN", 10.5, lot_a)
            await _insert_movement(p1, "OUT", 0.125, lot_a)
            await _insert_movement(p1, "IN", 0.1 + 0.2)  # rumore float: 0.3 a 3 decimali
            for status in ("draft", "saved", "processing", "ocr_done", "ocr_error", "reviewed", "linked"):
                await _insert_document(status)
            before = await _sql("SELECT id, quantity FROM movements ORDER BY id")

            _ok(_alembic(migrated_database, "upgrade", REV_012))

            assert await _scalar("SELECT version_num FROM alembic_version") == REV_012
            assert await _quantity_type("movements") == "numeric"
            after = await _sql("SELECT id, quantity FROM movements ORDER BY id")
            assert [(r[0], float(r[1])) for r in after] == [(i, round(q, 3)) for i, q in before]
            assert await _scalar("SELECT quantity FROM lots WHERE id = %d" % lot_a) == pytest.approx(10.5)
            assert await _scalar("SELECT count(*) FROM products") == 6
            assert await _scalar("SELECT count(*) FROM documents") == 7
        finally:
            await _restore_head(migrated_database)

    async def test_invalid_data_stops_migration_and_db_stays_at_011(self, migrated_database):
        try:
            _ok(_alembic(migrated_database, "downgrade", REV_011))
            p = await _insert_product("Doppio A", "DUP")
            await _insert_product("Doppio B", "DUP")
            dup_lot_1 = await _insert_lot(p, "L-DUP", 1)
            dup_lot_2 = await _insert_lot(p, "L-DUP", 2)
            await _insert_lot(p, "L-NEG", -1)
            await _insert_lot(p, "L-DEC", 1.2345)
            await _insert_movement(p, "IN", 0)
            await _insert_movement(p, "in", 1)
            bad_doc = await _insert_document("archiviato")
            snapshot = await _sql(
                "SELECT (SELECT count(*) FROM products), (SELECT count(*) FROM lots), "
                "(SELECT count(*) FROM movements), (SELECT count(*) FROM documents), "
                "(SELECT sum(quantity) FROM lots)"
            )

            # Controllo in sola lettura: exit 1, conteggi e id di esempio, nessuna modifica.
            check = _run(migrated_database, "app.cli", "check-data")
            assert check.returncode == 1, check.stderr
            out = check.stdout
            assert "revisione Alembic 011_review_document_fields" in out
            assert "lots_duplicate_product_lot_number: 1" in out and f"{dup_lot_1},{dup_lot_2}" in out
            assert "products_duplicate_sku: 1" in out
            assert "lots_quantity_negative: 1" in out
            assert "lots_quantity_too_many_decimals: 1" in out
            assert "movements_quantity_not_positive: 1" in out
            assert "movements_type_invalid: 1" in out
            assert "documents_status_invalid: 1" in out and str(bad_doc) in out
            assert "movements_quantity_too_many_decimals: 0" in out
            assert "ESITO: 7 violazioni" in out
            assert "postgresql" not in out and "@" not in out  # nessun URL o credenziale

            result = _alembic(migrated_database, "upgrade", REV_012)
            assert result.returncode != 0
            assert "Migrazione 012 interrotta" in result.stderr
            for key in (
                "lots_duplicate_product_lot_number=1", "products_duplicate_sku=1", "movements_quantity_not_positive=1",
                "movements_type_invalid=1", "lots_quantity_negative=1", "lots_quantity_too_many_decimals=1",
                "documents_status_invalid=1",
            ):
                assert key in result.stderr, key

            # DB invariato: revisione 011, tipo double precision, nessun vincolo, stessi dati.
            assert await _scalar("SELECT version_num FROM alembic_version") == REV_011
            assert await _quantity_type("lots") == "double precision"
            assert await _scalar(
                "SELECT count(*) FROM pg_constraint WHERE conname LIKE 'ck\\_%' OR conname = 'uq_lots_product_id_lot_number'"
            ) == 0
            assert await _sql(
                "SELECT (SELECT count(*) FROM products), (SELECT count(*) FROM lots), "
                "(SELECT count(*) FROM movements), (SELECT count(*) FROM documents), "
                "(SELECT sum(quantity) FROM lots)"
            ) == snapshot
        finally:
            await _restore_head(migrated_database)

    async def test_check_data_clean_database(self, migrated_database):
        result = _run(migrated_database, "app.cli", "check-data")
        assert result.returncode == 0, result.stdout + result.stderr
        assert "ESITO: nessuna violazione. I vincoli della migrazione 012 sono già applicati" in result.stdout
        assert f"revisione Alembic {REV_HEAD}" in result.stdout
