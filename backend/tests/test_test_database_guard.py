"""PR-8 (audit A04): pytest gira solo sul database inventory_test, mai su E2E, demo o produzione."""
import pytest

from .conftest import TEST_DB_NAME, assert_test_database


@pytest.mark.parametrize(
    "url",
    [
        "postgresql+asyncpg://postgres:x@127.0.0.1:55433/inventory_e2e",  # stack E2E (backend 8010, Playwright)
        "postgresql+asyncpg://postgres:x@127.0.0.1:55432/inventory",  # demo
        "postgresql+asyncpg://app:x@db.lan:5432/inventory",  # produzione
        "postgresql+asyncpg://postgres:x@127.0.0.1:55433/inventory_test_old",
        "postgresql+asyncpg://postgres:x@127.0.0.1:55433/postgres",
    ],
)
def test_guard_rejects_any_database_but_inventory_test(url):
    with pytest.raises(RuntimeError, match="inventory_test"):
        assert_test_database(url)


def test_guard_accepts_inventory_test_on_any_host():
    for url in (
        "postgresql+asyncpg://postgres:x@127.0.0.1:55433/inventory_test",  # runner locale
        "postgresql+asyncpg://test:test@localhost:49153/inventory_test",  # testcontainers / CI
    ):
        assert assert_test_database(url) == url
    assert TEST_DB_NAME == "inventory_test"


async def test_each_test_starts_from_empty_tables(db_session):
    """Il TRUNCATE di conftest lascia vuote le tabelle applicative (lo schema resta alla head)."""
    from sqlalchemy import func, select

    from app.models import Document, Lot, Movement, Product, Supplier, User

    for model in (Product, Supplier, Lot, Movement, Document, User):
        assert (await db_session.execute(select(func.count()).select_from(model))).scalar_one() == 0, model.__name__
