"""PR-12a: ricette, preparazioni ed etichette su PostgreSQL (docs/design/recipes-labels-backend.md)."""
import asyncio
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from httpx import AsyncClient
from sqlalchemy.exc import IntegrityError

from app.api.v1.recipes import expiry_date, get_recipe, next_lot_code, update_recipe
from app.auth.security import hash_password
from app.config import settings
from app.models import Movement, Product, Recipe, RecipePreparation, RoleEnum, User

from .lab_clock import stop_clock

ADMIN = {"username": "admin", "password": "adminpass123"}
OPERATORE = {"username": "testuser", "password": "testpass123"}
LETTURA = {"username": "lettura-pr12", "password": "letturapass1"}


async def login(client: AsyncClient, creds: dict) -> None:
    r = await client.post("/api/v1/auth/login", json=creds)
    assert r.status_code == 200, r.text


@pytest.fixture
async def lettura_user(db_session) -> User:
    user = User(username=LETTURA["username"], password_hash=hash_password(LETTURA["password"]),
                role=RoleEnum.LETTURA, is_active=True)
    db_session.add(user)
    await db_session.commit()
    return user


@pytest.fixture
async def products(db_session) -> dict:
    """Farina (glutine), latte (latte, tracce di frutta a guscio), sale; giacenza della farina 7 kg.
    Allergeni già confermati: senza, le preparazioni sono rifiutate (test_allergens_verification.py)."""
    ok = {"allergens_verified_at": datetime.now(timezone.utc)}
    farina = Product(name="Farina 00", default_unit="kg", label_name="farina di grano tenero tipo 00",
                     allergens=["cereals_containing_gluten"], **ok)
    latte = Product(name="Latte intero", default_unit="l", allergens=["milk"], may_contain=["nuts", "milk"], **ok)
    sale = Product(name="Sale fino", default_unit="kg", **ok)
    db_session.add_all([farina, latte, sale])
    await db_session.flush()
    db_session.add_all([
        Movement(product_id=farina.id, type="IN", quantity=10),
        Movement(product_id=farina.id, type="OUT", quantity=3),
    ])
    await db_session.commit()
    return {"farina": farina.id, "latte": latte.id, "sale": sale.id}


def recipe_body(products: dict, name: str = "Pane al latte", **extra) -> dict:
    body = {
        "name": name,
        "description": "Impasto morbido",
        "expected_yield": 5,
        "yield_unit": "kg",
        "ingredients": [
            {"product_id": products["sale"], "quantity": 0.05, "unit": "kg"},
            {"product_id": products["farina"], "quantity": 3, "unit": "kg"},
            {"product_id": products["latte"], "quantity": 1.5, "unit": "l"},
        ],
    }
    body.update(extra)
    return body


PREP = {"produced_quantity": 5, "shelf_life_preset": "3_days", "date_type": "use_by", "storage_condition": "refrigerated"}


# --- Prodotti: campi dell'etichetta -------------------------------------------------------------
class TestProductLabelFields:
    async def test_create_list_and_normalize(self, client: AsyncClient, admin_user):
        await login(client, ADMIN)
        r = await client.post("/api/v1/products", json={
            "name": "Burro", "default_unit": "kg", "label_name": "burro (latte)",
            "allergens": ["milk", "eggs", "milk"], "may_contain": ["nuts"],
        })
        assert r.status_code == 201, r.text
        body = r.json()
        assert body["allergens"] == ["eggs", "milk"], "senza duplicati, nell'ordine dei 14 allergeni"
        assert body["label_name"] == "burro (latte)"
        listed = (await client.get("/api/v1/products?search=Burro")).json()
        assert listed[0]["allergens"] == ["eggs", "milk"] and listed[0]["may_contain"] == ["nuts"]

    async def test_unknown_allergen_and_null_patch(self, client: AsyncClient, admin_user, products):
        await login(client, ADMIN)
        r = await client.post("/api/v1/products", json={"name": "X", "default_unit": "kg", "allergens": ["glutine"]})
        assert r.status_code == 422
        r = await client.patch(f"/api/v1/products/{products['latte']}", json={"allergens": None, "label_name": "latte"})
        assert r.status_code == 200, r.text
        assert r.json()["allergens"] == [] and r.json()["label_name"] == "latte"

    async def test_db_rejects_unknown_allergen(self, db_session):
        db_session.add(Product(name="Y", default_unit="kg", allergens=["arachidi"]))
        with pytest.raises(IntegrityError):
            await db_session.commit()
        await db_session.rollback()

    async def test_product_used_in_recipe_cannot_be_deleted(self, client: AsyncClient, admin_user, products):
        await login(client, ADMIN)
        assert (await client.post("/api/v1/recipes", json=recipe_body(products))).status_code == 201
        r = await client.delete(f"/api/v1/products/{products['sale']}")
        assert r.status_code == 409
        assert r.json()["detail"]["code"] == "product_in_use"


