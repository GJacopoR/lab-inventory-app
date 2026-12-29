"""D67 (chiude D10): i movimenti si annullano con autore e motivo, non si eliminano né si riscrivono.

Lotti, fornitori e documenti con movimenti non si eliminano. Migrazione 016.
"""
import asyncio
import os

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError

from app.auth.security import hash_password
from app.models import Document, Lot, Movement, Product, RoleEnum, Supplier, User
from app.storage import document_file_path

from .integrity_helpers import (
    REVIEW_BODY, _assert_insufficient, _document, _login, _lot, _move, _product, _stock, _uid,
)
from .test_migration_012 import _alembic, _ok, _restore_head, _scalar, _sql
from .test_stock_integrity import _committed_stock_setup, live_client  # noqa: F401

REV_015, REV_016 = "015_lot_no_expiry", "016_void_movements"
MOVEMENTS = "/api/v1/movements"
REASON = "Quantità sbagliata"


async def _void(client, movement_id: int, reason: str = REASON):
    return await client.post(f"{MOVEMENTS}/{movement_id}/void", json={"reason": reason})


async def _login_as(client, db_session, role: RoleEnum) -> str:
    name = f"{role.value}-{_uid()}"
    db_session.add(User(username=name, password_hash=hash_password("password1"), role=role, is_active=True))
    await db_session.commit()
    r = await client.post("/api/v1/auth/login", json={"username": name, "password": "password1"})
    assert r.status_code == 200, r.text
    return name


def _code(response) -> str:
    assert response.status_code == 409, response.text
    return response.json()["detail"]["code"]


async def _supplier(db_session) -> Supplier:
    supplier = Supplier(name=f"Molino {_uid()}")
    db_session.add(supplier)
    await db_session.commit()
    return supplier


async def _load(client, db_session, product_id: int, quantity: float = 5, lot_number: str = "L1", **body):
    """Carico da un documento nuovo già revisionato (create-lots)."""
    doc = await _document(db_session, "reviewed")
    item = {"lineIndex": 0, "productId": product_id, "lotNumber": lot_number, "quantity": quantity, "unit": "kg",
            "noExpiry": True, **body.pop("item", {})}
    return await client.post(f"/api/v1/documents/{doc.id}/create-lots", json={"items": [item], **body}), doc


