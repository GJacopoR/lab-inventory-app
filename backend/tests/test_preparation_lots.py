"""D69: lotti degli ingredienti indicati nelle preparazioni, senza scarico di magazzino. Migrazione 017."""
import asyncio
import json
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import event, select, text
from sqlalchemy.exc import IntegrityError

from app.models import (
    Lot, Movement, PreparationLot, Product, Recipe, RecipeIngredient, RecipePreparation, Supplier, User,
)

from .integrity_helpers import _login, _move, _uid
from .lab_clock import stop_clock
from .test_allergens_verification import LETTURA, OPERATORE, lettura_user, login  # noqa: F401
from .test_migration_012 import _alembic, _ok, _restore_head, _scalar, _sql
from .test_recipes_import import URL as IMPORT_URL, payload, seed_products
from .test_stock_integrity import live_client  # noqa: F401
from .test_void_movements import _code, _void

REV_016, REV_017 = "016_void_movements", "017_preparation_lots"
PREP = {"produced_quantity": 1, "shelf_life_preset": "2_years", "date_type": "use_by", "storage_condition": "dry_place"}


def day(value: str) -> datetime:
    """Scadenza come la salva l'app: mezzanotte UTC del giorno."""
    return datetime.fromisoformat(value).replace(tzinfo=timezone.utc)


async def _added(db, row) -> SimpleNamespace:
    """Salva la riga e ne restituisce l'id: un oggetto dell'ORM scadrebbe al primo rollback del test."""
    db.add(row)
    await db.commit()
    return SimpleNamespace(id=row.id)


async def new_product(db, name: str) -> SimpleNamespace:
    return await _added(db, Product(name=name, default_unit="kg", allergens_verified_at=datetime.now(timezone.utc)))


async def new_lot(db, product, number: str, stock: float = 5, voided: bool = False, **fields) -> SimpleNamespace:
    """Lotto con un carico (`stock` 0 = nessun movimento), annullato se `voided`."""
    lot = Lot(product_id=product.id, lot_number=number, quantity=stock, **fields)
    db.add(lot)
    await db.flush()
    if stock:
        void = {"voided_at": datetime.now(timezone.utc), "void_reason": "sbagliato"} if voided else {}
        db.add(Movement(product_id=product.id, lot_id=lot.id, type="IN", quantity=stock, **void))
    return await _added(db, lot)


async def new_recipe(db, *products, name: str = "") -> SimpleNamespace:
    return await _added(db, Recipe(name=name or f"Pane {_uid()}", expected_yield=1, yield_unit="kg", ingredients=[
        RecipeIngredient(product_id=p.id, quantity=1, unit="kg", position=n) for n, p in enumerate(products)
    ]))


def used(*pairs) -> list:
    """[(prodotto, lotto, lotto…), …] nella forma di ingredient_lots."""
    return [{"product_id": product.id, "lot_ids": [lot.id for lot in lots]} for product, *lots in pairs]


async def prepare(client, recipe_id: int, ingredient_lots=None, **extra):
    body = {**PREP, **extra}
    if ingredient_lots is not None:
        body["ingredient_lots"] = ingredient_lots
    return await client.post(f"/api/v1/recipes/{recipe_id}/preparations", json=body)


async def prepared(client, recipe_id: int, ingredient_lots=None, **extra) -> dict:
    r = await prepare(client, recipe_id, ingredient_lots, **extra)
    assert r.status_code == 201, r.text
    return r.json()


async def correct(client, prep_id: int, ingredient_lots: list, seen: list):
    return await client.put(f"/api/v1/preparations/{prep_id}/lots",
                            json={"ingredient_lots": ingredient_lots, "seen_lot_ids": seen})


def numbers(prep: dict) -> list:
    return [x["lot_number"] for x in prep["ingredient_lots"]]


async def rows(db) -> list:
    return (await db.execute(
        text("SELECT id, preparation_id, product_id, lot_id, lot_number, added_by, added_at, removed_by, removed_at "
             "FROM preparation_lots ORDER BY id")
    )).all()


@pytest.fixture
async def pane(db_session) -> dict:
    """Ricetta con farina e sale; due lotti di farina, uno di sale e uno di un prodotto estraneo."""
    farina, sale, zucchero = [await new_product(db_session, n) for n in ("Farina", "Sale", "Zucchero")]
    supplier = Supplier(name="Molino Rossi")
    db_session.add(supplier)
    await db_session.commit()
    return {
        "farina": farina, "sale": sale, "zucchero": zucchero,
        "f1": await new_lot(db_session, farina, "F1", supplier_id=supplier.id, no_expiry=True),
        "f2": await new_lot(db_session, farina, "F2"),
        "s1": await new_lot(db_session, sale, "S1"),
        "z1": await new_lot(db_session, zucchero, "Z1"),
        "recipe": await new_recipe(db_session, farina, sale, name="Pane"),
    }