# --- Ricette ------------------------------------------------------------------------------------
class TestRecipes:
    async def test_create_and_get_with_availability(self, client: AsyncClient, test_user, products):
        await login(client, OPERATORE)
        r = await client.post("/api/v1/recipes", json=recipe_body(products))
        assert r.status_code == 201, r.text
        recipe = r.json()
        assert recipe["ingredient_count"] == 3 and recipe["preparation_count"] == 0
        farina = next(i for i in recipe["ingredients"] if i["product_id"] == products["farina"])
        assert farina["product_name"] == "Farina 00"
        assert farina["available_quantity"] == 7.0 and farina["product_unit"] == "kg"
        assert [i["position"] for i in recipe["ingredients"]] == [0, 1, 2]
        got = (await client.get(f"/api/v1/recipes/{recipe['id']}")).json()
        assert got["name"] == "Pane al latte" and got["expected_yield"] == 5.0

    async def test_validation(self, client: AsyncClient, test_user, products):
        await login(client, OPERATORE)
        body = recipe_body(products)
        body["ingredients"].append({"product_id": 999999, "quantity": 1, "unit": "kg"})
        r = await client.post("/api/v1/recipes", json=body)
        assert r.status_code == 422 and r.json()["detail"]["product_ids"] == [999999]
        dup = recipe_body(products)
        dup["ingredients"].append(dict(dup["ingredients"][0]))
        assert (await client.post("/api/v1/recipes", json=dup)).status_code == 422
        for bad in ({"expected_yield": 0}, {"name": "   "}, {"expected_yield": 1.2345}):
            assert (await client.post("/api/v1/recipes", json=recipe_body(products, **bad))).status_code == 422, bad

    async def test_at_least_one_ingredient(self, client: AsyncClient, test_user, products):
        """Una ricetta senza ingredienti darebbe etichette senza ingredienti né allergeni: 422 chiaro."""
        await login(client, OPERATORE)
        missing = recipe_body(products, name="Senza ingredienti")
        del missing["ingredients"]
        for body in (recipe_body(products, name="Senza ingredienti", ingredients=[]), missing):
            r = await client.post("/api/v1/recipes", json=body)
            assert r.status_code == 422, r.text
            assert "almeno un ingrediente" in r.json()["detail"][0]["msg"]
        assert all(rec["name"] != "Senza ingredienti" for rec in (await client.get("/api/v1/recipes")).json())
        recipe = (await client.post("/api/v1/recipes", json=recipe_body(products))).json()
        r = await client.put(f"/api/v1/recipes/{recipe['id']}", json=recipe_body(products, ingredients=[]))
        assert r.status_code == 422 and "almeno un ingrediente" in r.json()["detail"][0]["msg"]
        got = (await client.get(f"/api/v1/recipes/{recipe['id']}")).json()
        assert len(got["ingredients"]) == 3, "la modifica rifiutata non tocca gli ingredienti"

    async def test_name_unique_among_active_recipes(self, client: AsyncClient, admin_user, products):
        await login(client, ADMIN)
        first = (await client.post("/api/v1/recipes", json=recipe_body(products))).json()
        r = await client.post("/api/v1/recipes", json=recipe_body(products, name="PANE AL LATTE"))
        assert r.status_code == 409 and r.json()["detail"]["code"] == "recipe_name_exists"
        assert (await client.post(f"/api/v1/recipes/{first['id']}/archive")).status_code == 200
        second = await client.post("/api/v1/recipes", json=recipe_body(products))
        assert second.status_code == 201, "con la prima archiviata il nome è libero"
        r = await client.post(f"/api/v1/recipes/{first['id']}/restore")
        assert r.status_code == 409, "ripristino rifiutato: nome già usato da una ricetta attiva"

    async def test_update_replaces_ingredients(self, client: AsyncClient, test_user, products):
        await login(client, OPERATORE)
        recipe = (await client.post("/api/v1/recipes", json=recipe_body(products))).json()
        body = recipe_body(products, name="Pane al latte v2", expected_yield=6)
        body["ingredients"] = [
            {"product_id": products["latte"], "quantity": 2, "unit": "l"},   # stesso prodotto, nuova riga
            {"product_id": products["farina"], "quantity": 3.5, "unit": "kg"},
        ]
        r = await client.put(f"/api/v1/recipes/{recipe['id']}", json=body)
        assert r.status_code == 200, r.text
        updated = r.json()
        assert updated["name"] == "Pane al latte v2" and updated["expected_yield"] == 6.0
        assert [(i["product_id"], i["quantity"], i["position"]) for i in updated["ingredients"]] == [
            (products["latte"], 2.0, 0), (products["farina"], 3.5, 1)]

    async def test_update_conflict_when_recipe_changed_meanwhile(self, client: AsyncClient, test_user, products):
        """D53: due persone aprono la stessa ricetta; chi salva per secondo non cancella le modifiche del primo."""
        await login(client, OPERATORE)
        recipe = (await client.post("/api/v1/recipes", json=recipe_body(products))).json()
        url, seen = f"/api/v1/recipes/{recipe['id']}", recipe["updated_at"]
        first = await client.put(url, json=recipe_body(products, expected_yield=6, expected_updated_at=seen))
        assert first.status_code == 200, first.text
        assert first.json()["updated_at"] != seen
        second = await client.put(url, json=recipe_body(products, name="Altro nome", expected_updated_at=seen))
        assert second.status_code == 409, second.text
        assert second.json()["detail"]["code"] == "recipe_changed"
        got = (await client.get(url)).json()
        assert got["name"] == "Pane al latte" and got["expected_yield"] == 6.0, "resta la prima modifica"
        assert len(got["ingredients"]) == 3
        # Riletta la ricetta, la modifica passa; senza il campo (client vecchi) nessun controllo.
        again = await client.put(url, json=recipe_body(products, name="Altro nome", expected_updated_at=got["updated_at"]))
        assert again.status_code == 200 and again.json()["name"] == "Altro nome"
        assert (await client.put(url, json=recipe_body(products))).status_code == 200
        assert (await client.put(url, json=recipe_body(products, expected_updated_at="ieri"))).status_code == 422

    async def test_list_archive_restore_and_rbac(self, client: AsyncClient, test_user, admin_user, lettura_user, products):
        await login(client, OPERATORE)
        recipe = (await client.post("/api/v1/recipes", json=recipe_body(products))).json()
        assert (await client.post(f"/api/v1/recipes/{recipe['id']}/archive")).status_code == 403
        await login(client, ADMIN)
        archived = (await client.post(f"/api/v1/recipes/{recipe['id']}/archive")).json()
        assert archived["archived_at"] is not None
        assert recipe["id"] not in [x["id"] for x in (await client.get("/api/v1/recipes")).json()]
        assert recipe["id"] in [x["id"] for x in (await client.get("/api/v1/recipes?include_archived=true")).json()]
        r = await client.put(f"/api/v1/recipes/{recipe['id']}", json=recipe_body(products))
        assert r.status_code == 409 and r.json()["detail"]["code"] == "recipe_archived"
        assert (await client.post(f"/api/v1/recipes/{recipe['id']}/restore")).json()["archived_at"] is None
        await login(client, LETTURA)
        assert (await client.get("/api/v1/recipes")).status_code == 200
        assert (await client.post("/api/v1/recipes", json=recipe_body(products, name="Altro"))).status_code == 403
        assert (await client.put(f"/api/v1/recipes/{recipe['id']}", json=recipe_body(products))).status_code == 403

    async def test_delete_only_without_preparations(self, client: AsyncClient, admin_user, products, db_session):
        await login(client, ADMIN)
        a = (await client.post("/api/v1/recipes", json=recipe_body(products, name="A"))).json()
        b = (await client.post("/api/v1/recipes", json=recipe_body(products, name="B"))).json()
        assert (await client.post(f"/api/v1/recipes/{b['id']}/preparations", json=PREP)).status_code == 201
        assert (await client.delete(f"/api/v1/recipes/{a['id']}")).status_code == 204
        assert (await client.get(f"/api/v1/recipes/{a['id']}")).status_code == 404
        r = await client.delete(f"/api/v1/recipes/{b['id']}")
        assert r.status_code == 409 and r.json()["detail"]["code"] == "recipe_has_preparations"