@pytest.mark.asyncio
class TestVoid:
    async def test_voided_load_leaves_every_stock_and_stays_in_the_list(self, client, admin_user, db_session):
        operatore = await _login_as(client, db_session, RoleEnum.OPERATORE)
        product = await _product(db_session)
        lot = await _lot(db_session, product)
        doc = await _document(db_session, "saved")
        keep = (await _move(client, product.id, "IN", 2, lot.id, document_id=doc.id)).json()
        wrong = (await _move(client, product.id, "IN", 10, lot.id, document_id=doc.id)).json()
        assert wrong["created_by_name"] == operatore and wrong["voided_at"] is None
        await _login(client)
        recipe = (await client.post("/api/v1/recipes", json={
            "name": f"Pane {_uid()}", "expected_yield": 1, "yield_unit": "kg",
            "ingredients": [{"product_id": product.id, "quantity": 1, "unit": "kg"}],
        })).json()

        r = await _void(client, wrong["id"], f"  {REASON}  ")
        assert r.status_code == 200, r.text
        body = r.json()
        assert (body["void_reason"], body["voided_by_name"], body["created_by_name"]) == (REASON, "admin", operatore)
        assert body["voided_at"] and body["quantity"] == 10

        # Tutte le giacenze, comprese quelle di inventario e ricette, e il conteggio dei movimenti.
        [row] = (await client.get(f"{MOVEMENTS}/stock", params={"product_id": product.id})).json()
        assert (row["quantity"], row["movements_count"]) == (2, 1)
        [by_doc] = (await client.get(f"{MOVEMENTS}/stock-by-document", params={"document_id": doc.id})).json()
        assert (by_doc["total_in"], by_doc["net_quantity"], by_doc["movements_count"]) == (2, 2, 1)
        [item] = (await client.get("/api/v1/inventory", params={"search": product.name})).json()
        assert item["total_quantity"] == 2
        detail = (await client.get(f"/api/v1/inventory/{product.id}")).json()
        assert [x["quantity"] for x in detail["lots"]] == [2]
        recipe = (await client.get(f"/api/v1/recipes/{recipe['id']}")).json()
        assert recipe["ingredients"][0]["available_quantity"] == 2

        # In elenco resta al suo posto, riconoscibile; include_voided=false la toglie.
        rows = (await client.get(MOVEMENTS, params={"product_id": product.id})).json()
        assert [x["id"] for x in rows] == [wrong["id"], keep["id"]]
        assert (rows[0]["void_reason"], rows[0]["voided_by_name"], rows[0]["created_by_name"]) == (REASON, "admin", operatore)
        assert rows[0]["voided_at"] and rows[1]["voided_at"] is None
        valid = (await client.get(MOVEMENTS, params={"product_id": product.id, "include_voided": "false"})).json()
        assert [x["id"] for x in valid] == [keep["id"]]
        assert (await client.get(f"{MOVEMENTS}/{wrong['id']}")).json()["voided_by_name"] == "admin"

    async def test_product_with_only_voided_movements_has_no_stock(self, client, admin_user, db_session):
        await _login(client)
        product = await _product(db_session)
        movement = (await _move(client, product.id, "IN", 3)).json()
        assert (await _void(client, movement["id"])).status_code == 200
        assert (await client.get(f"{MOVEMENTS}/stock", params={"product_id": product.id})).json() == []
        assert (await client.get("/api/v1/inventory", params={"search": product.name})).json() == []
        # La merce annullata non si può scaricare.
        _assert_insufficient(await _move(client, product.id, "OUT", 1), available=0, requested=1)

    @pytest.mark.parametrize("reason", ["", "ab", "  a  ", "   ", "x" * 501])
    async def test_reason_is_required(self, client, admin_user, db_session, reason):
        await _login(client)
        product = await _product(db_session)
        movement = (await _move(client, product.id, "IN", 1)).json()
        assert (await _void(client, movement["id"], reason)).status_code == 422
        assert await _stock(client, product.id) == 1

    async def test_only_admin_only_once(self, client, admin_user, db_session):
        await _login(client)
        product = await _product(db_session)
        movement = (await _move(client, product.id, "IN", 1)).json()
        assert (await _void(client, 999_999)).status_code == 404
        for role in (RoleEnum.OPERATORE, RoleEnum.LETTURA):
            await _login_as(client, db_session, role)
            assert (await _void(client, movement["id"])).status_code == 403
        await _login(client)
        assert (await _void(client, movement["id"])).status_code == 200
        assert _code(await _void(client, movement["id"], "di nuovo")) == "movement_voided"
        assert (await client.get(f"{MOVEMENTS}/{movement['id']}")).json()["void_reason"] == REASON

    async def test_used_goods_are_refused_until_the_unload_is_voided(self, client, admin_user, db_session):
        await _login(client)
        product = await _product(db_session)
        lot = await _lot(db_session, product)
        load = (await _move(client, product.id, "IN", 10, lot.id)).json()
        unload = (await _move(client, product.id, "OUT", 6.5, lot.id)).json()
        refused = await _void(client, load["id"])
        _assert_insufficient(refused, available=3.5, requested=10)
        message = refused.json()["detail"]["message"]
        assert "già stata usata (ne restano 3,5, da togliere 10)" in message and "Annulla prima gli scarichi" in message
        assert (await _void(client, unload["id"])).status_code == 200
        assert await _stock(client, product.id, lot.id) == 10
        assert (await _void(client, load["id"])).status_code == 200
        assert await _stock(client, product.id, lot.id) == 0

    async def test_delete_is_refused_with_a_message_for_old_apps(self, client, admin_user, db_session):
        await _login(client)
        product = await _product(db_session)
        movement = (await _move(client, product.id, "IN", 1)).json()
        r = await client.delete(f"{MOVEMENTS}/{movement['id']}")
        assert _code(r) == "movement_void_required"
        assert "Aggiorna l'app" in r.json()["detail"]["message"]
        assert await _stock(client, product.id) == 1

    async def test_only_the_note_of_a_valid_movement_changes(self, client, admin_user, db_session):
        await _login(client)
        product, other, supplier = await _product(db_session), await _product(db_session), await _supplier(db_session)
        lot, doc = await _lot(db_session, product), await _document(db_session, "saved")
        movement = (await _move(client, product.id, "IN", 1.125, lot.id, note="Bolla 1")).json()
        url = f"{MOVEMENTS}/{movement['id']}"
        for change in ({"product_id": other.id}, {"lot_id": None}, {"supplier_id": supplier.id}, {"document_id": doc.id},
                       {"type": "OUT"}, {"quantity": 1.124}, {"quantity": 2, "note": "di nascosto"}):
            assert _code(await client.patch(url, json=change)) == "movement_immutable", change
        assert (await client.get(url)).json()["note"] == "Bolla 1"
        same = {k: movement[k] for k in ("product_id", "lot_id", "supplier_id", "document_id", "quantity")}
        r = await client.patch(url, json={**same, "type": "in", "note": "Bolla 12"})
        assert r.status_code == 200, r.text
        assert (r.json()["note"], r.json()["quantity"], r.json()["type"]) == ("Bolla 12", 1.125, "IN")
        assert (await _void(client, movement["id"])).status_code == 200
        assert _code(await client.patch(url, json={"note": "dopo"})) == "movement_voided"

    async def test_author_and_voider_survive_the_removal_of_the_user(self, client, admin_user, db_session):
        """Eliminato l'utente, il movimento e il suo annullamento restano, senza nome."""
        name = await _login_as(client, db_session, RoleEnum.ADMIN)
        product = await _product(db_session)
        movement = (await _move(client, product.id, "IN", 1)).json()
        assert (await _void(client, movement["id"])).json()["voided_by_name"] == name
        await db_session.execute(text("DELETE FROM users WHERE username = :name"), {"name": name})
        await db_session.commit()
        await _login(client)
        [row] = (await client.get(MOVEMENTS, params={"product_id": product.id})).json()
        assert row["void_reason"] == REASON and row["voided_at"]
        assert row["created_by_name"] is None and row["voided_by_name"] is None

    async def test_database_wants_date_and_reason_together(self, db_session):
        product = await _product(db_session)
        db_session.add(Movement(product_id=product.id, type="IN", quantity=1))
        await db_session.commit()
        for half in ("voided_at = now()", "void_reason = 'solo il motivo'"):
            with pytest.raises(IntegrityError):
                await db_session.execute(text(f"UPDATE movements SET {half}"))
            await db_session.rollback()