class TestUsableLots:
    async def test_lots_with_stock_in_the_order_to_propose(self, client, test_user, db_session, monkeypatch):
        """23:30 UTC del 29/12: nel laboratorio è già il 30, quindi è scaduto ciò che scade il 29."""
        await login(client, OPERATORE)
        stop_clock(monkeypatch, "2026-12-29T23:30")
        farina, sale, altro = [await new_product(db_session, n) for n in ("Farina", "Sale", "Altro")]
        supplier = Supplier(name="Molino Rossi")
        db_session.add(supplier)
        await db_session.commit()
        for number, fields in [
            ("scaduto da mesi", {"expiry_date": day("2026-02-10")}),
            ("scaduto ieri", {"expiry_date": day("2026-12-29")}),
            ("non indicata", {}),
            ("senza scadenza", {"no_expiry": True}),
            ("lontano", {"expiry_date": day("2027-06-30"), "supplier_id": supplier.id}),
            ("oggi", {"expiry_date": day("2026-12-30")}),
            ("oggi bis", {"expiry_date": day("2026-12-30")}),
            ("mai caricato", {"stock": 0}),
            ("carico annullato", {"voided": True}),
        ]:
            await new_lot(db_session, farina, number, **fields)
        finished = await new_lot(db_session, farina, "finito")
        partly = await new_lot(db_session, farina, "usato in parte", expiry_date=day("2027-01-31"))
        db_session.add_all([Movement(product_id=farina.id, lot_id=lot.id, type="OUT", quantity=q)
                            for lot, q in ((finished, 5), (partly, 1.125))])
        # Un movimento di un altro prodotto sul lotto non ne cambia la giacenza, nemmeno di un altro ingrediente.
        db_session.add_all([Movement(product_id=p.id, lot_id=finished.id, type="IN", quantity=9) for p in (altro, sale)])
        await new_lot(db_session, altro, "di un altro prodotto")
        recipe = await new_recipe(db_session, sale, farina)

        r = await client.get(f"/api/v1/recipes/{recipe.id}/usable-lots")
        assert r.status_code == 200, r.text
        no_salt, flour = r.json()
        assert no_salt == {"product_id": sale.id, "lots": []}, "ingrediente senza lotti: c'è, vuoto"
        assert flour["product_id"] == farina.id
        assert [(x["lot_number"], x["expired"]) for x in flour["lots"]] == [
            ("oggi", False), ("oggi bis", False), ("usato in parte", False), ("lontano", False),
            ("non indicata", False), ("senza scadenza", False),
            ("scaduto ieri", True), ("scaduto da mesi", True),
        ]
        by_number = {x["lot_number"]: x for x in flour["lots"]}
        assert (by_number["usato in parte"]["stock"], by_number["usato in parte"]["unit"]) == (3.875, "kg")
        assert by_number["lontano"]["supplier_name"] == "Molino Rossi"
        assert by_number["lontano"]["expiry_date"].startswith("2027-06-30")
        assert [by_number[n]["no_expiry"] for n in ("senza scadenza", "non indicata")] == [True, False]

    async def test_roles_and_missing_recipe(self, client, test_user, lettura_user, db_session):  # noqa: F811
        recipe = await new_recipe(db_session, await new_product(db_session, "Farina"))
        await login(client, LETTURA)
        assert (await client.get(f"/api/v1/recipes/{recipe.id}/usable-lots")).status_code == 403
        await login(client, OPERATORE)
        assert (await client.get(f"/api/v1/recipes/{recipe.id}/usable-lots")).status_code == 200
        assert (await client.get("/api/v1/recipes/999999/usable-lots")).status_code == 404

    async def test_all_the_lots_of_a_product_without_those_never_arrived(self, client, admin_user, db_session):
        """"Altri lotti": un lotto finito o senza movimenti resta, uno con il carico annullato no."""
        await _login(client)
        farina = await new_product(db_session, "Farina")
        await new_lot(db_session, farina, "A-senza movimenti", stock=0)
        await new_lot(db_session, farina, "A-annullato", voided=True)
        redone = await new_lot(db_session, farina, "A-rifatto", voided=True)
        finished = await new_lot(db_session, farina, "A-finito")
        await _move(client, farina.id, "OUT", 5, finished.id)
        await _move(client, farina.id, "IN", 5, redone.id)
        await new_lot(db_session, await new_product(db_session, "Altro"), "A-altro")

        async def lots(**params):
            r = await client.get("/api/v1/lots", params={"product_id": farina.id, **params})
            assert r.status_code == 200, r.text
            return [x["lot_number"] for x in r.json()]

        assert await lots() == ["A-senza movimenti", "A-annullato", "A-rifatto", "A-finito"], "senza parametro nulla cambia"
        assert await lots(usable=True, order="newest") == ["A-finito", "A-rifatto", "A-senza movimenti"]
        assert await lots(usable=True, search="a-r") == ["A-rifatto"]
        await new_lot(db_session, farina, "2026-A-finito")
        assert await lots(order="newest", search="a-FINITO") == ["A-finito", "2026-A-finito"], "il numero intero per primo"
        assert await lots(order="newest", search="finito") == ["2026-A-finito", "A-finito"]
        assert await lots(order="newest", search="a FI.nito") == ["A-finito", "2026-A-finito"], "spazi e trattini non contano"
        assert await lots(search="a finito") == [], "senza order=newest nulla cambia"


