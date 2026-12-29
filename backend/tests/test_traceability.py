"""D69: dal lotto del fornitore alle etichette, comprese le preparazioni che potrebbero averlo usato."""
from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from app.lab_time import lab_date, lab_today
from app.models import Movement, PreparationLot, RecipePreparation, Supplier

from .integrity_helpers import _document, _login, _move
from .lab_clock import stop_clock
from .test_allergens_verification import LETTURA, OPERATORE, lettura_user, login  # noqa: F401
from .test_preparation_lots import correct, day, new_lot, new_recipe, pane, prepared, used  # noqa: F401
from .test_recipes_import import URL as IMPORT_URL, payload, seed_products
from .test_void_movements import REASON, _void

URL = "/api/v1/traceability"


async def search(client, q: str) -> dict:
    r = await client.get(f"{URL}/search", params={"q": q})
    assert r.status_code == 200, r.text
    return r.json()


async def found(client, q: str) -> list:
    return [x["lot_number"] for x in (await search(client, q))["lots"]]


async def trace(client, lot) -> dict:
    r = await client.get(f"{URL}/lots/{lot.id}")
    assert r.status_code == 200, r.text
    return r.json()


async def add_preparation(db, recipe, product, lot_code: str, produced_at: date, legacy_id=None) -> int:
    prep = RecipePreparation(
        recipe_id=recipe.id, lot_code=lot_code, produced_at=produced_at, expires_at=date(2028, 1, 1), produced_quantity=1,
        produced_unit="kg", shelf_life_preset="2_years", date_type="use_by", storage_condition="dry_place", legacy_id=legacy_id,
        snapshot={"foodNameSnapshot": "Pane", "ingredientSnapshot": [{"itemId": str(product.id)}]},
    )
    db.add(prep)
    await db.commit()
    return prep.id