@pytest.mark.asyncio
class TestLoadAgain:
    async def test_same_lot_is_reused_with_the_new_data(self, client, admin_user, db_session):
        """Carico sbagliato, annullato e rifatto: stesso lotto, dati del carico nuovo."""
        await _login(client)
        product_id, supplier_id = (await _product(db_session)).id, (await _supplier(db_session)).id
        first, _ = await _load(client, db_session, product_id, 50)
        assert first.status_code == 201, first.text
        movement_id, lot_id = first.json()["createdMovements"][0]["movementId"], first.json()["createdLots"][0]["lotId"]
        assert (await client.get(f"{MOVEMENTS}/{movement_id}")).json()["created_by_name"] == "admin"

        again, _ = await _load(client, db_session, product_id, 5)
        assert again.status_code == 409 and "lotto già esistente" in again.text, "carico ancora valido"
        await db_session.rollback()

        assert (await _void(client, movement_id)).status_code == 200
        again, doc = await _load(
            client, db_session, product_id, 5, supplierId=supplier_id, item={"noExpiry": False, "expiryDate": "2027-03-31"},
        )
        assert again.status_code == 201, again.text
        assert again.json()["createdLots"][0]["lotId"] == lot_id
        lot = (await client.get(f"/api/v1/lots/{lot_id}")).json()
        assert (lot["quantity"], lot["supplier_id"], lot["no_expiry"], lot["expiry_date"][:10]) == (
            5, supplier_id, False, "2027-03-31")
        assert await _stock(client, product_id, lot_id) == 5
        rows = (await client.get(MOVEMENTS, params={"lot_id": lot_id})).json()
        assert [(x["quantity"], x["document_id"] == doc.id, bool(x["voided_at"])) for x in rows] == [
            (5, True, False), (50, False, True)]

    async def test_retry_on_a_voided_load_does_not_say_created(self, client, admin_user, db_session):
        """Risposta persa, carico annullato, "Crea lotti" toccato di nuovo: rifiuto con che cosa fare, non 200."""
        await _login(client)
        product_id = (await _product(db_session)).id
        doc_id = (await _document(db_session, "reviewed")).id
        url = f"/api/v1/documents/{doc_id}"
        body = {"items": [{"lineIndex": i, "productId": product_id, "lotNumber": f"L{i}", "quantity": 50, "unit": "kg",
                           "noExpiry": True} for i in range(2)]}
        first, second = (await client.post(f"{url}/create-lots", json=body)).json()["createdMovements"]

        # Annullata una riga su due: il documento ha ancora merce, la risposta elenca solo quella valida.
        assert (await _void(client, first["movementId"])).status_code == 200
        again = await client.post(f"{url}/create-lots", json=body)
        assert again.status_code == 200, again.text
        assert [m["movementId"] for m in again.json()["createdMovements"]] == [second["movementId"]]
        assert [x["lotNumber"] for x in again.json()["createdLots"]] == ["L1"]
        review = {**REVIEW_BODY, "version": 0}
        assert "già stati creati" in (await client.put(f"{url}/review", json=review)).json()["detail"]

        assert (await _void(client, second["movementId"])).status_code == 200
        message = "è stato annullato: per rifarlo carica di nuovo il documento"
        again = await client.post(f"{url}/create-lots", json=body)
        assert _code(again) == "load_voided" and message in again.json()["detail"]["message"]
        # Con una correzione nella revisione l'app salva prima quella: stessa spiegazione.
        refused = await client.put(f"{url}/review", json=review)
        assert refused.status_code == 409 and message in refused.json()["detail"]
        assert await _stock(client, product_id) == 0

    @pytest.mark.parametrize("case", ["senza movimenti", "annullato solo in parte"])
    async def test_other_existing_lots_are_still_refused(self, client, admin_user, db_session, case):
        await _login(client)
        product = await _product(db_session)
        lot = await _lot(db_session, product)
        if case != "senza movimenti":
            voided = (await _move(client, product.id, "IN", 1, lot.id)).json()
            await _move(client, product.id, "IN", 2, lot.id)
            assert (await _void(client, voided["id"])).status_code == 200
        r, _ = await _load(client, db_session, product.id, lot_number=lot.lot_number)
        assert r.status_code == 409 and "Riga 1: lotto già esistente" in r.json()["detail"]

    async def test_initial_quantity_unlocks_when_every_movement_is_voided(self, client, admin_user, db_session):
        await _login(client)
        product = await _product(db_session)
        lot = await _lot(db_session, product)
        movement = (await _move(client, product.id, "IN", 1, lot.id)).json()
        url = f"/api/v1/lots/{lot.id}"
        assert _code(await client.patch(url, json={"quantity": 4})) == "lot_quantity_locked"
        assert (await _void(client, movement["id"])).status_code == 200
        assert (await client.patch(url, json={"quantity": 4})).json()["quantity"] == 4


