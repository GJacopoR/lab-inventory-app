"""D68: elenchi del Catalogo (ordine per nome, allergeni da verificare) e unità bloccata dei prodotti."""
import asyncio

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.database import get_db
from app.main import app
from app.models import Lot, Product, Supplier
from .integrity_helpers import _login, _move
from .test_document_create_lots import reviewed_document  # noqa: F401
from .test_allergens_verification import LETTURA, OPERATORE, confirm, lettura_user, login, new_product  # noqa: F401


async def _names(client: AsyncClient, url: str, **params) -> list:
    r = await client.get(url, params=params)
    assert r.status_code == 200, r.text
    return [row["name"] for row in r.json()]


class TestLists:
    @pytest.mark.parametrize("url,model,extra", [
        ("/api/v1/products", Product, {"default_unit": "kg"}), ("/api/v1/suppliers", Supplier, {}),
    ])
    async def test_order_by_name_is_optional_and_pages_do_not_overlap(self, client, admin_user, db_session, url, model, extra):
        await _login(client)
        created = ["zucchero", "Burro", "Acqua", "burro", "acqua"]
        for name in created:
            db_session.add(model(name=name, **extra))
            await db_session.flush()
        await db_session.commit()
        by_name = ["Acqua", "acqua", "Burro", "burro", "zucchero"]
        assert await _names(client, url) == created, "senza parametro resta l'ordine per id"
        assert await _names(client, url, order="name") == by_name, "maiuscole a parte; a parità di nome, per id"
        pages = [await _names(client, url, order="name", skip=skip, limit=2) for skip in (0, 2, 4)]
        assert sum(pages, []) == by_name
        assert await _names(client, url, order="name", search="bur") == ["Burro", "burro"]
        assert (await client.get(url, params={"order": "price"})).status_code == 422

    async def test_products_to_verify(self, client, admin_user):
        await _login(client)
        latte = await new_product(client, "Latte", allergens=["milk"])
        await new_product(client, "Sale")
        await new_product(client, "Aceto")
        assert (await confirm(client, latte)).status_code == 200
        assert await _names(client, "/api/v1/products", allergens_unverified=True, order="name") == ["Aceto", "Sale"]
        assert await _names(client, "/api/v1/products", allergens_unverified=True, search="lat") == []
        assert len(await _names(client, "/api/v1/products")) == 3
        # Cambiare gli allergeni riporta il prodotto fra quelli da verificare.
        await client.patch(f"/api/v1/products/{latte['id']}", json={"may_contain": ["nuts"]})
        assert "Latte" in await _names(client, "/api/v1/products", allergens_unverified=True)

    async def test_supplier_names_in_products_and_lots_newest_lot_first(self, client, admin_user, db_session):
        await _login(client)
        supplier = Supplier(name="Molino Rossi")
        db_session.add(supplier)
        await db_session.commit()
        farina = await new_product(client, "Farina", default_supplier_id=supplier.id)
        await new_product(client, "Sale")
        listed = (await client.get("/api/v1/products")).json()
        assert [p["default_supplier_name"] for p in listed] == ["Molino Rossi", None]
        for number, supplier_id in (("L1", supplier.id), ("L2", None), ("L3", supplier.id)):
            r = await client.post("/api/v1/lots", json={
                "product_id": farina["id"], "lot_number": number, "quantity": 1, "supplier_id": supplier_id})
            assert r.status_code == 201, r.text

        async def lots(**params):
            r = await client.get("/api/v1/lots", params={"product_id": farina["id"], **params})
            assert r.status_code == 200, r.text
            return [(x["lot_number"], x["supplier_name"]) for x in r.json()]

        assert await lots() == [("L1", "Molino Rossi"), ("L2", None), ("L3", "Molino Rossi")]
        assert await lots(order="newest", limit=2) == [("L3", "Molino Rossi"), ("L2", None)]
        assert await lots(order="newest", limit=2, skip=2) == [("L1", "Molino Rossi")]