class TestSearch:
    async def test_supplier_lots_and_label_lots(self, client, admin_user, lettura_user, db_session, pane):  # noqa: F811
        await _login(client)
        stock = await new_lot(db_session, pane["sale"], "abL2026xx")
        voided = await new_lot(db_session, pane["farina"], "L2026-ANN", voided=True)
        first = await prepared(client, pane["recipe"].id)
        second = await prepared(client, pane["recipe"].id)
        await client.post(f"/api/v1/preparations/{first['id']}/void", json={"reason": "bruciato"})
        await login(client, LETTURA)
        year = first["lot_code"][:5]
        result = await search(client, "  l2026 ")
        assert [(x["lot_id"], x["product_name"], x["load_voided"], x["recorded_lot_number"]) for x in result["lots"]] == [
            (voided.id, "Farina", True, None), (stock.id, "Sale", False, None)], "il più nuovo per primo"
        result = await search(client, f"  {year.lower()} ")
        assert [(x["id"], x["lot_code"], x["recipe_name"], bool(x["voided_at"])) for x in result["preparations"]] == [
            (second["id"], second["lot_code"], "Pane", False), (first["id"], first["lot_code"], "Pane", True)]
        assert (result["more_lots"], result["more_preparations"]) == (False, False)

    async def test_number_recorded_before_a_correction_of_the_lot(self, client, admin_user, db_session, pane):  # noqa: F811
        """Indicato come "F1": si trova anche se il numero del lotto è stato corretto dopo."""
        await _login(client)
        f1, f2 = pane["f1"], pane["f2"]
        prep = await prepared(client, pane["recipe"].id, used((pane["farina"], f1, f2)))
        for lot, number in ((f1, "NUOVO-1"), (f2, "NUOVO-2")):
            assert (await client.patch(f"/api/v1/lots/{lot.id}", json={"lot_number": number})).status_code == 200
        assert (await correct(client, prep["id"], used((pane["farina"], f1)), [f1.id, f2.id])).status_code == 200
        [lot] = (await search(client, "f1"))["lots"]
        assert (lot["lot_number"], lot["recorded_lot_number"]) == ("NUOVO-1", "F1")
        [lot] = (await search(client, "f2"))["lots"]
        assert (lot["lot_number"], lot["recorded_lot_number"]) == ("NUOVO-2", "F2"), "anche se poi tolto con una correzione"
        [lot] = (await search(client, "nuovo-1"))["lots"]
        assert lot["recorded_lot_number"] is None, "il numero vecchio si dice solo se è quello cercato"

    async def test_wildcards_are_plain_characters(self, client, admin_user, db_session, pane):  # noqa: F811
        await _login(client)
        texts = {"0%": "10%A", "0\\": "10\\A"}
        for number in (*texts.values(), "10XA"):
            await new_lot(db_session, pane["sale"], number)
        for q, number in texts.items():
            assert await found(client, q) == [number], q
        assert await found(client, "%%") == []

    async def test_spaces_dashes_slashes_and_dots_do_not_count(self, client, admin_user, db_session, pane):  # noqa: F811
        """Il fornitore stampa "AB-1234/5", chi cerca scrive come capita: contano le lettere e le cifre."""
        await _login(client)
        lot = await new_lot(db_session, pane["farina"], "AB-1234/5")
        await new_lot(db_session, pane["sale"], "xAB_12.34 5\u201377")
        for q in ("AB1234", "ab 1234", "b.12_34", "AB\u20131234", "1234 5"):
            assert await found(client, q) == ["xAB_12.34 5\u201377", "AB-1234/5"], q
        assert await found(client, "ab12345") == ["AB-1234/5", "xAB_12.34 5\u201377"], "il numero intero per primo"
        assert await found(client, "AB1235") == []
        same = await new_lot(db_session, pane["zucchero"], "AB12345")
        assert (await found(client, "ab-1234/5"))[:2] == ["AB-1234/5", "AB12345"], "prima quello scritto uguale"
        assert (await found(client, "AB12345"))[:2] == ["AB12345", "AB-1234/5"]

        # Anche il numero registrato in una preparazione e quello dell'etichetta.
        prep = await prepared(client, pane["recipe"].id, used((pane["farina"], lot)))
        for x, number in ((lot, "NUOVO"), (same, "ALTRO")):
            assert (await client.patch(f"/api/v1/lots/{x.id}", json={"lot_number": number})).status_code == 200
        first = (await search(client, "ab12345"))["lots"][0]
        assert (first["lot_number"], first["recorded_lot_number"]) == ("NUOVO", "AB-1234/5")
        [label] = (await search(client, prep["lot_code"].replace("-", " ")))["preparations"]
        assert label["id"] == prep["id"]

    async def test_length_of_the_text(self, client, admin_user):
        await _login(client)
        for q in ("", "a", "  a  ", "--", " - / . _ ", "a-", "x" * 101):
            r = await client.get(f"{URL}/search", params={"q": q})
            assert r.status_code == 422 and r.json()["detail"]["code"] == "search_length", q
        assert (await search(client, f" {'x' * 100} "))["lots"] == []

    async def test_twenty_results_and_a_flag(self, client, admin_user, db_session, pane):  # noqa: F811
        await _login(client)
        for n in range(20):
            await new_lot(db_session, pane["sale"], f"TANTI-{n:02d}", stock=0)
            await add_preparation(db_session, pane["recipe"], pane["farina"], f"ETI-{n:02d}", date(2026, 1, 1 + n))
        for q, key in (("tanti", "lots"), ("eti-", "preparations")):
            result = await search(client, q)
            assert len(result[key]) == 20 and result[f"more_{key}"] is False
        await new_lot(db_session, pane["sale"], "TANTI-20", stock=0)
        await add_preparation(db_session, pane["recipe"], pane["farina"], "ETI-vecchia", date(2025, 1, 1))
        lots, preparations = await search(client, "tanti"), await search(client, "eti-")
        assert [x["lot_number"] for x in lots["lots"]] == [f"TANTI-{n:02d}" for n in range(20, 0, -1)]
        assert lots["more_lots"] is True and lots["more_preparations"] is False
        assert [x["lot_code"] for x in preparations["preparations"]] == [f"ETI-{n:02d}" for n in range(19, -1, -1)]
        assert preparations["more_preparations"] is True, "la produzione più vecchia resta fuori anche se inserita per ultima"

    async def test_the_whole_number_comes_before_the_newer_ones_that_contain_it(  # noqa: F811
        self, client, admin_user, db_session, pane
    ):
        """Un fornitore che numera per settimana: "26" è anche dentro ogni numero con la data del 2026."""
        await _login(client)
        await new_lot(db_session, pane["sale"], "a26", stock=0)
        corrected = await new_lot(db_session, pane["farina"], "26")
        await prepared(client, pane["recipe"].id, used((pane["farina"], corrected)))
        # Indicato come "26" e poi, corretto il numero, come "026": oggi si chiama "NUOVO".
        await client.patch(f"/api/v1/lots/{corrected.id}", json={"lot_number": "026"})
        await prepared(client, pane["recipe"].id, used((pane["farina"], corrected)))
        await client.patch(f"/api/v1/lots/{corrected.id}", json={"lot_number": "NUOVO"})
        await new_lot(db_session, pane["sale"], "A26", stock=0)
        await add_preparation(db_session, pane["recipe"], pane["farina"], "e26", date(2025, 1, 1))
        for n in range(21):
            await new_lot(db_session, pane["sale"], f"A26-{n:02d}", stock=0)
            await add_preparation(db_session, pane["recipe"], pane["farina"], f"E26{n:02d}", date(2026, 1, 1 + n))
        assert (await found(client, "a26"))[:3] == ["A26", "a26", "A26-20"], "maiuscole a parte, il più nuovo per primo"
        result = await search(client, "26")
        assert [(x["lot_number"], x["recorded_lot_number"]) for x in result["lots"]][:2] == [
            ("NUOVO", "26"), ("A26-20", None)]
        assert result["more_lots"] is True
        assert [x["lot_code"] for x in (await search(client, "E26"))["preparations"]][:2] == ["e26", "E2620"]

    async def test_imported_archive_is_found_and_marked(self, client, admin_user, db_session):
        await _login(client)
        await seed_products(db_session)
        assert (await client.post(IMPORT_URL, json=payload())).status_code == 200
        [prep] = (await search(client, "L20260310"))["preparations"]
        assert (prep["recipe_name"], prep["imported"], prep["produced_at"]) == ("Pane al latte", True, "2026-03-10")


