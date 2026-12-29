"""Verifica degli allergeni (migrazione 014, audit D49): conferma, ruoli, ritorno a "da verificare",
blocco delle preparazioni, upgrade e downgrade con dati."""
from datetime import datetime, timezone

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.auth.security import hash_password
from app.models import Product, RoleEnum, User
from tests.lab_clock import stop_clock
from tests.test_migration_012 import _alembic, _ok, _restore_head, _scalar, _sql

ADMIN = {"username": "admin", "password": "adminpass123"}
OPERATORE = {"username": "testuser", "password": "testpass123"}
LETTURA = {"username": "lettura-014", "password": "letturapass1"}
PREP = {"produced_quantity": 1, "shelf_life_preset": "3_days", "date_type": "use_by", "storage_condition": "refrigerated"}
REV_013, REV_014 = "013_recipes_labels", "014_allergens_verification"


async def login(client: AsyncClient, creds: dict) -> None:
    r = await client.post("/api/v1/auth/login", json=creds)
    assert r.status_code == 200, r.text


async def new_product(client: AsyncClient, name: str, **extra) -> dict:
    r = await client.post("/api/v1/products", json={"name": name, "default_unit": "kg", **extra})
    assert r.status_code == 201, r.text
    return r.json()


def confirm(client: AsyncClient, product: dict, **changes):
    body = {"allergens": product["allergens"], "may_contain": product["may_contain"],
            "no_allergens": not product["allergens"], **changes}
    return client.post(f"/api/v1/products/{product['id']}/allergens/confirm", json=body)


@pytest.fixture
async def lettura_user(db_session) -> User:
    user = User(username=LETTURA["username"], password_hash=hash_password(LETTURA["password"]), role=RoleEnum.LETTURA, is_active=True)
    db_session.add(user)
    await db_session.commit()
    return user