# --- Preparazioni -------------------------------------------------------------------------------
class TestPreparations:
    async def test_create_label_snapshot(self, client: AsyncClient, test_user, products, monkeypatch):
        monkeypatch.setattr(settings, "label_plant_code", "IT 1234 CE")
        stop_clock(monkeypatch, "2026-03-10T11:00")
        await login(client, OPERATORE)
        recipe = (await client.post("/api/v1/recipes", json=recipe_body(products))).json()
        body = dict(PREP, produced_at="2026-03-10", net_quantity_label="500 g", nutrition={"energyKcal": 250, "salt": 1.1})
        r = await client.post(f"/api/v1/recipes/{recipe['id']}/preparations", json=body)
        assert r.status_code == 201, r.text
        prep = r.json()
        assert prep["lot_code"] == "L20260310-01"
        assert prep["expires_at"] == "2026-03-13" and prep["produced_unit"] == "kg"
        assert prep["operator_name"] == "testuser" and prep["plant_code"] == "IT 1234 CE"
        label = prep["label"]
        assert label["lotCode"] == "L20260310-01" and label["expiresAt"] == "2026-03-13"
        assert label["foodNameSnapshot"] == "Pane al latte" and label["netQuantityLabel"] == "500 g"
        assert [i["itemName"] for i in label["ingredientSnapshot"]] == ["Farina 00", "Latte intero", "Sale fino"]
        assert label["ingredientSnapshot"][0]["labelName"] == "farina di grano tenero tipo 00"
        assert label["ingredientSnapshot"][2]["labelName"] == "Sale fino", "senza label_name si usa il nome"
        assert label["allergenSnapshot"] == ["cereals_containing_gluten", "milk"]
        assert label["mayContainSnapshot"] == ["nuts"], "le tracce già presenti come allergeni non si ripetono"
        assert label["nutritionSnapshot"] == {"energyKcal": 250, "salt": 1.1}
        assert label["operatorName"] == "testuser" and label["plantCode"] == "IT 1234 CE"
        second = (await client.post(f"/api/v1/recipes/{recipe['id']}/preparations", json=dict(PREP, produced_at="2026-03-10"))).json()
        assert second["lot_code"] == "L20260310-02"

    async def test_ingredients_ordered_by_weight_across_units(self, client: AsyncClient, test_user, products, db_session):
        """Peso decrescente con unità diverse (30 g dopo 2 kg); senza peso (pz) in fondo, in ordine di ricetta."""
        ok = {"allergens_verified_at": datetime.now(timezone.utc)}
        uova, vaniglia = Product(name="Uova", default_unit="pz", **ok), Product(name="Bacche di vaniglia", default_unit="pz", **ok)
        olio = Product(name="Olio", default_unit="l", **ok)
        db_session.add_all([uova, vaniglia, olio])
        await db_session.commit()
        await login(client, OPERATORE)
        rows = [(vaniglia.id, 1, "pz"), (products["sale"], 30, "g"), (uova.id, 6, "pz"), (olio.id, 250, "ml"),
                (products["farina"], 2, "kg"), (products["latte"], 1.5, "L ")]
        body = recipe_body(products, ingredients=[{"product_id": p, "quantity": q, "unit": u} for p, q, u in rows])
        recipe = (await client.post("/api/v1/recipes", json=body)).json()
        label = (await client.post(f"/api/v1/recipes/{recipe['id']}/preparations", json=PREP)).json()["label"]
        assert [i["itemName"] for i in label["ingredientSnapshot"]] == [
            "Farina 00", "Latte intero", "Olio", "Sale fino", "Bacche di vaniglia", "Uova"]

    async def test_snapshot_is_immutable(self, client: AsyncClient, admin_user, products):
        await login(client, ADMIN)
        recipe = (await client.post("/api/v1/recipes", json=recipe_body(products))).json()
        prep = (await client.post(f"/api/v1/recipes/{recipe['id']}/preparations", json=PREP)).json()
        await client.patch(f"/api/v1/products/{products['farina']}", json={"name": "Farina 0", "allergens": []})
        await client.put(f"/api/v1/recipes/{recipe['id']}", json=recipe_body(products, name="Rinominata"))
        again = (await client.get(f"/api/v1/preparations/{prep['id']}")).json()
        assert again["label"] == prep["label"], "ristampa identica dopo modifiche a ricetta e prodotti"

    async def test_rbac_archived_and_void(self, client: AsyncClient, test_user, admin_user, lettura_user, products):
        await login(client, OPERATORE)
        recipe = (await client.post("/api/v1/recipes", json=recipe_body(products))).json()
        prep = (await client.post(f"/api/v1/recipes/{recipe['id']}/preparations", json=PREP)).json()
        assert (await client.post(f"/api/v1/preparations/{prep['id']}/void", json={"reason": "errore"})).status_code == 403
        await login(client, LETTURA)
        assert (await client.post(f"/api/v1/recipes/{recipe['id']}/preparations", json=PREP)).status_code == 403
        assert (await client.get(f"/api/v1/preparations/{prep['id']}")).status_code == 200, "lettura ristampa"
        await login(client, ADMIN)
        assert (await client.post(f"/api/v1/preparations/{prep['id']}/void", json={"reason": "x"})).status_code == 422
        voided = await client.post(f"/api/v1/preparations/{prep['id']}/void", json={"reason": "etichetta errata"})
        assert voided.status_code == 200 and voided.json()["void_reason"] == "etichetta errata"
        assert voided.json()["label"] == prep["label"], "annullata ma consultabile"
        assert (await client.post(f"/api/v1/preparations/{prep['id']}/void", json={"reason": "di nuovo"})).status_code == 409
        assert prep["id"] not in [p["id"] for p in (await client.get("/api/v1/preparations?include_voided=false")).json()]
        await client.post(f"/api/v1/recipes/{recipe['id']}/archive")
        r = await client.post(f"/api/v1/recipes/{recipe['id']}/preparations", json=PREP)
        assert r.status_code == 409 and r.json()["detail"]["code"] == "recipe_archived"

    async def test_recipe_without_ingredients_is_refused(self, client: AsyncClient, test_user, products, db_session):
        """D60: ricetta senza ingredienti (versioni vecchie, import): 409, nessuna preparazione, nessun lotto consumato."""
        empty = Recipe(name="Ricetta vuota", expected_yield=5, yield_unit="kg")
        db_session.add(empty)
        await db_session.commit()
        await login(client, OPERATORE)
        r = await client.post(f"/api/v1/recipes/{empty.id}/preparations", json=PREP)
        assert r.status_code == 409, r.text
        assert r.json()["detail"]["code"] == "recipe_without_ingredients"
        assert "non ha ingredienti" in r.json()["detail"]["message"]
        assert (await client.get("/api/v1/preparations")).json() == []
        # Il rifiuto non ha consumato numeri: il primo lotto del giorno è ancora il -01.
        full = (await client.post("/api/v1/recipes", json=recipe_body(products))).json()
        made = await client.post(f"/api/v1/recipes/{full['id']}/preparations", json=PREP)
        assert made.json()["lot_code"].endswith("-01"), made.text
        # Aggiunti gli ingredienti, la stessa ricetta si prepara.
        fixed = await client.put(f"/api/v1/recipes/{empty.id}", json=recipe_body(products, name="Ricetta vuota"))
        assert fixed.status_code == 200, fixed.text
        assert (await client.post(f"/api/v1/recipes/{empty.id}/preparations", json=PREP)).status_code == 201

    async def test_list_order_filters_and_validation(self, client: AsyncClient, test_user, products):
        await login(client, OPERATORE)
        a = (await client.post("/api/v1/recipes", json=recipe_body(products, name="A"))).json()
        b = (await client.post("/api/v1/recipes", json=recipe_body(products, name="B"))).json()
        ids = [(await client.post(f"/api/v1/recipes/{r['id']}/preparations", json=PREP)).json()["id"] for r in (a, b, a)]
        listed = [p["id"] for p in (await client.get("/api/v1/preparations")).json()]
        assert listed == sorted(ids, reverse=True)
        only_a = [p["recipe_id"] for p in (await client.get(f"/api/v1/preparations?recipe_id={a['id']}")).json()]
        assert only_a == [a["id"], a["id"]]
        for bad in ({"shelf_life_preset": "1_day"}, {"produced_quantity": 0}, {"nutrition": {"calorie": 1}},
                    {"nutrition": {"fat": -1}}, {"storage_condition": "frozen"}):
            r = await client.post(f"/api/v1/recipes/{a['id']}/preparations", json=dict(PREP, **bad))
            assert r.status_code == 422, bad
        assert (await client.get("/api/v1/preparations/999999")).status_code == 404

    async def test_lot_code_prefix_and_existing_codes(self, client: AsyncClient, test_user, products, db_session, monkeypatch):
        stop_clock(monkeypatch, "2026-04-01T11:00")
        await login(client, OPERATORE)
        recipe = (await client.post("/api/v1/recipes", json=recipe_body(products))).json()
        # Un codice già presente (es. importato da un browser in PR-12c) viene saltato.
        db_session.add(RecipePreparation(
            recipe_id=recipe["id"], lot_code="L20260401-01", produced_at=date(2026, 4, 1), produced_quantity=1,
            produced_unit="kg", shelf_life_preset="3_days", date_type="use_by", storage_condition="dry_place",
            expires_at=date(2026, 4, 4), snapshot={"lotCode": "L20260401-01"},
        ))
        await db_session.commit()
        r = await client.post(f"/api/v1/recipes/{recipe['id']}/preparations", json=dict(PREP, produced_at="2026-04-01"))
        assert r.json()["lot_code"] == "L20260401-02"
        monkeypatch.setattr(settings, "lot_code_prefix", "PROD")
        r = await client.post(f"/api/v1/recipes/{recipe['id']}/preparations", json=dict(PREP, produced_at="2026-04-01"))
        assert r.json()["lot_code"] == "PROD20260401-03"


