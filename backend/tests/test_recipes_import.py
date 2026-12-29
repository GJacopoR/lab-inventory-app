"""PR-12c: import una tantum di ricette e preparazioni dai browser (POST /recipes/import)."""
from datetime import datetime, timezone

from httpx import AsyncClient

from app.models import Product

from .lab_clock import stop_clock

ADMIN = {"username": "admin", "password": "adminpass123"}
OPERATORE = {"username": "testuser", "password": "testpass123"}
URL = "/api/v1/recipes/import"


async def login(client: AsyncClient, creds: dict) -> None:
    assert (await client.post("/api/v1/auth/login", json=creds)).status_code == 200


def label(lot: str, name: str = "Pane al latte") -> dict:
    return {
        "id": "loc-prep", "recipeId": "loc-r1", "recipeNameSnapshot": name, "foodNameSnapshot": name,
        "producedAt": "2026-03-10T09:00:00.000Z", "producedQuantity": 5, "producedUnit": "kg", "lotCode": lot,
        "shelfLifePreset": "3_days", "dateType": "use_by", "expiresAt": "2026-03-13T09:00:00.000Z",
        "storageCondition": "refrigerated", "operatorName": "Produttore", "plantCode": "IT 0000",
        "ingredientSnapshot": [{"itemId": "it-1", "itemName": "Farina 00", "labelName": "Farina 00", "quantity": 3,
                                "unit": "kg", "allergenTags": ["cereals_containing_gluten"]}],
        "allergenSnapshot": ["cereals_containing_gluten"], "createdAt": "2026-03-10T09:00:00.000Z",
        "updatedAt": "2026-03-10T09:00:00.000Z",
    }


def payload() -> dict:
    return {
        "recipes": [
            {"legacy_id": "loc-r1", "name": "Pane al latte", "expected_yield": 5, "yield_unit": "kg",
             "ingredients": [
                 {"product_name": "Farina 00", "quantity": 3, "unit": "kg"},
                 {"product_name": "Ingrediente sconosciuto", "quantity": 1, "unit": "kg"},
                 {"product_name": "Sale", "quantity": 0.05, "unit": "kg"},
             ]},
            {"legacy_id": "loc-r2", "name": "Crema", "expected_yield": 1, "yield_unit": "l", "ingredients": []},
        ],
        "preparations": [
            {"legacy_id": "loc-p1", "recipe_legacy_id": "loc-r1", "lot_code": "L20260310-01",
             "produced_at": "2026-03-10", "expires_at": "2026-03-13", "produced_quantity": 5, "produced_unit": "kg",
             "shelf_life_preset": "3_days", "date_type": "use_by", "storage_condition": "refrigerated",
             "operator_name": "Produttore", "plant_code": "IT 0000", "created_at": "2026-03-10T09:00:00Z",
             "snapshot": label("L20260310-01")},
            {"legacy_id": "loc-p2", "recipe_legacy_id": "loc-cancellata", "lot_code": "L20260311-01",
             "produced_at": "2026-03-11", "expires_at": "2026-03-14", "produced_quantity": 1, "produced_unit": "kg",
             "shelf_life_preset": "3_days", "date_type": "use_by", "storage_condition": "dry_place",
             "snapshot": label("L20260311-01", "Ricetta cancellata")},
        ],
    }


async def seed_products(db_session) -> None:
    db_session.add_all([
        Product(name="Farina 00", default_unit="kg", allergens_verified_at=datetime.now(timezone.utc)),
        Product(name="Sale", default_unit="kg"),
        Product(name="Sale", default_unit="g"),  # nome ambiguo
    ])
    await db_session.commit()