@pytest.mark.asyncio
class TestDeleteKeepsTraceability:
    async def test_lot_with_a_voided_movement(self, client, admin_user, db_session):
        await _login(client)
        product = await _product(db_session)
        lot = await _lot(db_session, product)
        movement = (await _move(client, product.id, "IN", 1, lot.id)).json()
        await _void(client, movement["id"])
        r = await client.delete(f"/api/v1/lots/{lot.id}")
        assert _code(r) == "lot_in_use" and "annulla il movimento di carico" in r.json()["detail"]["message"]
        [row] = (await client.get(MOVEMENTS, params={"product_id": product.id})).json()
        assert row["lot_number"] == lot.lot_number

    @pytest.mark.parametrize("link", ["lotto", "movimento"])
    async def test_supplier_in_use(self, client, admin_user, db_session, link):
        await _login(client)
        product, supplier = await _product(db_session), await _supplier(db_session)
        if link == "lotto":
            db_session.add(Lot(product_id=product.id, supplier_id=supplier.id, lot_number="L1", quantity=1))
            await db_session.commit()
        else:
            await _move(client, product.id, "IN", 1, supplier_id=supplier.id)
        r = await client.delete(f"/api/v1/suppliers/{supplier.id}")
        assert _code(r) == "supplier_in_use" and "correggilo" in r.json()["detail"]["message"]
        assert (await client.get(f"/api/v1/suppliers/{supplier.id}")).status_code == 200

    async def test_supplier_only_proposed_on_a_product_is_deleted(self, client, admin_user, db_session):
        """Il fornitore predefinito di un prodotto è solo una proposta: resta SET NULL."""
        await _login(client)
        supplier = await _supplier(db_session)
        db_session.add(Product(name="Farina", default_unit="kg", default_supplier_id=supplier.id))
        await db_session.commit()
        assert (await client.delete(f"/api/v1/suppliers/{supplier.id}")).status_code == 204
        assert (await db_session.execute(text("SELECT default_supplier_id FROM products"))).scalar_one() is None

    @pytest.mark.parametrize("case", ["linked", "movimento annullato", "ocr_error con movimento"])
    async def test_document_with_loaded_goods_keeps_row_and_file(self, client, admin_user, db_session, case):
        await _login(client)
        uploaded = (await client.post(
            "/api/v1/documents/upload", files={"file": ("ddt.pdf", b"%PDF-1.4 origine", "application/pdf")})).json()
        doc = (await db_session.execute(select(Document).where(Document.id == uploaded["id"]))).scalar_one()
        if case != "linked":
            product = await _product(db_session)
            movement = (await _move(client, product.id, "IN", 1, document_id=doc.id)).json()
            await _void(client, movement["id"])
        doc.status = {"linked": "linked", "movimento annullato": "saved"}.get(case, "ocr_error")
        await db_session.commit()
        r = await client.delete(f"/api/v1/documents/{doc.id}")
        assert _code(r) == "document_in_use" and "annulla i suoi movimenti" in r.json()["detail"]["message"]
        assert (await client.get(f"/api/v1/documents/{doc.id}/file")).content == b"%PDF-1.4 origine"

    async def test_file_survives_a_failed_commit_and_goes_after_a_good_one(self, client, admin_user, db_session, monkeypatch):
        await _login(client)
        doc = (await client.post(
            "/api/v1/documents/upload", files={"file": ("ddt.pdf", b"%PDF-1.4 x", "application/pdf")})).json()
        path, url = document_file_path(doc["storage_path"]), f"/api/v1/documents/{doc['id']}"

        async def broken_commit():
            raise RuntimeError("database spento")

        with monkeypatch.context() as patched:
            patched.setattr(db_session, "commit", broken_commit)
            assert (await client.delete(url)).status_code == 500
        await db_session.rollback()
        assert (await client.get(f"{url}/file")).status_code == 200, "documento e file ancora insieme"
        assert (await client.delete(url)).status_code == 204
        assert not os.path.exists(path)

    async def test_file_that_cannot_be_removed_does_not_fail_the_request(self, client, admin_user, monkeypatch):
        await _login(client)
        doc = (await client.post(
            "/api/v1/documents/upload", files={"file": ("ddt.pdf", b"%PDF-1.4 x", "application/pdf")})).json()

        def refused(_path):
            raise PermissionError("sola lettura")

        monkeypatch.setattr("app.api.v1.documents.os.remove", refused)
        assert (await client.delete(f"/api/v1/documents/{doc['id']}")).status_code == 204
        assert (await client.get(f"/api/v1/documents/{doc['id']}")).status_code == 404

    @pytest.mark.parametrize("model", [Lot, Supplier, Document])
    async def test_database_refuses_even_without_the_endpoint_check(self, client, admin_user, db_session, model):
        """FK RESTRICT e nessun collegamento azzerato dall'ORM prima della DELETE."""
        await _login(client)
        product, supplier = await _product(db_session), await _supplier(db_session)
        lot, doc = await _lot(db_session, product), await _document(db_session, "saved")
        await _move(client, product.id, "IN", 1, lot.id, supplier_id=supplier.id, document_id=doc.id)
        target = {Lot: lot, Supplier: supplier, Document: doc}[model]
        await db_session.delete(target)
        with pytest.raises(IntegrityError):
            await db_session.commit()
        await db_session.rollback()
        [row] = (await db_session.execute(text("SELECT lot_id, supplier_id, document_id FROM movements"))).all()
        assert None not in row