async def test_concurrent_updates_only_one_wins(client: AsyncClient, test_user, products):
    """D53: due salvataggi nello stesso istante, partiti dalla stessa lettura: uno solo passa."""
    import app.database as db_module
    from app.schemas.recipe import RecipeUpdateIn

    await login(client, OPERATORE)
    recipe = (await client.post("/api/v1/recipes", json=recipe_body(products))).json()

    async def save(name: str) -> str:
        data = RecipeUpdateIn(**recipe_body(products, name=name, expected_updated_at=recipe["updated_at"]))
        async with db_module.AsyncSessionLocal() as session:
            try:
                return (await update_recipe(recipe["id"], data, test_user, session)).name
            except HTTPException as exc:
                return exc.detail["code"]

    results = await asyncio.gather(save("Di Anna"), save("Di Luca"))
    assert results.count("recipe_changed") == 1, results
    async with db_module.AsyncSessionLocal() as session:
        assert (await get_recipe(recipe["id"], test_user, session)).name in results


async def test_concurrent_lot_codes_are_unique(setup_database):
    """Due transazioni contemporanee sullo stesso giorno ottengono numeri diversi."""
    import app.database as db_module

    async def take(delay: float) -> str:
        async with db_module.AsyncSessionLocal() as session:
            code = await next_lot_code(session, date(2026, 5, 2))
            await asyncio.sleep(delay)
            await session.commit()
            return code

    codes = await asyncio.gather(take(0.3), take(0.0), take(0.1))
    assert sorted(codes) == ["L20260502-01", "L20260502-02", "L20260502-03"]