class TestRecipesImport:
    async def test_import_report_and_idempotency(self, client: AsyncClient, admin_user, db_session):
        await seed_products(db_session)
        await login(client, ADMIN)
        r = await client.post(URL, json=payload())
        assert r.status_code == 200, r.text
        report = r.json()
        assert report["recipes_created"] == 2 and report["recipes_existing"] == 0
        assert report["preparations_created"] == 1
        assert report["preparations_without_recipe"] == ["loc-p2"]
        reasons = {u["product_name"]: u["reason"] for u in report["ingredients_unmatched"]}
        assert reasons == {"Ingrediente sconosciuto": "nessun prodotto con questo nome", "Sale": "più prodotti con questo nome"}

        recipes = (await client.get("/api/v1/recipes")).json()
        pane = next(x for x in recipes if x["name"] == "Pane al latte")
        detail = (await client.get(f"/api/v1/recipes/{pane['id']}")).json()
        assert [i["product_name"] for i in detail["ingredients"]] == ["Farina 00"]

        preps = (await client.get(f"/api/v1/preparations?recipe_id={pane['id']}")).json()
        assert len(preps) == 1
        prep = preps[0]
        assert prep["lot_code"] == "L20260310-01" and prep["operator_name"] == "Produttore"
        assert prep["label"] == label("L20260310-01"), "etichetta conservata com'era stampata"
        assert prep["produced_at"] == "2026-03-10" and prep["expires_at"] == "2026-03-13"

        again = (await client.post(URL, json=payload())).json()
        assert again["recipes_created"] == 0 and again["recipes_existing"] == 2
        assert again["preparations_created"] == 0 and again["preparations_existing"] == 1
        assert len((await client.get("/api/v1/recipes")).json()) == 2

    async def test_name_and_lot_code_conflicts(self, client: AsyncClient, admin_user, db_session, monkeypatch):
        stop_clock(monkeypatch, "2026-03-10T11:00")
        await seed_products(db_session)
        await login(client, ADMIN)
        farina = next(p for p in (await client.get("/api/v1/products")).json() if p["name"] == "Farina 00")
        existing = await client.post("/api/v1/recipes", json={
            "name": "pane al latte", "expected_yield": 1, "yield_unit": "kg",
            "ingredients": [{"product_id": farina["id"], "quantity": 1, "unit": "kg"}]})
        assert existing.status_code == 201
        rid = existing.json()["id"]
        made = await client.post(f"/api/v1/recipes/{rid}/preparations", json={
            "produced_at": "2026-03-10", "produced_quantity": 1, "shelf_life_preset": "3_days",
            "date_type": "use_by", "storage_condition": "refrigerated"})
        assert made.json()["lot_code"] == "L20260310-01"

        report = (await client.post(URL, json=payload())).json()
        assert report["recipes_renamed"] == [{"legacy_id": "loc-r1", "from": "Pane al latte", "to": "Pane al latte (importata)"}]
        assert report["lot_codes_renamed"] == [{"from": "L20260310-01", "to": "L20260310-01-dev1"}]
        imported = next(p for p in (await client.get("/api/v1/preparations")).json() if p["lot_code"].endswith("-dev1"))
        assert imported["label"]["lotCode"] == "L20260310-01-dev1", "lo snapshot stampa il codice nuovo"

        # Un nuovo lotto del server dopo l'import non collide.
        next_prep = await client.post(f"/api/v1/recipes/{rid}/preparations", json={
            "produced_at": "2026-03-10", "produced_quantity": 1, "shelf_life_preset": "3_days",
            "date_type": "use_by", "storage_condition": "refrigerated"})
        assert next_prep.json()["lot_code"] == "L20260310-02"

    async def test_rbac_and_validation(self, client: AsyncClient, test_user, admin_user, db_session):
        await login(client, OPERATORE)
        assert (await client.post(URL, json=payload())).status_code == 403
        await login(client, ADMIN)
        bad = payload()
        bad["preparations"][0]["snapshot"] = {"lotCode": "x"}
        assert (await client.post(URL, json=bad)).status_code == 422
        bad = payload()
        bad["preparations"][0]["shelf_life_preset"] = "1_day"
        assert (await client.post(URL, json=bad)).status_code == 422
        assert (await client.post(URL, json={})).json()["recipes_created"] == 0

    async def test_recipes_without_ingredients_are_reported_and_cannot_be_prepared(self, client: AsyncClient, admin_user, db_session):
        """D60: nessuna riga abbinata (o nessuna riga locale): la ricetta si importa, il rapporto la indica
        e il server rifiuta di prepararla."""
        await seed_products(db_session)
        await login(client, ADMIN)
        body = payload()
        body["recipes"].append({"legacy_id": "loc-r3", "name": "Ragù", "expected_yield": 2, "yield_unit": "kg",
                                "ingredients": [{"product_name": "Prodotto sparito", "quantity": 1, "unit": "kg"}]})
        report = (await client.post(URL, json=body)).json()
        assert report["recipes_created"] == 3
        assert report["recipes_without_ingredients"] == ["Crema", "Ragù"], "non «Pane al latte», che ha la farina"
        ragu = next(x for x in (await client.get("/api/v1/recipes")).json() if x["name"] == "Ragù")
        r = await client.post(f"/api/v1/recipes/{ragu['id']}/preparations", json={
            "produced_quantity": 1, "shelf_life_preset": "3_days", "date_type": "use_by", "storage_condition": "refrigerated"})
        assert r.status_code == 409 and r.json()["detail"]["code"] == "recipe_without_ingredients"
        # Seconda esecuzione: ricette già importate, nulla da segnalare di nuovo.
        assert (await client.post(URL, json=body)).json()["recipes_without_ingredients"] == []

    async def test_invalid_request_writes_nothing(self, client: AsyncClient, admin_user, db_session):
        """Una richiesta con un elemento non valido è rifiutata per intero: nessuna ricetta creata."""
        await seed_products(db_session)
        await login(client, ADMIN)
        bad = payload()
        bad["preparations"][0]["produced_quantity"] = 10 ** 12
        assert (await client.post(URL, json=bad)).status_code == 422
        assert (await client.get("/api/v1/recipes")).json() == []