@pytest.mark.asyncio
class TestPreparationVoid:
    async def test_author_of_the_voiding_is_returned(self, client, admin_user, db_session):
        await _login(client)
        product = await _product(db_session)
        await client.post(f"/api/v1/products/{product.id}/allergens/confirm",
                          json={"allergens": [], "may_contain": [], "no_allergens": True})
        recipe = (await client.post("/api/v1/recipes", json={
            "name": f"Pane {_uid()}", "expected_yield": 1, "yield_unit": "kg",
            "ingredients": [{"product_id": product.id, "quantity": 1, "unit": "kg"}],
        })).json()
        prep = (await client.post(f"/api/v1/recipes/{recipe['id']}/preparations", json={
            "produced_quantity": 1, "shelf_life_preset": "3_days", "date_type": "use_by", "storage_condition": "dry_place",
        })).json()
        assert prep["voided_by_name"] is None
        url = f"/api/v1/preparations/{prep['id']}"
        assert (await client.post(f"{url}/void", json={"reason": "     "})).status_code == 422, "motivo di soli spazi"
        voided = (await client.post(f"{url}/void", json={"reason": f" {REASON} "})).json()
        listed = [p for p in (await client.get("/api/v1/preparations")).json() if p["id"] == prep["id"]]
        for seen in (voided, (await client.get(url)).json(), *listed):
            assert (seen["voided_by_name"], seen["void_reason"]) == ("admin", REASON)
        assert len(listed) == 1