class TestPrepare:
    async def test_lots_are_recorded_and_nothing_is_consumed(self, client, test_user, db_session, pane):
        await login(client, OPERATORE)
        ledger = (await client.get("/api/v1/movements/stock")).json()
        without = await prepared(client, pane["recipe"].id)
        assert (without["ingredient_lots"], without["lots_editable"], without["imported"]) == ([], True, False)

        choice = used((pane["farina"], pane["f2"], pane["f1"], pane["f2"]), (pane["farina"], pane["f1"]), (pane["sale"],))
        prep = await prepared(client, pane["recipe"].id, choice)
        lots = {x["lot_number"]: x for x in prep["ingredient_lots"]}
        assert sorted(numbers(prep)) == ["F1", "F2"], "senza doppioni; il sale resta senza lotto"
        added_at = lots["F1"]["added_at"]
        assert abs(datetime.fromisoformat(added_at.replace("Z", "+00:00")) - datetime.now(timezone.utc)) < timedelta(minutes=1)
        assert lots["F1"] == {
            "product_id": pane["farina"].id, "product_name": "Farina", "lot_id": pane["f1"].id, "lot_number": "F1",
            "recorded_lot_number": "F1", "supplier_names": ["Molino Rossi"], "expiry_date": None, "no_expiry": True,
            "expired_when_used": False, "load_voided": False, "added_by_name": "testuser", "added_at": added_at,
        }
        for seen in ((await client.get(f"/api/v1/preparations/{prep['id']}")).json(),
                     (await client.get("/api/v1/preparations")).json()[0]):
            assert seen == prep

        assert (await client.get("/api/v1/movements/stock")).json() == ledger, "nessun movimento, nessuna giacenza cambiata"
        # L'etichetta è la stessa con o senza lotti: cambiano solo id, codice lotto e ora.
        own = ("id", "lotCode", "createdAt", "updatedAt")
        assert [{k: v for k, v in p["label"].items() if k not in own} for p in (prep, without)] == [
            {k: v for k, v in without["label"].items() if k not in own}] * 2
        assert "F1" not in json.dumps(prep["label"])

    @pytest.mark.parametrize("case,status,code", [
        ("prodotto fuori ricetta", 422, "lot_not_of_ingredient"),
        ("lotto di un altro ingrediente", 422, "lot_not_of_ingredient"),
        ("lo stesso lotto per due ingredienti", 422, "lot_not_of_ingredient"),
        ("lotto inesistente", 422, "lot_not_found"),
        ("carico annullato", 409, "lot_load_voided"),
    ])
    async def test_refusals_write_nothing_and_do_not_take_a_number(
        self, client, admin_user, db_session, pane, case, status, code
    ):
        await _login(client)
        farina, sale, f1, s1 = pane["farina"], pane["sale"], pane["f1"], pane["s1"]
        if case == "carico annullato":
            wrong = used((farina, f1, await new_lot(db_session, farina, "F-mai arrivato", voided=True)))
        else:
            wrong = {
                "prodotto fuori ricetta": used((farina, f1), (pane["zucchero"], pane["z1"])),
                "lotto di un altro ingrediente": used((farina, f1, s1)),
                "lo stesso lotto per due ingredienti": used((farina, f1), (sale, f1)),
                "lotto inesistente": [{"product_id": farina.id, "lot_ids": [f1.id, 999_999]}],
            }[case]
        r = await prepare(client, pane["recipe"].id, wrong)
        await db_session.rollback()
        assert r.status_code == status, r.text
        detail = r.json()["detail"]
        assert detail["code"] == code and detail["message"] and detail["lot_ids"]
        if case == "carico annullato":
            assert "F-mai arrivato" in detail["message"] and "F1" not in detail["message"]
        assert (await client.get("/api/v1/preparations")).json() == [] and await rows(db_session) == []
        prep = await prepared(client, pane["recipe"].id, used((farina, f1)))
        assert prep["lot_code"].endswith("-01"), "il rifiuto non ha consumato un numero di etichetta"

    async def test_expired_lots_are_accepted_and_marked(self, client, admin_user, db_session, pane, monkeypatch):
        """Scaduto rispetto al giorno di produzione, nel fuso del laboratorio, non al giorno di oggi."""
        await _login(client)
        stop_clock(monkeypatch, "2026-12-29T23:30")  # 30 dicembre nel laboratorio
        lot = await new_lot(db_session, pane["farina"], "F29", expiry_date=day("2026-12-29"))
        for produced, expired in ((None, True), ("2026-12-29", False)):
            prep = await prepared(client, pane["recipe"].id, used((pane["farina"], lot)), produced_at=produced)
            assert [x["expired_when_used"] for x in prep["ingredient_lots"]] == [expired], prep["produced_at"]

    async def test_later_changes_to_the_lot_are_visible(self, client, admin_user, db_session, pane):
        """Numero corretto e carico annullato dopo: resta il numero registrato, l'annullamento si vede."""
        await _login(client)
        lot = pane["f2"]
        prep = await prepared(client, pane["recipe"].id, used((pane["farina"], lot)))
        assert (await client.patch(f"/api/v1/lots/{lot.id}", json={"lot_number": "F2-bis"})).status_code == 200
        movement = await db_session.scalar(select(Movement.id).where(Movement.lot_id == lot.id))
        assert (await _void(client, movement)).status_code == 200, "un lotto usato non blocca l'annullamento del carico"
        [seen] = (await client.get(f"/api/v1/preparations/{prep['id']}")).json()["ingredient_lots"]
        assert (seen["lot_number"], seen["recorded_lot_number"], seen["load_voided"]) == ("F2-bis", "F2", True)

    async def test_author_removed_later_and_voided_preparation_keep_the_lots(self, client, admin_user, test_user, db_session, pane):
        await login(client, OPERATORE)
        prep = await prepared(client, pane["recipe"].id, used((pane["farina"], pane["f1"])))
        await _login(client)
        voided = (await client.post(f"/api/v1/preparations/{prep['id']}/void", json={"reason": "bruciato"})).json()
        assert numbers(voided) == ["F1"] and voided["lots_editable"] is False and voided["imported"] is False
        await db_session.execute(text("DELETE FROM users WHERE username = 'testuser'"))
        await db_session.commit()
        [lot] = (await client.get(f"/api/v1/preparations/{prep['id']}")).json()["ingredient_lots"]
        assert (lot["lot_number"], lot["added_by_name"]) == ("F1", None)

    async def test_the_list_reads_the_lots_with_one_query(self, client, admin_user, db_session, pane):
        import app.database as db_module

        await _login(client)
        statements = []

        def count(conn, cursor, statement, *args):
            statements.append(statement)

        async def queries() -> int:
            statements.clear()
            listed = (await client.get("/api/v1/preparations")).json()
            assert all(numbers(p) == ["F1", "S1"] and p["removed_lots"] for p in listed)
            return len(statements)

        lots = used((pane["farina"], pane["f1"]), (pane["sale"], pane["s1"]))
        engine = db_module.engine.sync_engine
        event.listen(engine, "before_cursor_execute", count)
        try:
            async def corrected():
                prep = await prepared(client, pane["recipe"].id, used((pane["farina"], pane["f1"], pane["f2"]), (pane["sale"], pane["s1"])))
                await correct(client, prep["id"], lots, [pane[k].id for k in ("f1", "f2", "s1")])

            await corrected()
            with_one = await queries()
            for _ in range(3):
                await corrected()
            assert await queries() == with_one
        finally:
            event.remove(engine, "before_cursor_execute", count)