async def test_lot_code_with_three_digits(client: AsyncClient, test_user, products, db_session):
    """Dopo 99 il numero ha tre cifre (il margine di 50 di lan-restore.sh ci arriva prima, D61)."""
    from app.models import LotCodeCounter

    today = datetime.now(timezone.utc).date()
    db_session.add_all([LotCodeCounter(day=today + timedelta(days=d), last_value=98) for d in (-1, 0, 1)])
    await db_session.commit()
    await login(client, OPERATORE)
    recipe = (await client.post("/api/v1/recipes", json=recipe_body(products))).json()
    codes = []
    for _ in range(3):
        r = await client.post(f"/api/v1/recipes/{recipe['id']}/preparations", json=PREP)
        assert r.status_code == 201, r.text
        assert r.json()["label"]["lotCode"] == r.json()["lot_code"]
        codes.append(r.json()["lot_code"])
    assert [c.split("-")[1] for c in codes] == ["99", "100", "101"]
    listed = (await client.get("/api/v1/preparations")).json()
    assert [p["lot_code"] for p in listed] == codes[::-1]


@pytest.mark.parametrize("produced,preset,expected", [
    (date(2026, 1, 30), "3_days", date(2026, 2, 2)),
    (date(2026, 12, 28), "7_days", date(2027, 1, 4)),
    (date(2026, 6, 15), "2_years", date(2028, 6, 15)),
    (date(2028, 2, 29), "2_years", date(2030, 2, 28)),
])
def test_expiry_date(produced, preset, expected):
    assert expiry_date(produced, preset) == expected


async def test_recipe_routes_require_authentication(client: AsyncClient):
    for method, path in [("get", "/api/v1/recipes"), ("get", "/api/v1/preparations"), ("post", "/api/v1/recipes")]:
        r = await getattr(client, method)(path, **({"json": {}} if method == "post" else {}))
        assert r.status_code == 401, path