class TestUnitLock:
    @pytest.mark.parametrize("dependency", ["lot", "movement"])
    async def test_unit_is_locked_by_lots_or_movements_and_nothing_is_written(self, client, admin_user, db_session, dependency):
        await _login(client)
        p = await new_product(client, "Farina")
        url = f"/api/v1/products/{p['id']}"
        assert (await client.get(url)).json()["unit_locked"] is False
        if dependency == "lot":
            db_session.add(Lot(product_id=p["id"], lot_number="L1", quantity=5))
            await db_session.commit()
        else:
            assert (await _move(client, p["id"], "IN", 5)).status_code == 201
        assert (await client.get(url)).json()["unit_locked"] is True

        r = await client.patch(url, json={"name": "Farina 00", "default_unit": "g"})
        assert r.status_code == 409, r.text
        assert r.json()["detail"]["code"] == "product_unit_locked"
        assert "in kg" in r.json()["detail"]["message"]
        await db_session.rollback()
        saved = (await client.get(url)).json()
        assert (saved["name"], saved["default_unit"]) == ("Farina", "kg"), "nessun campo salvato a metà"

        # La stessa unità (modulo inviato intero) e gli altri campi restano modificabili.
        r = await client.patch(url, json={"name": "Farina 00", "default_unit": "kg"})
        assert r.status_code == 200 and r.json()["name"] == "Farina 00" and r.json()["unit_locked"] is True

    async def test_free_product_accepts_only_known_units(self, client, admin_user):
        await _login(client)
        p = await new_product(client, "Olio", default_unit="casse")
        url = f"/api/v1/products/{p['id']}"
        r = await client.patch(url, json={"default_unit": "bidoni"})
        assert r.status_code == 422 and r.json()["detail"]["code"] == "unit_unknown"
        r = await client.patch(url, json={"name": "Olio di oliva", "default_unit": "casse"})
        assert r.status_code == 200, "un'unità vecchia fuori elenco non impedisce le altre modifiche"
        r = await client.patch(url, json={"default_unit": "Litri"})
        assert r.status_code == 200 and r.json()["default_unit"] == "l", "si salva la forma breve"

    async def test_same_unit_written_better_is_not_a_change(self, client, admin_user):
        await _login(client)
        p = await new_product(client, "Farina", default_unit="Kg.")
        assert (await _move(client, p["id"], "IN", 5)).status_code == 201
        r = await client.patch(f"/api/v1/products/{p['id']}", json={"default_unit": "kg"})
        assert r.status_code == 200 and r.json()["default_unit"] == "kg"

    async def test_first_lot_arriving_meanwhile_is_seen(self, client, admin_user):
        """Il primo lotto non è ancora confermato quando parte la modifica: si aspetta e poi si rifiuta."""
        import app.database as db_module

        await _login(client)
        p = await new_product(client, "Farina")
        async with db_module.AsyncSessionLocal() as other:
            other.add(Lot(product_id=p["id"], lot_number="L1", quantity=5))
            await other.flush()
            change = asyncio.create_task(client.patch(f"/api/v1/products/{p['id']}", json={"default_unit": "g"}))
            await asyncio.sleep(0.5)
            assert not change.done()
            await other.commit()
        r = await asyncio.wait_for(change, 10)
        assert r.status_code == 409 and r.json()["detail"]["code"] == "product_unit_locked"

    async def test_document_load_during_the_change_keeps_the_quantity(self, client, admin_user, db_session, reviewed_document):  # noqa: F811
        """Unità cambiata in g mentre un documento carica 5 kg: il lotto nasce con 5000 g, mai con 5."""
        import app.database as db_module

        await _login(client)
        p = await new_product(client, "Farina")
        item = {"lineIndex": 0, "productId": p["id"], "lotNumber": "L1", "quantity": 5, "unit": "kg", "noExpiry": True}
        app.dependency_overrides.pop(get_db)  # una sessione per richiesta, come in produzione
        async with db_module.AsyncSessionLocal() as other:
            await other.execute(select(Product).where(Product.id == p["id"]).with_for_update())
            change = asyncio.create_task(client.patch(f"/api/v1/products/{p['id']}", json={"default_unit": "g"}))
            await asyncio.sleep(0.5)
            load = asyncio.create_task(client.post(f"/api/v1/documents/{reviewed_document.id}/create-lots", json={"items": [item]}))
            await asyncio.sleep(0.5)
            assert not change.done() and not load.done()
            await other.commit()
        changed, loaded = await asyncio.wait_for(asyncio.gather(change, load), 10)
        assert (changed.status_code, loaded.status_code) == (200, 201), (changed.text, loaded.text)
        lot = (await db_session.execute(select(Lot))).scalar_one()
        assert changed.json()["default_unit"] == "g" and float(lot.quantity) == 5000


class TestRoles:
    async def test_lettura_reads_operatore_writes(self, client, admin_user, test_user, lettura_user, db_session):  # noqa: F811
        await login(client, OPERATORE)
        p = await new_product(client, "Farina")
        supplier = (await client.post("/api/v1/suppliers", json={"name": "Molino"})).json()
        lot = (await client.post("/api/v1/lots", json={"product_id": p["id"], "lot_number": "L1", "quantity": 1})).json()
        changes = [
            (f"/api/v1/products/{p['id']}", {"name": "Farina 00", "default_supplier_id": supplier["id"], "sku": "F00"}),
            (f"/api/v1/suppliers/{supplier['id']}", {"name": "Molino Rossi", "contact": "0123"}),
            (f"/api/v1/lots/{lot['id']}", {"lot_number": "L1-bis", "no_expiry": True, "supplier_id": supplier["id"]}),
        ]
        for url, body in changes:
            r = await client.patch(url, json=body)
            assert r.status_code == 200, r.text
            assert {k: r.json()[k] for k in body} == body
        # Codice, fornitore abituale, contatto e fornitore del lotto si possono anche togliere.
        for url, body in [(changes[0][0], {"sku": None, "default_supplier_id": None}), (changes[1][0], {"contact": None}),
                          (changes[2][0], {"supplier_id": None})]:
            r = await client.patch(url, json=body)
            assert r.status_code == 200 and {k: r.json()[k] for k in body} == body

        await login(client, LETTURA)
        for url in ("/api/v1/products?allergens_unverified=true&order=name", "/api/v1/suppliers?order=name", "/api/v1/lots?order=newest"):
            assert (await client.get(url)).status_code == 200
        for url, body in changes:
            assert (await client.patch(url, json=body)).status_code == 403
        assert (await client.post("/api/v1/suppliers", json={"name": "X"})).status_code == 403