class TestCorrection:
    async def test_only_the_differences_are_written(self, client, admin_user, test_user, db_session, pane):
        await login(client, OPERATORE)
        prep = await prepared(client, pane["recipe"].id, used((pane["farina"], pane["f1"], pane["f2"])))
        before = await rows(db_session)
        await _login(client)
        r = await correct(client, prep["id"], used((pane["farina"], pane["f2"]), (pane["sale"], pane["s1"])),
                          [pane["f2"].id, pane["f1"].id])
        assert r.status_code == 200, r.text
        assert [(x["lot_number"], x["added_by_name"]) for x in r.json()["ingredient_lots"]] == [
            ("F2", "testuser"), ("S1", "admin")]
        assert r.json()["label"] == prep["label"], "l'etichetta non cambia"

        await client.patch(f"/api/v1/lots/{pane['f1'].id}", json={"lot_number": "F1-bis"})
        [removed] = (await client.get("/api/v1/preparations")).json()[0]["removed_lots"]
        assert removed.pop("removed_at")
        assert removed == {"product_id": pane["farina"].id, "lot_id": pane["f1"].id, "lot_number": "F1-bis",
                           "recorded_lot_number": "F1", "removed_by_name": "admin"}
        await client.patch(f"/api/v1/lots/{pane['f1'].id}", json={"lot_number": "F1"})

        first, second, added = await rows(db_session)
        assert second == before[1], "la riga rimasta uguale non si tocca"
        assert first[:7] == before[0][:7] and first.removed_by == admin_user.id and first.removed_at
        assert (added.lot_number, added.added_by, added.removed_at) == ("S1", admin_user.id, None)

        # Tolto e rimesso: riga nuova, quella tolta resta.
        r = await correct(client, prep["id"], used((pane["farina"], pane["f1"])), [pane["f2"].id, pane["s1"].id])
        assert r.status_code == 200 and numbers(r.json()) == ["F1"]
        assert [(x.lot_number, x.removed_at is None) for x in await rows(db_session)] == [
            ("F1", False), ("F2", False), ("S1", False), ("F1", True)]
        # Lo stesso insieme non scrive nulla; un insieme vuoto toglie tutto.
        assert [(x["lot_number"], x["removed_by_name"]) for x in r.json()["removed_lots"]] == [("F2", "admin"), ("S1", "admin")], (
            "chi non è più indicato; F1 è tornato")
        saved = await rows(db_session)
        assert (await correct(client, prep["id"], used((pane["farina"], pane["f1"])), [pane["f1"].id])).status_code == 200
        assert await rows(db_session) == saved
        r = await correct(client, prep["id"], [], [pane["f1"].id])
        assert r.status_code == 200 and r.json()["ingredient_lots"] == []

    async def test_ingredients_are_those_of_the_label(self, client, admin_user, db_session, pane):
        """La ricetta è cambiata dopo: contano gli ingredienti con cui è stata fatta la preparazione."""
        await _login(client)
        prep = await prepared(client, pane["recipe"].id)
        r = await client.put(f"/api/v1/recipes/{pane['recipe'].id}", json={
            "name": "Pane", "expected_yield": 1, "yield_unit": "kg",
            "ingredients": [{"product_id": pane["zucchero"].id, "quantity": 1, "unit": "kg"}],
        })
        assert r.status_code == 200, r.text
        r = await correct(client, prep["id"], used((pane["zucchero"], pane["z1"])), [])
        assert r.status_code == 422 and r.json()["detail"]["code"] == "lot_not_of_ingredient"
        await db_session.rollback()
        r = await correct(client, prep["id"], used((pane["sale"], pane["s1"])), [])
        assert r.status_code == 200 and numbers(r.json()) == ["S1"]

    async def test_a_recorded_lot_stays_after_its_load_is_voided(self, client, admin_user, db_session, pane):
        await _login(client)
        never = await new_lot(db_session, pane["farina"], "F-mai arrivato", voided=True)
        prep = await prepared(client, pane["recipe"].id, used((pane["farina"], pane["f1"])))
        movement = await db_session.scalar(select(Movement.id).where(Movement.lot_id == pane["f1"].id))
        assert (await _void(client, movement)).status_code == 200
        r = await correct(client, prep["id"], used((pane["farina"], pane["f1"], never)), [pane["f1"].id])
        assert _code(r) == "lot_load_voided" and "F-mai arrivato" in r.json()["detail"]["message"]
        assert "F1" not in r.json()["detail"]["message"]
        await db_session.rollback()
        r = await correct(client, prep["id"], used((pane["farina"], pane["f1"], pane["f2"])), [pane["f1"].id])
        assert r.status_code == 200 and numbers(r.json()) == ["F1", "F2"]

    async def test_corrected_by_someone_else_meanwhile(self, client, admin_user, db_session, pane):
        await _login(client)
        prep = await prepared(client, pane["recipe"].id, used((pane["farina"], pane["f1"])))
        for seen in ([], [pane["f2"].id], [pane["f1"].id, pane["f2"].id]):
            assert _code(await correct(client, prep["id"], used((pane["farina"], pane["f2"])), seen)) == "lots_changed"
            await db_session.rollback()
        assert numbers((await client.get(f"/api/v1/preparations/{prep['id']}")).json()) == ["F1"]

    async def test_voided_imported_missing_and_roles(self, client, admin_user, lettura_user, db_session, pane):  # noqa: F811
        await _login(client)
        prep = await prepared(client, pane["recipe"].id)
        await login(client, LETTURA)
        assert (await correct(client, prep["id"], [], [])).status_code == 403
        await _login(client)
        assert (await correct(client, 999_999, [], [])).status_code == 404
        await client.post(f"/api/v1/preparations/{prep['id']}/void", json={"reason": "bruciato"})
        assert _code(await correct(client, prep["id"], [], [])) == "preparation_voided"
        await db_session.rollback()

        await seed_products(db_session)
        assert (await client.post(IMPORT_URL, json=payload())).status_code == 200
        imported = (await client.get("/api/v1/preparations")).json()[0]
        assert (imported["imported"], imported["lots_editable"], imported["ingredient_lots"]) == (True, False, [])
        assert _code(await correct(client, imported["id"], [], [])) == "preparation_imported"


