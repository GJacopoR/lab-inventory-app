"""PR-6 (audit D06): GET /api/v1/inventory in sola lettura sul ledger dei movimenti."""
from datetime import datetime, timedelta, timezone

import pytest

from app.models import Lot
from .integrity_helpers import _login, _move, _product, _uid

NOW = datetime.now(timezone.utc)


async def _lot_with_expiry(db_session, product, days, quantity=0.0, supplier_id=None) -> Lot:
    lot = Lot(
        product_id=product.id,
        lot_number=f"INV-{_uid()}",
        quantity=quantity,
        expiry_date=None if days is None else NOW + timedelta(days=days),
        supplier_id=supplier_id,
    )
    db_session.add(lot)
    await db_session.commit()
    await db_session.refresh(lot)
    return lot


def _same_instant(iso: str, expected: datetime) -> bool:
    """Confronta un datetime ISO della risposta (anche con suffisso Z) con quello atteso, a meno di 1 s."""
    parsed = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    return abs((parsed - expected).total_seconds()) < 1


async def _inventory(client, **params):
    r = await client.get("/api/v1/inventory", params=params)
    assert r.status_code == 200, r.text
    return r.json()


async def _row(client, product, **params):
    rows = [r for r in await _inventory(client, search=product.name, **params) if r["product_id"] == product.id]
    assert len(rows) <= 1
    return rows[0] if rows else None


@pytest.mark.asyncio
class TestInventoryList:
    async def test_aggregates_lots_and_unlotted_stock(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session, "Inventario aggregato")
        lot_a = await _lot_with_expiry(db_session, p, 10)
        lot_b = await _lot_with_expiry(db_session, p, 60)
        assert (await _move(client, p.id, "IN", 10, lot_id=lot_a.id)).status_code == 201
        assert (await _move(client, p.id, "IN", 5, lot_id=lot_b.id)).status_code == 201
        assert (await _move(client, p.id, "OUT", 3, lot_id=lot_a.id)).status_code == 201
        assert (await _move(client, p.id, "IN", 2)).status_code == 201

        row = await _row(client, p)
        assert row["total_quantity"] == pytest.approx(14)
        assert row["unlotted_quantity"] == pytest.approx(2)
        assert row["lot_count"] == 2
        assert row["unit"] == "kg"
        assert _same_instant(row["earliest_expiry"], lot_a.expiry_date)

    async def test_zero_stock_products_and_lots_are_excluded(self, client, admin_user, db_session):
        await _login(client)
        empty = await _product(db_session, "Inventario vuoto")
        await _move(client, empty.id, "IN", 4)
        await _move(client, empty.id, "OUT", 4)
        assert await _row(client, empty) is None

        p = await _product(db_session, "Inventario lotto esaurito")
        finished = await _lot_with_expiry(db_session, p, 1)
        alive = await _lot_with_expiry(db_session, p, 100)
        await _move(client, p.id, "IN", 3, lot_id=finished.id)
        await _move(client, p.id, "OUT", 3, lot_id=finished.id)
        await _move(client, p.id, "IN", 1.5, lot_id=alive.id)

        row = await _row(client, p)
        assert row["lot_count"] == 1
        assert row["total_quantity"] == pytest.approx(1.5)
        # La scadenza più vicina è quella del solo lotto con giacenza.
        assert _same_instant(row["earliest_expiry"], alive.expiry_date)

    async def test_lot_quantity_column_is_not_stock(self, client, admin_user, db_session):
        """Un lotto con quantity=50 ma senza movimenti non è giacenza (Lot.quantity scollegato, D08)."""
        await _login(client)
        p = await _product(db_session, "Inventario senza movimenti")
        await _lot_with_expiry(db_session, p, 30, quantity=50)
        assert await _row(client, p) is None

    async def test_expiry_filters(self, client, admin_user, db_session):
        await _login(client)
        tag = _uid()
        expired = await _product(db_session, f"Scad {tag} scaduto")
        expiring = await _product(db_session, f"Scad {tag} vicino")
        far = await _product(db_session, f"Scad {tag} lontano")
        for prod, days in ((expired, -5), (expiring, 10), (far, 100)):
            lot = await _lot_with_expiry(db_session, prod, days)
            assert (await _move(client, prod.id, "IN", 1, lot_id=lot.id)).status_code == 201

        def ids(rows):
            return {r["product_id"] for r in rows}

        assert ids(await _inventory(client, search=f"Scad {tag}")) == {expired.id, expiring.id, far.id}
        assert ids(await _inventory(client, search=f"Scad {tag}", expiry="expired")) == {expired.id}
        assert ids(await _inventory(client, search=f"Scad {tag}", expiry="expiring")) == {expiring.id}

        r = await client.get("/api/v1/inventory", params={"expiry": "domani"})
        assert r.status_code == 422

    async def test_search_by_sku_order_and_pagination(self, client, admin_user, db_session):
        await _login(client)
        tag = _uid()
        products = [await _product(db_session, f"Pag {tag} {letter}") for letter in ("c", "a", "b")]
        for p in products:
            await _move(client, p.id, "IN", 1)

        rows = await _inventory(client, search=f"Pag {tag}")
        assert [r["name"].rsplit(" ", 1)[0][-1] for r in rows] == ["a", "b", "c"]
        page1 = await _inventory(client, search=f"Pag {tag}", skip=0, limit=2)
        page2 = await _inventory(client, search=f"Pag {tag}", skip=2, limit=2)
        assert [r["product_id"] for r in page1 + page2] == [r["product_id"] for r in rows]

        by_sku = await _inventory(client, search=products[0].sku)
        assert [r["product_id"] for r in by_sku] == [products[0].id]

        assert (await client.get("/api/v1/inventory", params={"limit": 101})).status_code == 422

    async def test_requires_authentication(self, client):
        assert (await client.get("/api/v1/inventory")).status_code == 401
        assert (await client.get("/api/v1/inventory/1")).status_code == 401

    async def test_operatore_can_read(self, client, test_user):
        r = await client.post("/api/v1/auth/login", json={"username": "testuser", "password": "testpass123"})
        assert r.status_code == 200
        assert (await client.get("/api/v1/inventory", params={"limit": 1})).status_code == 200