class TestLot:
    async def test_where_it_came_from_and_where_it_went(self, client, admin_user, db_session, monkeypatch, pane):  # noqa: F811
        await _login(client)
        stop_clock(monkeypatch, "2026-12-29T23:30")  # 30 dicembre nel laboratorio
        supplier = Supplier(name="Salina")
        db_session.add(supplier)
        doc = await _document(db_session, "saved")
        doc_id, doc_name = doc.id, doc.file_name
        lot = await new_lot(db_session, pane["sale"], "S9", stock=0, supplier_id=supplier.id, expiry_date=day("2026-12-29"))
        wrong = (await _move(client, pane["sale"].id, "IN", 50, lot.id)).json()
        await _void(client, wrong["id"])
        good = (await _move(client, pane["sale"].id, "IN", 5, lot.id, document_id=doc_id)).json()
        await _move(client, pane["sale"].id, "OUT", 1.5, lot.id)
        choice = used((pane["sale"], lot))
        first = await prepared(client, pane["recipe"].id, choice, produced_at="2026-12-29")
        second = await prepared(client, pane["recipe"].id, choice)
        dropped = await prepared(client, pane["recipe"].id, choice)
        await correct(client, dropped["id"], [], [lot.id])
        await client.post(f"/api/v1/preparations/{first['id']}/void", json={"reason": "bruciato"})
        await client.patch(f"/api/v1/lots/{lot.id}", json={"lot_number": "S9-bis"})

        body = await trace(client, lot)
        expiry = body["lot"].pop("expiry_date")
        assert expiry.startswith("2026-12-29")
        assert body["lot"] == {
            "lot_id": lot.id, "lot_number": "S9-bis", "product_id": pane["sale"].id, "product_name": "Sale",
            "supplier_names": ["Salina"], "no_expiry": False, "expired": True, "stock": 3.5, "unit": "kg", "load_voided": False,
        }
        assert [(x["movement_id"], x["quantity"], x["document_id"], x["document_name"], x["created_by_name"],
                 x["void_reason"], x["voided_by_name"]) for x in body["loads"]] == [
            (good["id"], 5, doc_id, doc_name, "admin", None, None), (wrong["id"], 50, None, None, "admin", REASON, "admin")]
        assert body["loads"][0]["created_at"] and body["loads"][1]["voided_at"]
        # Dalla produzione più recente, annullata compresa: la sua etichetta può essere stata stampata.
        assert [(x["id"], bool(x["voided_at"])) for x in body["preparations"]] == [(second["id"], False), (first["id"], True)]
        assert body["preparations_total"] == 2
        assert body["preparations"][0] == {
            "id": second["id"], "recipe_id": pane["recipe"].id, "recipe_name": "Pane", "lot_code": second["lot_code"],
            "produced_at": "2026-12-30", "expires_at": second["expires_at"], "produced_quantity": 1, "produced_unit": "kg",
            "operator_name": "admin", "voided_at": None, "imported": False, "recorded_lot_number": "S9",
        }

    async def test_two_suppliers_with_the_same_number(self, client, admin_user, db_session, pane):  # noqa: F811
        """Stesso prodotto e stesso numero sono un lotto solo: chi richiama la merce può essere il secondo fornitore."""
        await _login(client)
        lot, farina = pane["f1"], pane["farina"]  # Molino Rossi, con un carico senza fornitore
        bianchi, verdi = [Supplier(name=n) for n in ("Molino Bianchi", "Alba Verdi")]
        db_session.add_all([bianchi, verdi])
        await db_session.commit()
        ids = (bianchi.id, verdi.id)
        assert (await _move(client, farina.id, "IN", 2, lot.id, supplier_id=ids[0])).status_code == 201
        wrong = (await _move(client, farina.id, "IN", 3, lot.id, supplier_id=ids[1])).json()
        prep = await prepared(client, pane["recipe"].id, used((farina, lot)))
        body = await trace(client, lot)
        assert [x["supplier_name"] for x in body["loads"]] == ["Alba Verdi", "Molino Bianchi", None]
        assert body["lot"]["supplier_names"] == ["Molino Rossi", "Alba Verdi", "Molino Bianchi"], "prima quello del lotto"

        await _void(client, wrong["id"])
        both = ["Molino Rossi", "Molino Bianchi"]
        assert (await trace(client, lot))["lot"]["supplier_names"] == both, "un carico annullato non conta"
        assert (await search(client, "F1"))["lots"][0]["supplier_names"] == both
        [seen] = (await client.get(f"/api/v1/preparations/{prep['id']}")).json()["ingredient_lots"]
        assert seen["supplier_names"] == both
        assert (await trace(client, pane["f2"]))["lot"]["supplier_names"] == []

    async def test_goods_that_left_without_a_preparation(self, client, admin_user, db_session, pane):  # noqa: F811
        """Merce venduta o ceduta: sta scritto solo nella nota dell'uscita."""
        await _login(client)
        lot, farina = pane["f1"], pane["farina"]
        given = (await _move(client, farina.id, "OUT", 1.5, lot.id, note="ceduti al ristorante Da Gino")).json()
        wrong = (await _move(client, farina.id, "OUT", 1, lot.id, note="sbagliato")).json()
        await _void(client, wrong["id"])
        await _move(client, farina.id, "OUT", 1, pane["f2"].id, note="un altro lotto")
        plain = (await _move(client, farina.id, "OUT", 0.5, lot.id)).json()
        body = await trace(client, lot)
        assert [(x["movement_id"], x["quantity"], x["note"], x["created_by_name"]) for x in body["unloads"]] == [
            (plain["id"], 0.5, None, "admin"), (given["id"], 1.5, "ceduti al ristorante Da Gino", "admin")]
        assert body["unloads"][0]["created_at"] and body["unloads_total"] == 2
        assert len(body["loads"]) == 1

    async def test_taken_off_with_a_correction(self, client, admin_user, test_user, db_session, pane):  # noqa: F811
        """L'etichetta esce da «Usato in», ma resta scritto che il lotto c'era, chi l'ha tolto e quando."""
        await _login(client)
        farina, f1, f2, recipe = pane["farina"], pane["f1"], pane["f2"], pane["recipe"]
        swapped, back, twice = [await prepared(client, recipe.id, used((farina, f1))) for _ in range(3)]
        await login(client, OPERATORE)
        assert (await correct(client, swapped["id"], used((farina, f2)), [f1.id])).status_code == 200
        await _login(client)
        for prep, steps in ((back, 2), (twice, 3)):
            for n in range(steps):  # tolto, rimesso, tolto…
                lots, seen = ([], [f1.id]) if n % 2 == 0 else (used((farina, f1)), [])
                assert (await correct(client, prep["id"], lots, seen)).status_code == 200
        await client.post(f"/api/v1/preparations/{swapped['id']}/void", json={"reason": "bruciato"})
        await client.patch(f"/api/v1/lots/{f1.id}", json={"lot_number": "F1-bis"})

        body = await trace(client, f1)
        assert [(x["id"], x["removed_by_name"], x["recorded_lot_number"], bool(x["voided_at"])) for x in body["removed_from"]] == [
            (twice["id"], "admin", "F1", False), (swapped["id"], "testuser", "F1", True)]
        assert body["removed_from"][0]["removed_at"] and body["removed_from_total"] == 2
        assert [x["id"] for x in body["preparations"]] == [back["id"]], "tolto e rimesso: lo indica"
        assert (await trace(client, f2))["removed_from"] == []

    async def test_missing_lot_and_roles(self, client, lettura_user, db_session, pane):  # noqa: F811
        assert (await client.get(f"{URL}/lots/{pane['f1'].id}")).status_code == 401
        await login(client, LETTURA)
        assert (await client.get(f"{URL}/lots/{pane['f1'].id}")).status_code == 200
        assert (await client.get(f"{URL}/lots/999999")).status_code == 404

    async def test_never_arrived(self, client, admin_user, db_session, pane):  # noqa: F811
        await _login(client)
        body = await trace(client, await new_lot(db_session, pane["farina"], "F-ann", voided=True))
        assert (body["lot"]["load_voided"], body["lot"]["stock"], len(body["loads"])) == (True, 0, 1)