class TestLotsInUse:
    async def test_lot_of_a_preparation_is_not_deleted_even_after_a_correction(self, client, admin_user, db_session, pane):
        await _login(client)
        lot = await new_lot(db_session, pane["farina"], "F-senza movimenti", stock=0)
        prep = await prepared(client, pane["recipe"].id, used((pane["farina"], lot)))
        for active in (True, False):
            r = await client.delete(f"/api/v1/lots/{lot.id}")
            assert _code(r) == "lot_in_use" and "preparazione" in r.json()["detail"]["message"], active
            await db_session.rollback()
            if active:
                assert (await correct(client, prep["id"], [], [lot.id])).status_code == 200
        free = await new_lot(db_session, pane["farina"], "F-libero", stock=0)
        assert (await client.delete(f"/api/v1/lots/{free.id}")).status_code == 204

    async def test_product_of_a_used_lot_does_not_change(self, client, admin_user, db_session, pane):
        await _login(client)
        prepared_only = await new_lot(db_session, pane["farina"], "F-preparato", stock=0)
        await prepared(client, pane["recipe"].id, used((pane["farina"], prepared_only)))
        moved_only = await new_lot(db_session, pane["farina"], "F-annullato", voided=True)
        for lot in (prepared_only, moved_only):
            r = await client.patch(f"/api/v1/lots/{lot.id}", json={"product_id": pane["sale"].id, "lot_number": "X"})
            assert _code(r) == "lot_in_use" and "prodotto del lotto" in r.json()["detail"]["message"]
            await db_session.rollback()
            number = (await client.get(f"/api/v1/lots/{lot.id}")).json()["lot_number"]
            assert number.startswith("F-"), "nessun campo salvato a metà"
            r = await client.patch(f"/api/v1/lots/{lot.id}", json={"product_id": pane["farina"].id, "no_expiry": True})
            assert r.status_code == 200, "lo stesso prodotto e gli altri campi restano modificabili"
        free = await new_lot(db_session, pane["farina"], "F-libero", stock=0)
        r = await client.patch(f"/api/v1/lots/{free.id}", json={"product_id": pane["sale"].id})
        assert r.status_code == 200 and r.json()["product_id"] == pane["sale"].id

    async def test_database_rules(self, client, admin_user, db_session, pane):
        await _login(client)
        prep = await prepared(client, pane["recipe"].id, used((pane["farina"], pane["f1"])))
        for statement in (
            "INSERT INTO preparation_lots (preparation_id, product_id, lot_id, lot_number, added_at) "
            "SELECT preparation_id, product_id, lot_id, lot_number, now() FROM preparation_lots",
            f"UPDATE preparation_lots SET removed_by = {admin_user.id}",
            f"DELETE FROM recipe_preparations WHERE id = {prep['id']}",
            f"DELETE FROM lots WHERE id = {pane['f1'].id}",
        ):
            with pytest.raises(IntegrityError):
                await db_session.execute(text(statement))
            await db_session.rollback()