class TestConfirm:
    async def test_operator_confirms_and_who_and_when_are_saved(self, client: AsyncClient, test_user):
        await login(client, OPERATORE)
        latte = await new_product(client, "Latte", allergens=["milk"], may_contain=["nuts"])
        assert latte["allergens_verified_at"] is None and latte["allergens_verified_by"] is None, "un prodotto nuovo è da verificare"
        before = datetime.now(timezone.utc)
        r = await confirm(client, latte)
        assert r.status_code == 200, r.text
        body = r.json()
        assert before <= datetime.fromisoformat(body["allergens_verified_at"].replace("Z", "+00:00")) <= datetime.now(timezone.utc)
        assert body["allergens_verified_by"] == test_user.id and body["allergens_verified_by_name"] == "testuser"
        assert body["allergens"] == ["milk"] and body["may_contain"] == ["nuts"], "la conferma non cambia l'elenco"
        detail = (await client.get(f"/api/v1/products/{latte['id']}")).json()
        assert detail["allergens_verified_by_name"] == "testuser"
        listed = (await client.get("/api/v1/products?search=Latte")).json()[0]
        assert listed["allergens_verified_at"] == body["allergens_verified_at"]

    async def test_roles(self, client: AsyncClient, admin_user, lettura_user):
        assert (await client.post("/api/v1/products/1/allergens/confirm", json={"allergens": [], "may_contain": []})).status_code == 401
        await login(client, ADMIN)
        uova = await new_product(client, "Uova", allergens=["eggs"])
        await login(client, LETTURA)
        assert (await confirm(client, uova)).status_code == 403
        assert (await client.get(f"/api/v1/products/{uova['id']}")).json()["allergens_verified_at"] is None
        await login(client, ADMIN)
        assert (await confirm(client, uova)).status_code == 200
        assert (await confirm(client, {**uova, "id": 999})).status_code == 404

    async def test_no_allergens_is_an_explicit_choice(self, client: AsyncClient, test_user):
        await login(client, OPERATORE)
        sale = await new_product(client, "Sale")
        r = await confirm(client, sale, no_allergens=False)
        assert r.status_code == 422 and r.json()["detail"]["code"] == "no_allergens_choice"
        assert (await confirm(client, sale)).status_code == 200
        burro = await new_product(client, "Burro", allergens=["milk"])
        assert (await confirm(client, burro, no_allergens=True)).status_code == 422, "nessun allergene contraddice l'elenco"

    async def test_confirming_a_list_changed_meanwhile_is_refused(self, client: AsyncClient, test_user):
        await login(client, OPERATORE)
        crema = await new_product(client, "Crema", allergens=["milk"])
        await client.patch(f"/api/v1/products/{crema['id']}", json={"allergens": ["milk", "eggs"]})
        r = await confirm(client, crema)
        assert r.status_code == 409 and r.json()["detail"]["code"] == "allergens_changed"
        r = await confirm(client, {**crema, "allergens": ["milk", "eggs"]}, may_contain=["nuts"])
        assert r.status_code == 409, "anche le tracce devono coincidere"
        assert (await client.get(f"/api/v1/products/{crema['id']}")).json()["allergens_verified_at"] is None

    async def test_saving_over_a_list_changed_by_another_device_is_refused(self, client: AsyncClient, test_user):
        """D58: A apre [glutine], B aggiunge la soia e conferma, A salva il suo elenco vecchio."""
        await login(client, OPERATORE)
        farina = await new_product(client, "Farina", allergens=["cereals_containing_gluten"])
        url = f"/api/v1/products/{farina['id']}"
        seen_by_a = {"seen_allergens": farina["allergens"], "seen_may_contain": farina["may_contain"]}
        r = await client.patch(url, json={"allergens": ["cereals_containing_gluten", "soybeans"], **seen_by_a})
        assert r.status_code == 200, r.text
        confirmed = (await confirm(client, r.json())).json()

        r = await client.patch(url, json={
            "label_name": "farina di grano", "allergens": ["cereals_containing_gluten", "eggs"], "may_contain": [], **seen_by_a})
        assert r.status_code == 409 and r.json()["detail"]["code"] == "allergens_changed"
        after = (await client.get(url)).json()
        assert after == confirmed, "rifiutata per intero: soia, conferma e nome restano"

        # Solo il nome: nessun elenco inviato, la soia e la conferma restano.
        r = await client.patch(url, json={"label_name": "farina di grano"})
        assert r.status_code == 200 and r.json()["label_name"] == "farina di grano"
        assert r.json()["allergens"] == ["cereals_containing_gluten", "soybeans"] and r.json()["allergens_verified_at"]

    async def test_seen_lists_cover_traces_and_are_optional(self, client: AsyncClient, test_user):
        await login(client, OPERATORE)
        latte = await new_product(client, "Latte", allergens=["milk"], may_contain=["nuts", "soybeans"])
        url = f"/api/v1/products/{latte['id']}"
        r = await client.patch(url, json={"allergens": ["milk", "eggs"], "seen_allergens": ["milk"], "seen_may_contain": ["nuts"]})
        assert r.status_code == 409, "anche le tracce viste devono coincidere"
        r = await client.patch(url, json={"allergens": ["milk", "eggs"], "seen_allergens": ["milk"], "seen_may_contain": ["soybeans", "nuts"]})
        assert r.status_code == 200, "l'ordine non conta"
        assert "seen_allergens" not in r.json()
        assert (await client.patch(url, json={"seen_allergens": ["grano"]})).status_code == 422
        # Client non aggiornati: senza gli elenchi visti si salva come prima.
        r = await client.patch(url, json={"allergens": [], "may_contain": []})
        assert r.status_code == 200 and r.json()["allergens"] == []

    @pytest.mark.parametrize("change, still_verified", [
        ({"allergens": ["milk", "eggs"]}, False),
        ({"allergens": []}, False),
        ({"allergens": None}, False),
        ({"may_contain": ["soybeans"]}, False),
        ({"allergens": ["milk"], "may_contain": []}, True),
        ({"label_name": "latte fresco"}, True),
        ({"sku": "L-1"}, True),
    ])
    async def test_changing_allergens_needs_a_new_confirmation(self, client: AsyncClient, test_user, change, still_verified):
        await login(client, OPERATORE)
        latte = await new_product(client, "Latte", allergens=["milk"])
        assert (await confirm(client, latte)).status_code == 200
        r = await client.patch(f"/api/v1/products/{latte['id']}", json=change)
        assert r.status_code == 200, r.text
        assert (r.json()["allergens_verified_at"] is not None) is still_verified
        assert (r.json()["allergens_verified_by"] is not None) is still_verified

    async def test_verification_cannot_be_written_directly(self, client: AsyncClient, test_user):
        await login(client, OPERATORE)
        forged = {"allergens_verified_at": "2026-01-01T00:00:00Z", "allergens_verified_by": 1}
        p = await new_product(client, "Miele", **forged)
        assert p["allergens_verified_at"] is None
        r = await client.patch(f"/api/v1/products/{p['id']}", json=forged)
        assert r.json()["allergens_verified_at"] is None

    async def test_deleted_user_leaves_the_date_and_author_needs_a_date(self, client: AsyncClient, test_user, db_session):
        await login(client, OPERATORE)
        p = await new_product(client, "Riso")
        assert (await confirm(client, p)).status_code == 200
        await db_session.execute(text("DELETE FROM refresh_sessions"))
        await db_session.execute(text("DELETE FROM users WHERE username = 'testuser'"))
        await db_session.commit()
        row = (await db_session.execute(text("SELECT allergens_verified_at, allergens_verified_by FROM products"))).one()
        assert row[0] is not None and row[1] is None
        user = User(username="altro", password_hash="x", role=RoleEnum.OPERATORE, is_active=True)
        db_session.add(user)
        await db_session.flush()
        db_session.add(Product(name="Senza data", default_unit="kg", allergens_verified_by=user.id))
        with pytest.raises(IntegrityError):
            await db_session.commit()
        await db_session.rollback()


