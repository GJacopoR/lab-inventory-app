"""Vincoli DB della migrazione 012 e contratto JSON delle quantità (PR-9, audit D08).

- Ogni vincolo rifiuta il caso non valido a livello DB (IntegrityError con il nome del vincolo).
- Le violazioni che arrivano dall'API diventano 409, mai 500.
- Le quantità (numeric(14,3) nel DB) restano numeri JSON in tutte le risposte.
- create-lots: la violazione di UNIQUE (product_id, lot_number) dà 409 con lineIndex e
  rollback totale; due create-lots concorrenti sullo stesso lotto: uno solo riesce.
"""
import asyncio

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError

from app.db_errors import violated_constraint
from app.main import app
from app.models import Document, Lot, Movement, Product
from .integrity_helpers import _document, _login, _lot, _product, _uid


def _is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


async def _expect_violation(statement: str, params: dict, constraint: str) -> None:
    """Esegue un INSERT/UPDATE in una sessione propria e verifica il vincolo violato."""
    from app.database import AsyncSessionLocal

    async with AsyncSessionLocal() as s:
        with pytest.raises(IntegrityError) as info:
            await s.execute(text(statement), params)
            await s.flush()
        await s.rollback()
    assert violated_constraint(info.value) == constraint


async def _committed(*objects):
    """Committa oggetti in una sessione separata e restituisce gli id."""
    from app.database import AsyncSessionLocal

    async with AsyncSessionLocal() as s:
        for o in objects:
            s.add(o)
            await s.flush()
        ids = [o.id for o in objects]
        await s.commit()
    return ids


@pytest.mark.asyncio
class TestConstraintsAtDbLevel:
    async def test_lot_unique_product_lot_number(self, db_session):
        p = await _product(db_session)
        lot = await _lot(db_session, p)
        await _expect_violation(
            "INSERT INTO lots (product_id, lot_number, quantity, created_at, updated_at) "
            "VALUES (:p, :n, 1, now(), now())",
            {"p": p.id, "n": lot.lot_number},
            "uq_lots_product_id_lot_number",
        )
        # Stesso numero di lotto su un altro prodotto: ammesso.
        other = await _product(db_session)
        db_session.add(Lot(product_id=other.id, lot_number=lot.lot_number, quantity=1))
        await db_session.commit()

    async def test_sku_unique_when_not_empty(self, db_session):
        sku = f"SKU-{_uid()}"
        await _committed(Product(name="A", sku=sku, default_unit="kg"))
        await _expect_violation(
            "INSERT INTO products (name, sku, default_unit, created_at, updated_at) "
            "VALUES ('B', :s, 'kg', now(), now())",
            {"s": sku},
            "uq_products_sku_not_empty",
        )
        # NULL e stringa vuota: ammessi più volte.
        await _committed(
            Product(name="N1", sku=None, default_unit="kg"),
            Product(name="N2", sku=None, default_unit="kg"),
            Product(name="E1", sku="", default_unit="kg"),
            Product(name="E2", sku="", default_unit="kg"),
        )

    @pytest.mark.parametrize("quantity", [0, -1])
    async def test_movement_quantity_positive(self, db_session, quantity):
        p = await _product(db_session)
        await _expect_violation(
            "INSERT INTO movements (product_id, type, quantity, created_at, updated_at) "
            "VALUES (:p, 'IN', :q, now(), now())",
            {"p": p.id, "q": quantity},
            "ck_movements_quantity_positive",
        )

    @pytest.mark.parametrize("type_", ["X", "in", "TRANSFER"])
    async def test_movement_type_in_out(self, db_session, type_):
        p = await _product(db_session)
        await _expect_violation(
            "INSERT INTO movements (product_id, type, quantity, created_at, updated_at) "
            "VALUES (:p, :t, 1, now(), now())",
            {"p": p.id, "t": type_},
            "ck_movements_type_in_out",
        )

    async def test_lot_quantity_non_negative(self, db_session):
        p = await _product(db_session)
        await _expect_violation(
            "INSERT INTO lots (product_id, lot_number, quantity, created_at, updated_at) "
            "VALUES (:p, :n, -0.001, now(), now())",
            {"p": p.id, "n": f"L-{_uid()}"},
            "ck_lots_quantity_non_negative",
        )

    async def test_document_status_valid(self, db_session):
        doc = await _document(db_session, "reviewed")
        await _expect_violation(
            "UPDATE documents SET status = 'archiviato' WHERE id = :d",
            {"d": doc.id},
            "ck_documents_status_valid",
        )

    async def test_quantity_column_is_numeric_14_3(self, db_session):
        rows = (
            await db_session.execute(
                text(
                    "SELECT table_name, data_type, numeric_precision, numeric_scale "
                    "FROM information_schema.columns "
                    "WHERE column_name = 'quantity' AND table_name IN ('lots', 'movements') ORDER BY table_name"
                )
            )
        ).all()
        assert [tuple(r) for r in rows] == [("lots", "numeric", 14, 3), ("movements", "numeric", 14, 3)]


