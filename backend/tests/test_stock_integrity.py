"""Q3: scarichi oltre la giacenza bloccati con 409, annullamenti, concorrenza (PR-4, D67).

Il fixture `client` condivide UNA sessione tra le richieste; i test di concorrenza usano
`live_client`, senza override di get_db: ogni richiesta apre la propria sessione e la
propria connessione, come in produzione.
"""
import asyncio

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import app
from app.models import Lot, Movement, Product
from .integrity_helpers import (
    REVIEW_BODY, _assert_insufficient, _document, _login, _lot, _move, _product, _stock, _uid,
)


@pytest.mark.asyncio
class TestOutboundStock:
    async def test_out_within_exact_and_over_stock(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        assert (await _move(client, p.id, "IN", 10)).status_code == 201

        assert (await _move(client, p.id, "OUT", 4)).status_code == 201  # entro
        assert (await _move(client, p.id, "OUT", 6)).status_code == 201  # fino a zero
        _assert_insufficient(await _move(client, p.id, "OUT", 0.5), available=0, requested=0.5)  # oltre
        assert await _stock(client, p.id) == pytest.approx(0)

    async def test_out_without_any_stock(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        _assert_insufficient(await _move(client, p.id, "OUT", 1), available=0, requested=1)

    async def test_in_and_multiple_outs(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        await _move(client, p.id, "IN", 5)
        await _move(client, p.id, "IN", 2.5)
        for q in (1, 2, 3):
            assert (await _move(client, p.id, "OUT", q)).status_code == 201
        _assert_insufficient(await _move(client, p.id, "OUT", 2), available=1.5, requested=2)
        assert (await _move(client, p.id, "OUT", 1.5)).status_code == 201
        assert await _stock(client, p.id) == pytest.approx(0)

    async def test_float_tolerance(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        await _move(client, p.id, "IN", 0.1)
        await _move(client, p.id, "IN", 0.2)
        # 0.1 + 0.2 = 0.30000000000000004: con l'arrotondamento a 6 decimali 0.3 è disponibile.
        assert (await _move(client, p.id, "OUT", 0.3)).status_code == 201

    async def test_lots_do_not_interfere(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        lot_a, lot_b = await _lot(db_session, p), await _lot(db_session, p)
        await _move(client, p.id, "IN", 10, lot_id=lot_a.id)
        await _move(client, p.id, "IN", 3, lot_id=lot_b.id)

        _assert_insufficient(await _move(client, p.id, "OUT", 5, lot_id=lot_b.id), available=3, requested=5)
        assert (await _move(client, p.id, "OUT", 5, lot_id=lot_a.id)).status_code == 201
        assert await _stock(client, p.id, lot_a.id) == pytest.approx(5)
        assert await _stock(client, p.id, lot_b.id) == pytest.approx(3)

    async def test_out_without_lot_does_not_use_lot_stock(self, client, admin_user, db_session):
        """Regola per riga (prodotto, lotto), come GET /movements/stock: nessuna riga negativa."""
        await _login(client)
        p = await _product(db_session)
        lot = await _lot(db_session, p)
        await _move(client, p.id, "IN", 10, lot_id=lot.id)
        _assert_insufficient(await _move(client, p.id, "OUT", 1), available=0, requested=1)

    async def test_void_cannot_make_stock_negative(self, client, admin_user, db_session):
        """Le modifiche che toccherebbero la giacenza sono rifiutate; l'annullamento solo se la merce è usata (D67)."""
        await _login(client)
        p = await _product(db_session)
        lot = await _lot(db_session, p)
        in_mov = (await _move(client, p.id, "IN", 10)).json()
        out_mov = (await _move(client, p.id, "OUT", 6)).json()

        for movement, change in (
            (in_mov, {"quantity": 5}), (in_mov, {"type": "OUT"}), (in_mov, {"lot_id": lot.id}), (out_mov, {"quantity": 11}),
        ):
            r = await client.patch(f"/api/v1/movements/{movement['id']}", json=change)
            assert r.status_code == 409 and r.json()["detail"]["code"] == "movement_immutable", change

        async def void(movement):
            return await client.post(f"/api/v1/movements/{movement['id']}/void", json={"reason": "prova"})

        _assert_insufficient(await void(in_mov), available=4, requested=10)
        assert await _stock(client, p.id) == pytest.approx(4)

        # Prima lo scarico, poi il carico: nessuna riga negativa.
        assert (await void(out_mov)).status_code == 200
        assert await _stock(client, p.id) == pytest.approx(10)
        assert (await void(in_mov)).status_code == 200
        assert await _stock(client, p.id) == pytest.approx(0)

    async def test_lot_with_movements_is_not_deleted(self, client, admin_user, db_session):
        """DELETE del lotto con movimenti: 409, i movimenti restano sul lotto e la giacenza non cambia (D67)."""
        await _login(client)
        p = await _product(db_session)
        lot = await _lot(db_session, p)
        await _move(client, p.id, "IN", 10, lot_id=lot.id)
        await _move(client, p.id, "OUT", 4, lot_id=lot.id)

        r = await client.delete(f"/api/v1/lots/{lot.id}")
        assert r.status_code == 409 and r.json()["detail"]["code"] == "lot_in_use", r.text
        rows = (await client.get("/api/v1/movements/stock", params={"product_id": p.id})).json()
        assert [(row["lot_id"], row["quantity"]) for row in rows] == [(lot.id, 6)]

    async def test_lot_patch_does_not_touch_ledger_stock(self, client, admin_user, db_session):
        """Lot.quantity non entra nella giacenza derivata. Con movimenti la quantità del lotto
        non è più modificabile (409, PR-9); gli altri campi sì, e la giacenza non cambia."""
        await _login(client)
        p = await _product(db_session)
        lot = await _lot(db_session, p)
        original = lot.quantity
        await _move(client, p.id, "IN", 10, lot_id=lot.id)
        await _move(client, p.id, "OUT", 8, lot_id=lot.id)

        r = await client.patch(f"/api/v1/lots/{lot.id}", json={"quantity": 1})
        assert r.status_code == 409, r.text
        assert r.json()["detail"]["code"] == "lot_quantity_locked"
        assert (await client.get(f"/api/v1/lots/{lot.id}")).json()["quantity"] == pytest.approx(original)

        # Stessa quantità (payload completo dal client) e altri campi: ammessi.
        r = await client.patch(f"/api/v1/lots/{lot.id}", json={"quantity": original, "lot_number": "L-RINOMINATO"})
        assert r.status_code == 200, r.text
        assert await _stock(client, p.id, lot.id) == pytest.approx(2)

    async def test_lot_patch_quantity_allowed_without_movements(self, client, admin_user, db_session):
        """Senza movimenti la quantità iniziale del lotto resta correggibile."""
        await _login(client)
        p = await _product(db_session)
        lot = await _lot(db_session, p)
        r = await client.patch(f"/api/v1/lots/{lot.id}", json={"quantity": 7.25})
        assert r.status_code == 200, r.text
        assert r.json()["quantity"] == 7.25


@pytest.fixture
async def live_client(admin_user):
    """Client senza override di get_db: una sessione e una connessione per richiesta."""
    assert not app.dependency_overrides, "override di get_db attivo: niente concorrenza reale"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        await _login(ac)
        yield ac


async def _committed_stock_setup(quantity: float):
    """Prodotto, lotto e carico committati in una sessione separata (visibili a tutti)."""
    from app.database import AsyncSessionLocal

    async with AsyncSessionLocal() as s:
        p = Product(name=f"Concorrenza {_uid()}", sku=f"CC-{_uid()}", default_unit="kg")
        s.add(p)
        await s.flush()
        lot = Lot(product_id=p.id, lot_number=f"CC-{_uid()}", quantity=0)
        s.add(lot)
        await s.flush()
        s.add(Movement(product_id=p.id, lot_id=lot.id, type="IN", quantity=quantity))
        await s.commit()
        return p.id, lot.id


@pytest.mark.asyncio
class TestConcurrentOutbound:
    async def test_out_waits_for_lock_holder_then_sees_new_stock(self, live_client):
        """Concorrenza deterministica: la sessione S1 tiene il lock di riga e scarica 8;
        la richiesta API (sessione S2) resta in attesa finché S1 non fa commit, poi vede
        la giacenza aggiornata (2) e risponde 409."""
        from app.api.v1.movements import _lock_stock_buckets
        from app.database import AsyncSessionLocal

        product_id, lot_id = await _committed_stock_setup(10)

        async with AsyncSessionLocal() as s1:
            await _lock_stock_buckets(s1, {(product_id, lot_id)})  # stesso lock dell'endpoint
            s1.add(Movement(product_id=product_id, lot_id=lot_id, type="OUT", quantity=8))
            await s1.flush()

            task = asyncio.create_task(_move(live_client, product_id, "OUT", 5, lot_id=lot_id))
            await asyncio.sleep(1.0)
            assert not task.done(), "la seconda transazione non ha atteso il lock di riga"

            await s1.commit()

        response = await asyncio.wait_for(task, timeout=15)
        _assert_insufficient(response, available=2, requested=5)

    async def test_two_concurrent_outs_only_one_succeeds(self, live_client):
        """Due scarichi da 6 in parallelo su una giacenza di 10: uno solo passa."""
        product_id, lot_id = await _committed_stock_setup(10)

        results = await asyncio.gather(
            _move(live_client, product_id, "OUT", 6, lot_id=lot_id),
            _move(live_client, product_id, "OUT", 6, lot_id=lot_id),
        )
        assert sorted(r.status_code for r in results) == [201, 409]
        loser = next(r for r in results if r.status_code == 409)
        _assert_insufficient(loser, available=4, requested=6)
        assert await _stock(live_client, product_id, lot_id) == pytest.approx(4)