class TestPreparationBlock:
    async def test_refused_with_the_products_then_allowed(self, client: AsyncClient, test_user, db_session, monkeypatch):
        stop_clock(monkeypatch, "2026-12-27T11:00")
        await login(client, OPERATORE)
        farina = await new_product(client, "Farina 00", allergens=["cereals_containing_gluten"])
        sale = await new_product(client, "Sale")
        latte = await new_product(client, "Latte", allergens=["milk"], may_contain=["nuts"])
        assert (await confirm(client, latte)).status_code == 200
        recipe = (await client.post("/api/v1/recipes", json={
            "name": "Pane", "expected_yield": 1, "yield_unit": "kg",
            "ingredients": [{"product_id": p["id"], "quantity": 1, "unit": "kg"} for p in (farina, sale, latte)],
        })).json()
        assert [(i["product_name"], i["allergens_verified"]) for i in recipe["ingredients"]] == [
            ("Farina 00", False), ("Sale", False), ("Latte", True)]
        assert recipe["ingredients"][2]["allergens"] == ["milk"] and recipe["ingredients"][2]["may_contain"] == ["nuts"]

        url = f"/api/v1/recipes/{recipe['id']}/preparations"
        body = dict(PREP, produced_at="2026-12-27")
        r = await client.post(url, json=body)
        assert r.status_code == 409, r.text
        assert r.json()["detail"] == {
            "code": "allergens_unverified",
            "message": "Allergeni da verificare: Farina 00, Sale.",
            "products": [{"id": farina["id"], "name": "Farina 00"}, {"id": sale["id"], "name": "Sale"}],
        }
        assert (await client.get("/api/v1/preparations")).json() == []

        for p in (farina, sale):
            assert (await confirm(client, p)).status_code == 200
        made = await client.post(url, json=body)
        assert made.status_code == 201, made.text
        assert made.json()["lot_code"] == "L20261227-01", "il rifiuto non consuma numeri di lotto"
        assert all(i["allergensVerifiedAt"] for i in made.json()["label"]["ingredientSnapshot"])

        # Modifica dopo la conferma: nuove preparazioni bloccate, etichetta già creata intatta.
        await client.patch(f"/api/v1/products/{sale['id']}", json={"may_contain": ["celery"]})
        again = await client.post(url, json=body)
        assert again.status_code == 409 and [p["name"] for p in again.json()["detail"]["products"]] == ["Sale"]
        old = (await client.get(f"/api/v1/preparations/{made.json()['id']}")).json()
        assert old["label"] == made.json()["label"]


class TestMigration014:
    async def test_upgrade_keeps_allergens_and_marks_all_to_verify_downgrade_loses_only_confirmations(self, migrated_database):
        async def products():
            return [tuple(r) for r in await _sql("SELECT name, allergens, may_contain, label_name, updated_at FROM products ORDER BY id")]

        async def columns():
            return {r[0] for r in await _sql(
                "SELECT column_name FROM information_schema.columns WHERE table_name = 'products' AND column_name LIKE 'allergens_verified%'")}

        try:
            _ok(_alembic(migrated_database, "downgrade", REV_013))
            assert await columns() == set()
            for name, allergens, traces in (("Latte", "{milk}", "{nuts}"), ("Sale", "{}", "{}")):
                await _sql("INSERT INTO products (name, default_unit, allergens, may_contain, created_at, updated_at) "
                           f"VALUES (:n, 'kg', '{allergens}', '{traces}', now(), now())", {"n": name})
            before = await products()

            _ok(_alembic(migrated_database, "upgrade", REV_014))
            assert await products() == before, "nessun dato esistente riscritto"
            assert await _scalar("SELECT count(*) FROM products WHERE allergens_verified_at IS NULL") == 2
            await _sql("UPDATE products SET allergens_verified_at = now() WHERE name = 'Latte'")

            # Ritorno indietro: spariscono solo le conferme.
            _ok(_alembic(migrated_database, "downgrade", REV_013))
            assert await _scalar("SELECT version_num FROM alembic_version") == REV_013
            assert await columns() == set()
            assert await products() == before, "allergeni e tracce intatti"

            # Di nuovo avanti: tutti da verificare, schema allineato ai modelli.
            _ok(_alembic(migrated_database, "upgrade", "head"))
            assert await _scalar("SELECT count(*) FROM products WHERE allergens_verified_at IS NOT NULL") == 0
            _ok(_alembic(migrated_database, "check"))
        finally:
            await _restore_head(migrated_database)