class TestPossiblePreparations:
    """Un elenco vuoto non deve rassicurare: chi non ha indicato il lotto potrebbe averlo usato."""

    async def test_which_ones(self, client, admin_user, db_session, pane):  # noqa: F811
        await _login(client)
        today = lab_today()
        farina, sale, f1, f2, s1 = [pane[k] for k in ("farina", "sale", "f1", "f2", "s1")]
        other = await new_recipe(db_session, sale, pane["zucchero"])
        without = await prepared(client, pane["recipe"].id)
        only_salt = await prepared(client, pane["recipe"].id, used((sale, s1)))
        await prepared(client, pane["recipe"].id, used((farina, f1)))
        await prepared(client, pane["recipe"].id, used((farina, f2)))
        await prepared(client, other.id)
        taken_off = await prepared(client, pane["recipe"].id, used((farina, f1)))
        await correct(client, taken_off["id"], [], [f1.id])
        voided = await prepared(client, pane["recipe"].id)
        await client.post(f"/api/v1/preparations/{voided['id']}/void", json={"reason": "bruciato"})
        # Dal vecchio archivio, con un codice che per caso è l'id della farina.
        await add_preparation(db_session, pane["recipe"], farina, "VECCHIA", today, legacy_id="loc-1")

        body = await trace(client, f1)
        assert [x["id"] for x in body["possible_preparations"]] == [taken_off["id"], only_salt["id"], without["id"]]
        assert body["possible_preparations_total"] == 3 and body["possible_since"] == today.isoformat()
        assert body["preparations_total"] == 1

    @pytest.mark.parametrize("reloaded", ["2026-12-27", "2026-12-28"])
    async def test_a_recorded_lot_whose_load_was_voided_does_not_count(  # noqa: F811
        self, client, admin_user, db_session, pane, reloaded
    ):
        """Numero letto male: caricato come F1, annullato e ricaricato come F123, lo stesso giorno o dopo.

        Vale anche per chi oltre a F1 indica un lotto arrivato davvero.
        """
        await _login(client)
        recipe, farina, f1 = pane["recipe"], pane["farina"], pane["f1"]
        wrong = await prepared(client, recipe.id, used((farina, f1)))
        right = await prepared(client, recipe.id, used((farina, f1, pane["f2"])))
        prep = await db_session.get(RecipePreparation, wrong["id"])
        prep.produced_at = date(2026, 12, 27)
        load = (await db_session.execute(select(Movement).where(Movement.lot_id == f1.id))).scalar_one()
        await db_session.commit()
        assert (await _void(client, load.id)).status_code == 200
        f123 = await new_lot(db_session, farina, "F123", stock=0)
        db_session.add(Movement(product_id=farina.id, lot_id=f123.id, type="IN", quantity=5,
                                created_at=datetime.fromisoformat(f"{reloaded}T12:00").replace(tzinfo=timezone.utc)))
        await db_session.commit()

        body = await trace(client, f123)
        assert (body["preparations_total"], body["possible_since"]) == (0, reloaded)
        assert [x["id"] for x in body["possible_preparations"]] == [right["id"], wrong["id"]], (
            "anche con F2, che è arrivato: l'altro lotto usato può essere proprio F123")
        body = await trace(client, f1)
        assert {x["id"] for x in body["preparations"]} == {wrong["id"], right["id"]}
        assert body["possible_preparations"] == [], "chi indica proprio questo lotto è già in «Usato in»"

    @pytest.mark.parametrize("loads,other,listed", [
        # Carichi di F1: (caricato, annullato o None), a dicembre in UTC. La preparazione è del 20, con F1
        # scelto alle 10. `other`: stesso giorno e quantità di un altro lotto di farina.
        ([("19T12", "22T09")], None, True),
        ([("19T12", "22T09"), ("23T12", None)], None, True),  # altra merce, arrivata dopo con lo stesso numero
        ([("19T12", "22T09"), ("20T23", None)], None, True),  # le 23 UTC del 20 sono già il 21
        ([("19T12", "22T09"), ("20T22", None)], None, False),
        ([("20T09", "20T11"), ("20T12", None)], None, False),  # quantità corretta: annullato e rifatto subito
        ([("18T12", None), ("20T09", "22T09")], None, False),  # annullato solo il secondo carico
        ([("21T12", None)], None, False),  # caricato dopo averlo usato: nessun dubbio sul numero
        # Rifatto sullo stesso lotto il giorno dell'annullamento, dopo la produzione.
        ([("19T12", "22T09"), ("22T10", None)], None, False),
        ([("19T12", "22T09"), ("22T08", None)], None, False),  # prima caricato di nuovo, poi annullato
        ([("19T12", "22T09"), ("22T23", None)], None, True),  # nel laboratorio è già il giorno dopo
        ([("19T12", "22T09"), ("22T10", "24T09"), ("24T10", None)], None, False),  # corretto due volte
        ([("19T12", "22T09"), ("22T10", "22T11")], None, True),  # rifatto e annullato anche quello
        ([("20T08", "20T11"), ("20T09", "20T12")], None, True),  # tutti e due dello stesso giorno
        # Il numero sbagliato si scopre quando arriva la merce che ha davvero quel numero.
        ([("19T12", "22T09"), ("21T12", None)], None, True),
        ([("19T12", "22T09"), ("22T10", None)], ("22T11", 5), True),
        ([("19T12", "22T09"), ("22T10", None)], ("22T11", 7), False),  # un altro arrivo dello stesso giorno
        ([("19T12", "22T09"), ("22T10", None)], ("23T11", 5), False),
        ([("20T08", "20T11"), ("21T12", "21T13"), ("21T14", None)], None, True),  # il primo non è mai stato rifatto
        # Annullato prima della scelta: chi ha indicato F1 aveva davanti il carico rifatto.
        ([("19T12", "19T13"), ("21T12", None)], None, False),
    ])
    async def test_a_recorded_lot_not_proven_to_be_there(  # noqa: F811
        self, client, admin_user, db_session, pane, loads, other, listed
    ):
        await _login(client)
        farina, f2 = pane["farina"], pane["f2"]

        def at(moment):
            return datetime.fromisoformat(f"2026-12-{moment}:00").replace(tzinfo=timezone.utc)

        f1, f3 = [await new_lot(db_session, farina, number, stock=0) for number in ("F1 confuso", "F3")]
        for created, voided in loads:
            void = {"voided_at": at(voided), "void_reason": "sbagliato"} if voided else {}
            db_session.add(Movement(product_id=farina.id, lot_id=f1.id, type="IN", quantity=5, created_at=at(created), **void))
            await db_session.flush()
        if other:
            db_session.add(Movement(product_id=farina.id, lot_id=f3.id, type="IN", quantity=other[1], created_at=at(other[0])))
        prep_id = await add_preparation(db_session, pane["recipe"], farina, "P20", date(2026, 12, 20))
        for lot in (f1, f2):
            db_session.add(PreparationLot(
                preparation_id=prep_id, product_id=farina.id, lot_id=lot.id, lot_number="x", added_at=at("20T10")))
        # Un'altra preparazione, senza farina: il suo giorno e i suoi lotti non devono entrarci.
        sugar = await add_preparation(db_session, pane["recipe"], pane["zucchero"], "P31", date(2026, 12, 31))
        db_session.add(PreparationLot(
            preparation_id=sugar, product_id=pane["zucchero"].id, lot_id=pane["z1"].id, lot_number="x", added_at=at("01T10")))
        await db_session.commit()

        f123 = await new_lot(db_session, farina, "F123")
        body = await trace(client, f123)
        assert [x["id"] for x in body["possible_preparations"]] == ([prep_id] if listed else [])
        lots = (await client.get(f"/api/v1/preparations/{prep_id}")).json()["ingredient_lots"]
        assert [x["load_voided"] for x in lots] == [listed, False], "la preparazione dice quale"

    async def test_a_load_done_again_only_to_fix_the_quantity(self, client, admin_user, db_session, pane):  # noqa: F811
        """Etichetta con la data di ieri, 100 kg scritti al posto di 10: il numero era giusto, nessun allarme."""
        await _login(client)
        farina = pane["farina"]
        lot = await new_lot(db_session, farina, "GIUSTO", stock=0)
        await new_lot(db_session, farina, "ALTRO", stock=100)  # c'era già quando si è scelto GIUSTO
        yesterday = (lab_today() - timedelta(days=1)).isoformat()
        wrong = (await _move(client, farina.id, "IN", 100, lot.id)).json()
        prep = await prepared(client, pane["recipe"].id, used((farina, lot)), produced_at=yesterday)
        assert (await _void(client, wrong["id"])).status_code == 200
        body = await trace(client, pane["f2"])
        assert [x["id"] for x in body["possible_preparations"]] == [prep["id"]], "annullato e non ancora rifatto"
        assert (await _move(client, farina.id, "IN", 10, lot.id)).status_code == 201
        assert (await trace(client, pane["f2"]))["possible_preparations"] == []

    async def test_taking_the_lot_off_and_putting_it_back_confirms_it(self, client, admin_user, db_session, pane):  # noqa: F811
        """Carico rifatto un altro giorno: l'app non può sapere se il numero era giusto, una persona sì."""
        await _login(client)
        farina, f1 = pane["farina"], pane["f1"]
        prep = await prepared(client, pane["recipe"].id, used((farina, f1)))
        load = await db_session.scalar(select(Movement.id).where(Movement.lot_id == f1.id))
        assert (await _void(client, load)).status_code == 200
        db_session.add(Movement(product_id=farina.id, lot_id=f1.id, type="IN", quantity=3,
                                created_at=datetime.now(timezone.utc) + timedelta(days=1)))
        await db_session.commit()

        async def listed() -> list:
            return [x["id"] for x in (await trace(client, pane["f2"]))["possible_preparations"]]

        assert await listed() == [prep["id"]]
        assert (await correct(client, prep["id"], [], [f1.id])).status_code == 200
        assert await listed() == [prep["id"]], "adesso non indica nessun lotto"
        assert (await correct(client, prep["id"], used((farina, f1)), [])).status_code == 200
        assert await listed() == []

    async def test_from_the_day_of_the_first_load_in_the_laboratory(self, client, admin_user, db_session, pane):  # noqa: F811
        """Caricato alle 23:30 UTC del 26: nel laboratorio è il 27, e il 26 il lotto non c'era."""
        await _login(client)
        lot, recipe, farina = pane["f1"], pane["recipe"], pane["farina"]
        first = (await db_session.execute(select(Movement).where(Movement.lot_id == lot.id))).scalar_one()
        first.created_at = datetime(2026, 12, 26, 23, 30, tzinfo=timezone.utc)
        await db_session.commit()
        first_id = first.id
        assert (await _move(client, farina.id, "IN", 1, lot.id)).status_code == 201
        _, same_day, after = [
            await add_preparation(db_session, recipe, farina, f"P{d}", date(2026, 12, d)) for d in (26, 27, 28)]
        body = await trace(client, lot)
        assert body["possible_since"] == "2026-12-27"
        assert [x["id"] for x in body["possible_preparations"]] == [after, same_day]

        # Anche se il primo carico è stato annullato e rifatto dopo, quel giorno la merce c'era.
        assert (await _void(client, first_id)).status_code == 200
        assert (await trace(client, lot))["possible_since"] == "2026-12-27"

    async def test_without_loads_counts_from_the_creation_of_the_lot(self, client, admin_user, db_session, pane):  # noqa: F811
        await _login(client)
        lot = await new_lot(db_session, pane["farina"], "F-senza carichi", stock=0,
                            created_at=datetime(2026, 12, 10, 12, tzinfo=timezone.utc))
        await add_preparation(db_session, pane["recipe"], pane["farina"], "P9", date(2026, 12, 9))
        later = await add_preparation(db_session, pane["recipe"], pane["farina"], "P10", date(2026, 12, 10))
        body = await trace(client, lot)
        assert (body["loads"], body["possible_since"]) == ([], "2026-12-10")
        assert [x["id"] for x in body["possible_preparations"]] == [later]

    async def test_long_lists_are_cut_but_counted(self, client, admin_user, db_session, monkeypatch, pane):  # noqa: F811
        from app.api.v1 import traceability

        assert traceability.TRACE_RESULTS == 200
        monkeypatch.setattr(traceability, "TRACE_RESULTS", 2)
        await _login(client)
        for _ in range(3):
            await prepared(client, pane["recipe"].id, used((pane["farina"], pane["f1"])))
            taken_off = await prepared(client, pane["recipe"].id, used((pane["farina"], pane["f1"])))
            await correct(client, taken_off["id"], [], [pane["f1"].id])
            assert (await _move(client, pane["farina"].id, "OUT", 1, pane["f1"].id)).status_code == 201
        body = await trace(client, pane["f1"])
        assert (len(body["removed_from"]), body["removed_from_total"]) == (2, 3)
        assert (len(body["unloads"]), body["unloads_total"]) == (2, 3)
        assert (len(body["preparations"]), body["preparations_total"]) == (2, 3)
        assert (len(body["possible_preparations"]), body["possible_preparations_total"]) == (2, 3)


@pytest.mark.parametrize("moment,expected", [
    ("2026-12-26T22:59", date(2026, 12, 26)), ("2026-12-26T23:00", date(2026, 12, 27)), ("2026-07-14T22:00", date(2026, 7, 15)),
])
def test_day_of_a_moment_in_the_laboratory(moment, expected):
    assert lab_date(datetime.fromisoformat(moment).replace(tzinfo=timezone.utc)) == expected