async def _committed() -> dict:
    """Ricetta con un ingrediente, un lotto con carico e uno senza movimenti, visibili a tutti."""
    from app.database import AsyncSessionLocal

    async with AsyncSessionLocal() as s:
        product = await new_product(s, f"Farina {_uid()}")
        return {"product": product, "lot": await new_lot(s, product, "L1"), "free": await new_lot(s, product, "L2", stock=0),
                "recipe": await new_recipe(s, product)}


class TestConcurrency:
    """Una sessione per richiesta (live_client), come in produzione."""

    async def test_deletion_waits_for_a_preparation_in_progress(self, live_client):  # noqa: F811
        from app.database import AsyncSessionLocal
        from app.preparation_lots import add_lots, lock_lots

        data = await _committed()
        lot, product = data["free"], data["product"]
        prep = await prepared(live_client, data["recipe"].id)
        async with AsyncSessionLocal() as s1:
            user = await s1.scalar(select(User))
            add_lots(s1, prep["id"], await lock_lots(s1, {(lot.id, product.id)}), user, datetime.now(timezone.utc))
            deletion = asyncio.create_task(live_client.delete(f"/api/v1/lots/{lot.id}"))
            move = asyncio.create_task(live_client.patch(
                f"/api/v1/lots/{lot.id}", json={"product_id": await _other_product()}))
            await asyncio.sleep(1.0)
            assert not deletion.done() and not move.done(), "non hanno atteso la preparazione in corso"
            await s1.commit()
        for task in (deletion, move):
            assert _code(await asyncio.wait_for(task, timeout=15)) == "lot_in_use"

    async def test_preparation_waits_for_a_deletion_in_progress(self, live_client):  # noqa: F811
        from app.database import AsyncSessionLocal

        data = await _committed()
        async with AsyncSessionLocal() as s1:
            await s1.execute(text("DELETE FROM lots WHERE id = :id"), {"id": data["free"].id})
            task = asyncio.create_task(prepare(live_client, data["recipe"].id, used((data["product"], data["free"]))))
            await asyncio.sleep(1.0)
            assert not task.done()
            await s1.commit()
        r = await asyncio.wait_for(task, timeout=15)
        assert r.status_code == 422 and r.json()["detail"]["code"] == "lot_not_found"

    async def test_preparation_waits_for_a_void_without_deadlock(self, live_client):  # noqa: F811
        """L'annullamento del carico blocca prima il prodotto e poi il lotto: la preparazione aspetta e lo vede."""
        from app.api.v1.movements import _lock_stock_buckets
        from app.database import AsyncSessionLocal

        data = await _committed()
        lot, product = data["lot"], data["product"]
        async with AsyncSessionLocal() as s1:
            await _lock_stock_buckets(s1, {(product.id, None)})
            task = asyncio.create_task(prepare(live_client, data["recipe"].id, used((product, lot))))
            await asyncio.sleep(1.0)
            assert not task.done()
            await _lock_stock_buckets(s1, {(None, lot.id)})
            await s1.execute(text("UPDATE movements SET voided_at = now(), void_reason = 'prova' WHERE lot_id = :id"), {"id": lot.id})
            await s1.commit()
        assert _code(await asyncio.wait_for(task, timeout=15)) == "lot_load_voided"

    async def test_lot_moved_to_another_product_waits_for_an_unload_without_deadlock(self, live_client):  # noqa: F811
        """Lo scarico blocca prima il prodotto e poi il lotto: chi sposta il lotto non deve tenerlo già bloccato."""
        from app.api.v1.movements import _lock_stock_buckets
        from app.database import AsyncSessionLocal

        data = await _committed()
        lot, product_id = data["free"], await _other_product()
        async with AsyncSessionLocal() as s1:
            await _lock_stock_buckets(s1, {(product_id, None)})
            task = asyncio.create_task(live_client.patch(f"/api/v1/lots/{lot.id}", json={"product_id": product_id}))
            await asyncio.sleep(1.0)
            assert not task.done()
            await _lock_stock_buckets(s1, {(None, lot.id)})
            await s1.commit()
        r = await asyncio.wait_for(task, timeout=15)
        assert r.status_code == 200 and r.json()["product_id"] == product_id

    async def test_two_corrections_only_one_wins(self, live_client):  # noqa: F811
        data = await _committed()
        lot, free, product = data["lot"], data["free"], data["product"]
        prep = await prepared(live_client, data["recipe"].id)
        results = await asyncio.gather(*[correct(live_client, prep["id"], used((product, x)), []) for x in (lot, free)])
        assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]
        assert _code(next(r for r in results if r.status_code == 409)) == "lots_changed"
        winner = next(r for r in results if r.status_code == 200).json()
        saved = (await live_client.get(f"/api/v1/preparations/{prep['id']}")).json()
        assert numbers(saved) == numbers(winner) and len(numbers(saved)) == 1

    async def test_correction_waits_for_a_void_of_the_preparation(self, live_client):  # noqa: F811
        from app.database import AsyncSessionLocal

        data = await _committed()
        prep = await prepared(live_client, data["recipe"].id)
        async with AsyncSessionLocal() as s1:
            await s1.execute(text("UPDATE recipe_preparations SET voided_at = now(), void_reason = 'prova' WHERE id = :id"), {"id": prep["id"]})
            task = asyncio.create_task(correct(live_client, prep["id"], used((data["product"], data["lot"])), []))
            await asyncio.sleep(1.0)
            assert not task.done()
            await s1.commit()
        assert _code(await asyncio.wait_for(task, timeout=15)) == "preparation_voided"