@pytest.mark.asyncio
class TestConcurrency:
    async def _movement_id(self, lot_id: int) -> int:
        return await _scalar(f"SELECT id FROM movements WHERE lot_id = {lot_id}")

    async def test_two_voids_only_one_wins(self, live_client):  # noqa: F811
        product_id, lot_id = await _committed_stock_setup(10)
        movement_id = await self._movement_id(lot_id)
        results = await asyncio.gather(*[_void(live_client, movement_id, f"motivo {n}") for n in (1, 2)])
        assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]
        winner = next(r for r in results if r.status_code == 200).json()
        assert _code(next(r for r in results if r.status_code == 409)) == "movement_voided"
        saved = (await live_client.get(f"{MOVEMENTS}/{movement_id}")).json()
        assert saved["void_reason"] == winner["void_reason"], "il motivo di chi è arrivato prima non cambia"
        assert await _stock(live_client, product_id, lot_id) == 0

    async def test_void_waits_for_an_unload_in_progress(self, live_client):  # noqa: F811
        """Scarico da 6 già iniziato, non confermato: l'annullamento aspetta, lo vede e rifiuta."""
        from app.api.v1.movements import _lock_stock_buckets
        from app.database import AsyncSessionLocal

        product_id, lot_id = await _committed_stock_setup(10)
        movement_id = await self._movement_id(lot_id)
        async with AsyncSessionLocal() as s1:
            await _lock_stock_buckets(s1, {(product_id, lot_id)})
            s1.add(Movement(product_id=product_id, lot_id=lot_id, type="OUT", quantity=6))
            await s1.flush()
            task = asyncio.create_task(_void(live_client, movement_id))
            await asyncio.sleep(1.0)
            assert not task.done(), "l'annullamento non ha atteso lo scarico in corso"
            await s1.commit()
        _assert_insufficient(await asyncio.wait_for(task, timeout=15), available=4, requested=10)

    async def test_void_and_unload_together_never_go_below_zero(self, live_client):  # noqa: F811
        for _ in range(5):
            product_id, lot_id = await _committed_stock_setup(10)
            movement_id = await self._movement_id(lot_id)
            voided, unload = await asyncio.gather(
                _void(live_client, movement_id), _move(live_client, product_id, "OUT", 6, lot_id=lot_id),
            )
            assert (voided.status_code, unload.status_code) in ((200, 409), (409, 201)), (voided.text, unload.text)
            assert await _stock(live_client, product_id, lot_id) == (0 if voided.status_code == 200 else 4)

    async def test_second_void_waits_for_the_first(self, live_client):  # noqa: F811
        """Annullamento già iniziato da un altro: il secondo aspetta e non ne riscrive il motivo."""
        from app.database import AsyncSessionLocal

        product_id, lot_id = await _committed_stock_setup(10)
        movement_id = await self._movement_id(lot_id)
        async with AsyncSessionLocal() as s1:
            await s1.execute(text("UPDATE movements SET voided_at = now(), void_reason = 'primo' WHERE id = :id"), {"id": movement_id})
            task = asyncio.create_task(_void(live_client, movement_id, "secondo"))
            await asyncio.sleep(1.0)
            assert not task.done()
            await s1.commit()
        assert _code(await asyncio.wait_for(task, timeout=15)) == "movement_voided"
        assert (await live_client.get(f"{MOVEMENTS}/{movement_id}")).json()["void_reason"] == "primo"

    async def test_two_loads_never_reuse_the_same_voided_lot(self, live_client):  # noqa: F811
        """Un carico sta già riusando il lotto: il secondo aspetta, lo trova in uso e viene rifiutato."""
        from app.api.v1.documents import _lock_voided_lot
        from app.database import AsyncSessionLocal

        product_id, lot_id = await _committed_stock_setup(10)
        assert (await _void(live_client, await self._movement_id(lot_id))).status_code == 200
        number = await _scalar(f"SELECT lot_number FROM lots WHERE id = {lot_id}")
        async with AsyncSessionLocal() as s:
            doc_id = (await _document(s, "reviewed")).id
        body = {"items": [{"lineIndex": 0, "productId": product_id, "lotNumber": number, "quantity": 3, "unit": "kg", "noExpiry": True}]}
        async with AsyncSessionLocal() as s1:
            assert (await _lock_voided_lot(s1, product_id, number)).id == lot_id
            s1.add(Movement(product_id=product_id, lot_id=lot_id, type="IN", quantity=4))
            await s1.flush()
            task = asyncio.create_task(live_client.post(f"/api/v1/documents/{doc_id}/create-lots", json=body))
            await asyncio.sleep(1.0)
            assert not task.done()
            await s1.commit()
        response = await asyncio.wait_for(task, timeout=15)
        assert response.status_code == 409 and "lotto già esistente" in response.text, response.text
        assert await _stock(live_client, product_id, lot_id) == 4

    async def test_reload_waits_for_a_void_without_deadlock(self, live_client):  # noqa: F811
        """L'annullamento tiene prodotto e lotto: il carico rifatto aspetta e poi riusa il lotto."""
        from app.api.v1.movements import _lock_stock_buckets
        from app.database import AsyncSessionLocal

        product_id, lot_id = await _committed_stock_setup(10)
        movement_id = await self._movement_id(lot_id)
        number = await _scalar(f"SELECT lot_number FROM lots WHERE id = {lot_id}")
        async with AsyncSessionLocal() as s:
            doc_id = (await _document(s, "reviewed")).id
        body = {"items": [{"lineIndex": 0, "productId": product_id, "lotNumber": number, "quantity": 3, "unit": "kg", "noExpiry": True}]}
        async with AsyncSessionLocal() as s1:
            # Come l'annullamento: prima il prodotto, poi (dopo che l'altro è partito) il lotto.
            await _lock_stock_buckets(s1, {(product_id, None)})
            task = asyncio.create_task(live_client.post(f"/api/v1/documents/{doc_id}/create-lots", json=body))
            await asyncio.sleep(1.0)
            assert not task.done()
            await _lock_stock_buckets(s1, {(None, lot_id)})
            await s1.execute(text("UPDATE movements SET voided_at = now(), void_reason = 'prova' WHERE id = :id"), {"id": movement_id})
            await s1.commit()
        response = await asyncio.wait_for(task, timeout=15)
        assert response.status_code == 201, response.text
        assert response.json()["createdLots"][0]["lotId"] == lot_id

    async def test_lot_deletion_waits_for_a_movement_in_progress(self, live_client):  # noqa: F811
        from app.database import AsyncSessionLocal

        async with AsyncSessionLocal() as s1:
            product = await _product(s1)
            lot = await _lot(s1, product)
            s1.add(Movement(product_id=product.id, lot_id=lot.id, type="IN", quantity=1))
            await s1.flush()
            task = asyncio.create_task(live_client.delete(f"/api/v1/lots/{lot.id}"))
            await asyncio.sleep(1.0)
            assert not task.done(), "la cancellazione non ha atteso il movimento in corso"
            await s1.commit()
        assert _code(await asyncio.wait_for(task, timeout=15)) == "lot_in_use"