@pytest.mark.asyncio
class TestViolationsBecome409:
    async def test_duplicate_lot_via_api(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        lot = await _lot(db_session, p)
        r = await client.post("/api/v1/lots", json={"product_id": p.id, "lot_number": lot.lot_number, "quantity": 1})
        assert r.status_code == 409, r.text
        assert r.json()["detail"]["code"] == "integrity_conflict"

    async def test_lot_renamed_to_existing_number(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        a, b = await _lot(db_session, p), await _lot(db_session, p)
        r = await client.patch(f"/api/v1/lots/{b.id}", json={"lot_number": a.lot_number})
        assert r.status_code == 409, r.text

    async def test_duplicate_sku_via_api(self, client, admin_user, db_session):
        await _login(client)
        sku = f"SKU-{_uid()}"
        first = await client.post("/api/v1/products", json={"name": "A", "sku": sku, "default_unit": "kg"})
        assert first.status_code == 201, first.text
        dup = await client.post("/api/v1/products", json={"name": "B", "sku": sku, "default_unit": "kg"})
        assert dup.status_code == 409, dup.text
        assert dup.json()["detail"]["code"] == "integrity_conflict"

    async def test_sku_renamed_to_existing(self, client, admin_user, db_session):
        await _login(client)
        a = await _product(db_session)
        b = await _product(db_session)
        r = await client.patch(f"/api/v1/products/{b.id}", json={"sku": a.sku})
        assert r.status_code == 409, r.text

    async def test_empty_sku_repeatable_via_api(self, client, admin_user):
        await _login(client)
        for name in ("Senza SKU 1", "Senza SKU 2"):
            r = await client.post("/api/v1/products", json={"name": name, "sku": "", "default_unit": "kg"})
            assert r.status_code == 201, r.text


@pytest.mark.asyncio
class TestQuantityContract:
    async def test_quantities_are_json_numbers_everywhere(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        r = await client.post("/api/v1/lots", json={"product_id": p.id, "lot_number": f"L-{_uid()}", "quantity": 10.5})
        assert r.status_code == 201, r.text
        lot = r.json()
        assert _is_number(lot["quantity"]) and lot["quantity"] == 10.5
        assert '"quantity":10.5' in r.text

        doc = await _document(db_session, "saved")
        r = await client.post(
            "/api/v1/movements",
            json={"product_id": p.id, "lot_id": lot["id"], "type": "IN", "quantity": 2.25, "document_id": doc.id},
        )
        assert r.status_code == 201, r.text
        mov = r.json()
        assert _is_number(mov["quantity"]) and mov["quantity"] == 2.25

        checks = [
            ("/api/v1/lots", None, lambda j: [x["quantity"] for x in j if x["id"] == lot["id"]]),
            (f"/api/v1/lots/{lot['id']}", None, lambda j: [j["quantity"]]),
            ("/api/v1/movements", None, lambda j: [x["quantity"] for x in j if x["id"] == mov["id"]]),
            (f"/api/v1/movements/{mov['id']}", None, lambda j: [j["quantity"]]),
            ("/api/v1/movements/stock", {"product_id": p.id}, lambda j: [x["quantity"] for x in j]),
            (
                "/api/v1/movements/stock-by-document",
                {"document_id": doc.id},
                lambda j: [v for x in j for v in (x["total_in"], x["total_out"], x["net_quantity"])],
            ),
            ("/api/v1/inventory", {"search": p.sku}, lambda j: [v for x in j for v in (x["total_quantity"], x["unlotted_quantity"])]),
            (
                f"/api/v1/inventory/{p.id}",
                None,
                lambda j: [j["total_quantity"], j["unlotted_quantity"], *[x["quantity"] for x in j["lots"]]],
            ),
        ]
        for path, params, extract in checks:
            r = await client.get(path, params=params)
            assert r.status_code == 200, (path, r.text)
            values = extract(r.json())
            assert values, f"{path}: nessuna quantità nella risposta"
            assert all(_is_number(v) for v in values), (path, values)

    @pytest.mark.parametrize("bad", [1.2345, 0.0001, 1e12])
    async def test_rejects_unrepresentable_quantities(self, client, admin_user, db_session, bad):
        await _login(client)
        p = await _product(db_session)
        r = await client.post("/api/v1/lots", json={"product_id": p.id, "lot_number": f"L-{_uid()}", "quantity": bad})
        assert r.status_code == 422, r.text
        r = await client.post("/api/v1/movements", json={"product_id": p.id, "type": "IN", "quantity": bad})
        assert r.status_code == 422, r.text

    async def test_float_noise_rounded_to_three_decimals(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        r = await client.post("/api/v1/movements", json={"product_id": p.id, "type": "IN", "quantity": 0.1 + 0.2})
        assert r.status_code == 201, r.text
        assert r.json()["quantity"] == 0.3


def _create_lots_payload(product_id, lot_number, line_index=0, **extra):
    item = {"lineIndex": line_index, "noExpiry": True, "productId": product_id, "lotNumber": lot_number, "quantity": 4.5, "unit": "kg"}
    item.update(extra)
    return {"items": [item]}


@pytest.mark.asyncio
class TestCreateLotsUniqueness:
    async def test_create_lots_response_quantities_are_numbers(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        doc = await _document(db_session, "reviewed")
        r = await client.post(f"/api/v1/documents/{doc.id}/create-lots", json=_create_lots_payload(p.id, f"L-{_uid()}"))
        assert r.status_code == 201, r.text
        body = r.json()
        assert body["createdLots"][0]["quantity"] == 4.5 and _is_number(body["createdLots"][0]["quantity"])
        assert _is_number(body["createdMovements"][0]["quantity"])
        # Documento già linked: risposta ricostruita dal DB, stessi tipi.
        again = await client.post(f"/api/v1/documents/{doc.id}/create-lots", json=_create_lots_payload(p.id, "x"))
        assert again.status_code == 200, again.text
        assert all(_is_number(x["quantity"]) for x in again.json()["createdLots"] + again.json()["createdMovements"])

    async def test_db_constraint_gives_409_with_line_index_and_full_rollback(
        self, client, admin_user, db_session, monkeypatch
    ):
        """Senza il controllo applicativo è il vincolo UNIQUE a fermare il duplicato:
        409 con lineIndex, nessun prodotto/lotto/movimento creato, documento ancora reviewed."""
        import app.api.v1.documents as documents_api

        async def _never_exists(*_args, **_kwargs):
            return False

        monkeypatch.setattr(documents_api, "_lot_exists", _never_exists)
        await _login(client)
        p = await _product(db_session)
        existing = await _lot(db_session, p)
        product_id, existing_number = p.id, existing.lot_number
        doc = await _document(db_session, "reviewed")
        doc_id = doc.id
        products_before = (await db_session.execute(select(func.count(Product.id)))).scalar_one()

        payload = {
            "items": [
                {"lineIndex": 0, "noExpiry": True, "newProduct": {"name": f"Nuovo {_uid()}", "unit": "kg"},
                 "lotNumber": f"L-{_uid()}", "quantity": 1, "unit": "kg"},
                {"lineIndex": 2, "noExpiry": True, "productId": product_id, "lotNumber": existing_number, "quantity": 1, "unit": "kg"},
            ]
        }
        r = await client.post(f"/api/v1/documents/{doc_id}/create-lots", json=payload)
        assert r.status_code == 409, r.text
        assert "Riga 3:" in r.json()["detail"] and existing_number in r.json()["detail"]

        # La sessione del client è quella dell'errore: verifica da una sessione nuova.
        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as s:
            assert (await s.execute(select(func.count(Product.id)))).scalar_one() == products_before
            assert (await s.execute(select(func.count(Lot.id)).where(Lot.product_id == product_id))).scalar_one() == 1
            assert (await s.execute(select(func.count(Movement.id)).where(Movement.document_id == doc_id))).scalar_one() == 0
            assert (await s.execute(select(Document.status).where(Document.id == doc_id))).scalar_one() == "reviewed"

    async def test_new_product_with_existing_sku_409_with_line_index(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        sku = p.sku
        doc = await _document(db_session, "reviewed")
        doc_id = doc.id
        payload = {
            "items": [
                {"lineIndex": 1, "noExpiry": True, "newProduct": {"name": "Doppione", "sku": sku, "unit": "kg"},
                 "lotNumber": f"L-{_uid()}", "quantity": 1, "unit": "kg"},
            ]
        }
        r = await client.post(f"/api/v1/documents/{doc_id}/create-lots", json=payload)
        assert r.status_code == 409, r.text
        assert "Riga 2:" in r.json()["detail"] and sku in r.json()["detail"]

        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as s:
            assert (await s.execute(select(Document.status).where(Document.id == doc_id))).scalar_one() == "reviewed"


@pytest.fixture
async def live_client(admin_user):
    """Client senza override di get_db: una sessione e una connessione per richiesta."""
    assert not app.dependency_overrides, "override di get_db attivo: niente concorrenza reale"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        await _login(ac)
        yield ac


async def _committed_product_and_documents(n_docs: int):
    from app.database import AsyncSessionLocal

    async with AsyncSessionLocal() as s:
        p = await _product(s)
        docs = [await _document(s, "reviewed") for _ in range(n_docs)]
        return p.id, [d.id for d in docs]


@pytest.mark.asyncio
class TestConcurrentCreateLots:
    @pytest.mark.parametrize("app_check", [True, False], ids=["con-controllo-applicativo", "solo-vincolo-db"])
    async def test_two_concurrent_create_lots_same_lot_only_one_succeeds(self, live_client, monkeypatch, app_check):
        """Due documenti diversi creano in parallelo lo stesso (prodotto, lotto): uno solo riesce.
        Con il controllo applicativo disattivato entrambe le richieste arrivano all'INSERT e la
        seconda attende il lock dell'indice UNIQUE, poi fallisce: 409 con lineIndex."""
        if not app_check:
            import app.api.v1.documents as documents_api

            async def _never_exists(*_args, **_kwargs):
                return False

            monkeypatch.setattr(documents_api, "_lot_exists", _never_exists)

        product_id, (doc_a, doc_b) = await _committed_product_and_documents(2)
        lot_number = f"CONC-{_uid()}"
        results = await asyncio.gather(
            live_client.post(f"/api/v1/documents/{doc_a}/create-lots", json=_create_lots_payload(product_id, lot_number)),
            live_client.post(f"/api/v1/documents/{doc_b}/create-lots", json=_create_lots_payload(product_id, lot_number)),
        )
        assert sorted(r.status_code for r in results) == [201, 409], [r.text for r in results]
        loser = next(r for r in results if r.status_code == 409)
        assert "Riga 1:" in loser.json()["detail"]

        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as s:
            lots = (await s.execute(select(Lot).where(Lot.product_id == product_id, Lot.lot_number == lot_number))).scalars().all()
            assert len(lots) == 1
            statuses = sorted((await s.execute(select(Document.status).where(Document.id.in_([doc_a, doc_b])))).scalars().all())
            assert statuses == ["linked", "reviewed"]