async def _other_product() -> int:
    from app.database import AsyncSessionLocal

    async with AsyncSessionLocal() as s:
        return (await new_product(s, f"Altro {_uid()}")).id


class TestMigration017:
    async def _lots(self) -> list:
        return [tuple(r) for r in await _sql(
            "SELECT preparation_id, product_id, lot_id, lot_number, added_by, added_at, removed_by, removed_at "
            "FROM preparation_lots ORDER BY id")]

    async def _snapshots(self) -> dict:
        return {r[0]: r[1] for r in await _sql("SELECT id, snapshot FROM recipe_preparations ORDER BY id")}

    async def test_down_and_up_again_loses_nothing(self, migrated_database):
        now = datetime.now(timezone.utc)
        from app.database import AsyncSessionLocal

        async with AsyncSessionLocal() as s:
            s.add_all([User(username=n, password_hash="x", role="admin", is_active=True) for n in ("anna", "bruno")])
            product = await new_product(s, "Farina")
            lots = [await new_lot(s, product, n, stock=0) for n in ("A", "B \"speciale\"", "C")]
            recipe = await new_recipe(s, product)
            for n in range(3):
                s.add(RecipePreparation(
                    recipe_id=recipe.id, lot_code=f"L{n}", produced_at=date(2026, 12, 20), expires_at=date(2028, 12, 20),
                    produced_quantity=1, produced_unit="kg", shelf_life_preset="2_years", date_type="use_by",
                    storage_condition="dry_place",
                    snapshot={"lotCode": f"L{n}", "foodNameSnapshot": "Pane", "ingredientSnapshot": [{"itemId": "1", "quantity": 0.125}],
                              "nutritionSnapshot": {"salt": 1.5}, "netQuantityLabel": None},
                ))
            await s.commit()
            a, b, c = lots
            s.add_all([
                PreparationLot(preparation_id=p, product_id=product.id, lot_id=lot.id, lot_number=number,
                               added_by=by, added_at=now, removed_by=gone_by, removed_at=now if gone else None)
                for p, lot, number, by, gone, gone_by in (
                    (1, a, "A vecchio", 1, True, 2), (1, b, 'B "speciale"', 2, False, None), (1, a, "A", 1, False, None),
                    (2, c, "C", 1, False, None), (2, a, "A", None, True, None))
            ])
            await s.commit()
        try:
            lots_before, snapshots = await self._lots(), await self._snapshots()
            assert len(lots_before) == 5

            _ok(_alembic(migrated_database, "downgrade", REV_016))
            assert await _scalar("SELECT to_regclass('public.preparation_lots') IS NULL")
            kept = await self._snapshots()
            aside = {n: snapshot.pop("ingredientLots", None) for n, snapshot in kept.items()}
            assert kept == snapshots, "il resto dell'etichetta è identico"
            assert [len(aside[n] or []) for n in (1, 2, 3)] == [3, 2, 0] and aside[3] is None
            assert set(aside[1][0]) == {"id", "preparation_id", "product_id", "lot_id", "lot_number",
                                        "added_by", "added_at", "removed_by", "removed_at"}

            _ok(_alembic(migrated_database, "upgrade", REV_017))
            assert await self._lots() == lots_before, "righe attive e tolte, con numero, autori e date"
            assert await self._snapshots() == snapshots
            _ok(_alembic(migrated_database, "check"))

            # Con la versione precedente si eliminano un utente e un lotto senza movimenti.
            _ok(_alembic(migrated_database, "downgrade", REV_016))
            await _sql("DELETE FROM users WHERE username = 'bruno'")
            await _sql("DELETE FROM lots WHERE lot_number = 'C'")
            _ok(_alembic(migrated_database, "upgrade", "head"))
            assert await self._lots() == [
                tuple(None if i in (4, 6) and value == 2 else value for i, value in enumerate(row))
                for row in lots_before if row[3] != "C"]
            assert await self._snapshots() == snapshots, "la chiave non resta nemmeno per il lotto eliminato"
        finally:
            await _restore_head(migrated_database)

    async def test_existing_preparations_have_no_lots(self, client, admin_user, db_session, pane, migrated_database):
        await _login(client)
        prep = await prepared(client, pane["recipe"].id)
        await db_session.close()
        try:
            _ok(_alembic(migrated_database, "downgrade", REV_016))
            assert "ingredientLots" not in (await self._snapshots())[prep["id"]]
            _ok(_alembic(migrated_database, "upgrade", "head"))
            assert await self._lots() == []
        finally:
            await _restore_head(migrated_database)
