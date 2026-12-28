"""Scadenza dei lotti obbligatoria o "senza scadenza" per scelta, fornitore del carico (migrazione 015, D66)."""
import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError

from app.models import Document, Lot, Movement, Product, Supplier
from tests.test_document_create_lots import _login_as_admin, _make_product, _make_supplier, reviewed_document  # noqa: F401
from tests.test_migration_012 import _alembic, _ok, _restore_head, _scalar, _sql

REV_014, REV_015 = "014_allergens_verification", "015_lot_no_expiry"


def row(product: Product, **extra) -> dict:
    return {"lineIndex": 0, "productId": product.id, "lotNumber": "L1", "quantity": 1, "unit": "kg", **extra}


class TestCreateLots:
    async def _create(self, client: AsyncClient, doc: Document, items: list, **body):
        return await client.post(f"/api/v1/documents/{doc.id}/create-lots", json={"items": items, **body})

    async def test_neither_date_nor_choice_is_refused_and_creates_nothing(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document  # noqa: F811
    ):
        """Anche un telefono con l'app vecchia, che non conosce la scelta, riceve un messaggio utile."""
        await _login_as_admin(client)
        p = await _make_product(db_session, "Burro")
        r = await self._create(client, reviewed_document, [
            row(p, expiryDate="2027-01-31"), row(p, lineIndex=1, lotNumber="L2"),
        ])
        assert r.status_code == 422, r.text
        detail = r.json()["detail"]
        assert detail["code"] == "expiry_missing" and detail["lineIndex"] == 1
        assert detail["message"].startswith("Riga 2: indica la scadenza") and "aggiorna l'app" in detail["message"]
        assert (await db_session.execute(select(Lot))).first() is None
        assert (await db_session.execute(select(Movement))).first() is None
        await db_session.refresh(reviewed_document)
        assert reviewed_document.status == "reviewed", "il carico si può correggere e rifare"

    async def test_date_and_choice_together_are_refused(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document  # noqa: F811
    ):
        await _login_as_admin(client)
        p = await _make_product(db_session, "Burro")
        r = await self._create(client, reviewed_document, [row(p, expiryDate="2027-01-31", noExpiry=True)])
        assert r.status_code == 422 and r.json()["detail"]["code"] == "expiry_conflict"

    async def test_choice_and_supplier_reach_lot_movement_and_inventory(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document  # noqa: F811
    ):
        await _login_as_admin(client)
        supplier = await _make_supplier(db_session, "Molino Rossi")
        p = await _make_product(db_session, "Farina")
        r = await self._create(client, reviewed_document, [
            row(p, expiryDate="2027-01-31"), row(p, lineIndex=1, lotNumber="L2", noExpiry=True),
        ], supplierId=supplier.id)
        assert r.status_code == 201, r.text
        lots = (await db_session.execute(select(Lot).order_by(Lot.id))).scalars().all()
        assert [(x.lot_number, x.no_expiry, x.expiry_date and x.expiry_date.date().isoformat()) for x in lots] == [
            ("L1", False, "2027-01-31"), ("L2", True, None)]
        assert {x.supplier_id for x in lots} == {supplier.id}
        assert {m.supplier_id for m in (await db_session.execute(select(Movement))).scalars()} == {supplier.id}
        detail = (await client.get(f"/api/v1/inventory/{p.id}")).json()
        assert [(x["lot_number"], x["no_expiry"], x["supplier_name"]) for x in detail["lots"]] == [
            ("L1", False, "Molino Rossi"), ("L2", True, "Molino Rossi")]


class TestLotsApi:
    async def test_create_and_switch_between_date_and_no_expiry(self, client: AsyncClient, admin_user, db_session):
        await _login_as_admin(client)
        p = await _make_product(db_session, "Sale")
        body = {"product_id": p.id, "lot_number": "S1", "quantity": 1}
        both = await client.post("/api/v1/lots", json={**body, "no_expiry": True, "expiry_date": "2027-01-31T00:00:00Z"})
        assert both.status_code == 422
        lot = (await client.post("/api/v1/lots", json={**body, "no_expiry": True})).json()
        assert lot["no_expiry"] is True and lot["expiry_date"] is None
        url = f"/api/v1/lots/{lot['id']}"

        async def patch(change: dict) -> tuple:
            r = await client.patch(url, json=change)
            assert r.status_code == 200, r.text
            return r.json()["no_expiry"], (r.json()["expiry_date"] or "")[:10]

        assert await patch({"expiry_date": "2027-01-31T00:00:00Z"}) == (False, "2027-01-31"), "la data toglie la scelta"
        assert await patch({"lot_number": "S2"}) == (False, "2027-01-31"), "altri campi non toccano la scadenza"
        assert await patch({"no_expiry": True}) == (True, ""), "la scelta toglie la data"
        assert await patch({"no_expiry": None}) == (False, "")
        assert (await client.patch(url, json={"no_expiry": True, "expiry_date": "2027-01-31T00:00:00Z"})).status_code == 422
        listed = (await client.get("/api/v1/lots?search=S2")).json()
        assert listed[0]["no_expiry"] is False

    async def test_database_refuses_both(self, db_session):
        db_session.add(Product(id=1, name="Zucchero", default_unit="kg"))
        await db_session.flush()
        with pytest.raises(IntegrityError):
            await db_session.execute(text(
                "INSERT INTO lots (product_id, quantity, lot_number, no_expiry, expiry_date, created_at, updated_at) "
                "VALUES (1, 1, 'X', true, now(), now(), now())"))
        await db_session.rollback()


class TestMigration015:
    async def test_upgrade_guesses_nothing_and_downgrade_loses_only_the_choice(self, migrated_database):
        async def lots():
            return [tuple(r) for r in await _sql(
                "SELECT lot_number, quantity, expiry_date, supplier_id, updated_at FROM lots ORDER BY id")]

        async def has_column() -> bool:
            return bool(await _scalar("SELECT count(*) FROM information_schema.columns "
                                      "WHERE table_name = 'lots' AND column_name = 'no_expiry'"))

        try:
            _ok(_alembic(migrated_database, "downgrade", REV_014))
            assert not await has_column()
            await _sql("INSERT INTO products (name, default_unit, allergens, may_contain, created_at, updated_at) "
                       "VALUES ('Farina', 'kg', '{}', '{}', now(), now())")
            for number, expiry in (("CON-DATA", "'2027-01-31'"), ("SENZA-DATA", "NULL")):
                await _sql("INSERT INTO lots (product_id, quantity, lot_number, expiry_date, created_at, updated_at) "
                           f"SELECT id, 1, '{number}', {expiry}, now(), now() FROM products")
            before = await lots()

            _ok(_alembic(migrated_database, "upgrade", REV_015))
            assert await lots() == before, "nessun dato esistente riscritto"
            assert await _scalar("SELECT count(*) FROM lots WHERE no_expiry") == 0, "la scelta non si indovina"
            await _sql("UPDATE lots SET no_expiry = true WHERE lot_number = 'SENZA-DATA'")

            _ok(_alembic(migrated_database, "downgrade", REV_014))
            assert await _scalar("SELECT version_num FROM alembic_version") == REV_014
            assert not await has_column()
            assert await lots() == before, "lotti, date e fornitori intatti"

            _ok(_alembic(migrated_database, "upgrade", "head"))
            _ok(_alembic(migrated_database, "check"))
        finally:
            await _restore_head(migrated_database)