class TestMigration016:
    LINKS = {"fk_movements_lot_id_lots", "fk_movements_supplier_id_suppliers",
             "fk_movements_document_id_documents", "fk_lots_supplier_id_suppliers"}

    async def test_no_step_changes_the_stock(self, migrated_database):
        async def stock(voided_exists: bool) -> list:
            valid = "WHERE voided_at IS NULL" if voided_exists else ""
            return [tuple(r) for r in await _sql(
                "SELECT product_id, lot_id, sum(CASE type WHEN 'IN' THEN quantity ELSE -quantity END)::float8 "
                f"FROM movements {valid} GROUP BY product_id, lot_id ORDER BY product_id, lot_id NULLS LAST")]

        async def movements() -> list:
            return [tuple(r) for r in await _sql(
                "SELECT id, product_id, lot_id, supplier_id, document_id, type, quantity, note, created_at, updated_at "
                "FROM movements ORDER BY id")]

        async def on_delete() -> set:
            rows = await _sql("SELECT conname::text, confdeltype::text FROM pg_constraint WHERE contype = 'f'")
            return {rule for name, rule in rows if name in self.LINKS}

        async def columns() -> int:
            return await _scalar("SELECT count(*) FROM information_schema.columns WHERE table_name = 'movements' "
                                 "AND column_name IN ('created_by', 'voided_at', 'voided_by', 'void_reason')")

        try:
            _ok(_alembic(migrated_database, "downgrade", REV_015))
            assert await columns() == 0 and await on_delete() == {"n"}
            await _sql("INSERT INTO users (username, password_hash, role, is_active, created_at, updated_at) "
                       "VALUES ('anna', 'x', 'admin', true, now(), now())")
            await _sql("INSERT INTO products (name, default_unit, allergens, may_contain, created_at, updated_at) "
                       "VALUES ('Farina', 'kg', '{}', '{}', now(), now())")
            await _sql("INSERT INTO suppliers (name, created_at, updated_at) VALUES ('Molino', now(), now())")
            await _sql("INSERT INTO documents (file_name, status, review_version, created_at, updated_at) "
                       "VALUES ('ddt.pdf', 'linked', 0, now(), now())")
            await _sql("INSERT INTO lots (product_id, supplier_id, quantity, lot_number, created_at, updated_at) "
                       "VALUES (1, 1, 10, 'A', now(), now()), (1, 1, 5, 'B', now(), now())")
            await _sql(
                "INSERT INTO movements (product_id, lot_id, supplier_id, document_id, type, quantity, note, created_at, updated_at) VALUES "
                "(1, 1, 1, 1, 'IN', 10, 'carico A', now(), now()), (1, 1, NULL, NULL, 'OUT', 4, NULL, now(), now()), "
                "(1, 2, 1, 1, 'IN', 5.125, 'carico B', now(), now()), (1, NULL, NULL, NULL, 'IN', 3, NULL, now(), now()), "
                "(1, 1, NULL, NULL, 'OUT', 1, 'scarico sbagliato', now(), now())")
            before = await movements()
            assert await stock(False) == [(1, 1, 5.0), (1, 2, 5.125), (1, None, 3.0)]

            _ok(_alembic(migrated_database, "upgrade", REV_016))
            assert await movements() == before, "nessun dato esistente riscritto"
            assert await columns() == 4 and await on_delete() == {"r"}
            assert await _scalar("SELECT count(*) FROM movements WHERE created_by IS NOT NULL OR voided_at IS NOT NULL") == 0
            assert await stock(True) == [(1, 1, 5.0), (1, 2, 5.125), (1, None, 3.0)]
            # Annullati: il carico di B (da anna) e uno scarico di A (da un utente poi eliminato, motivo lunghissimo).
            await _sql("UPDATE movements SET voided_at = '2026-12-31T23:30:00Z', voided_by = 1, void_reason = 'lotto sbagliato' WHERE id = 3")
            await _sql(f"UPDATE movements SET voided_at = now(), void_reason = '{'x' * 500}' WHERE id = 5")
            voided_stock = [(1, 1, 6.0), (1, None, 3.0)]
            assert await stock(True) == voided_stock

            _ok(_alembic(migrated_database, "downgrade", REV_015))
            assert await columns() == 0 and await on_delete() == {"n"}
            assert [r for r in await stock(False) if r[2] != 0] == voided_stock, "nessun movimento annullato torna valido"
            after = await movements()
            assert after[:5] == before, "i movimenti di prima restano com'erano"
            undo_load, undo_unload = after[5:]
            assert undo_load[1:7] == (1, 2, 1, 1, "OUT", before[2][6]), "stesso prodotto, lotto, fornitore, documento e quantità"
            # Il giorno è quello del laboratorio: le 23:30 UTC del 31 dicembre sono già il 1° gennaio in Italia.
            assert undo_load[7] == "Annullamento del movimento 3, fatto il 01/01/2027 da anna - lotto sbagliato"
            assert undo_unload[1:7] == (1, 1, None, None, "IN", before[4][6])
            assert undo_unload[7].startswith("Annullamento del movimento 5, fatto il ") and len(undo_unload[7]) == 500

            _ok(_alembic(migrated_database, "upgrade", "head"))
            _ok(_alembic(migrated_database, "check"))
            assert [r for r in await stock(True) if r[2] != 0] == voided_stock
            assert await movements() == after
        finally:
            await _restore_head(migrated_database)