@pytest.mark.asyncio
class TestInventoryDetail:
    async def test_lots_with_stock_ordered_by_expiry(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session, "Inventario dettaglio")
        late = await _lot_with_expiry(db_session, p, 90)
        early = await _lot_with_expiry(db_session, p, 5)
        no_expiry = await _lot_with_expiry(db_session, p, None)
        empty = await _lot_with_expiry(db_session, p, 1)
        await _move(client, p.id, "IN", 4, lot_id=late.id)
        await _move(client, p.id, "IN", 6, lot_id=early.id)
        await _move(client, p.id, "IN", 1, lot_id=no_expiry.id)
        await _move(client, p.id, "IN", 2, lot_id=empty.id)
        await _move(client, p.id, "OUT", 2, lot_id=empty.id)
        await _move(client, p.id, "IN", 0.25)

        r = await client.get(f"/api/v1/inventory/{p.id}")
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["name"] == p.name
        assert [l["lot_id"] for l in body["lots"]] == [early.id, late.id, no_expiry.id]
        assert [l["quantity"] for l in body["lots"]] == pytest.approx([6, 4, 1])
        assert body["lots"][0]["lot_number"] == early.lot_number
        assert body["unlotted_quantity"] == pytest.approx(0.25)
        assert body["total_quantity"] == pytest.approx(11.25)

        listed = await _row(client, p)
        assert listed["total_quantity"] == pytest.approx(body["total_quantity"])

    async def test_missing_product_is_404(self, client, admin_user):
        await _login(client)
        assert (await client.get("/api/v1/inventory/999999999")).status_code == 404
