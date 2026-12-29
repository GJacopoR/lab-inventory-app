"""D70: un movimento si registra nell'unità vista a schermo e su un lotto del suo prodotto, o non si registra.

I test di concorrenza usano `live_client`: una sessione e una connessione per richiesta, come in produzione.
"""
import asyncio

import pytest
from sqlalchemy import func, select, update

from app.models import Lot, Movement, Product
from .integrity_helpers import _login, _lot, _move, _product, _stock
from .test_stock_integrity import _committed_stock_setup, live_client  # noqa: F401


async def _set_unit(client, product_id: int, unit: str):
    return await client.patch(f"/api/v1/products/{product_id}", json={"default_unit": unit})


async def _count() -> int:
    """Movimenti salvati, letti da una sessione a parte (solo quelli confermati)."""
    from app.database import AsyncSessionLocal

    async with AsyncSessionLocal() as s:
        return (await s.execute(select(func.count(Movement.id)))).scalar_one()


class TestUnitSeen:
    @pytest.mark.parametrize("stored,seen", [("kg", "kg"), ("kg", " KG. "), ("Chilogrammi", "kg"), ("casse", "Casse")])
    async def test_same_unit_written_differently_is_accepted(self, client, admin_user, db_session, stored, seen):
        await _login(client)
        p = await _product(db_session)
        p.default_unit = stored
        await db_session.commit()
        for type_ in ("IN", "OUT"):
            r = await _move(client, p.id, type_, 5, unit=seen)
            assert r.status_code == 201, r.text
            assert r.json()["quantity"] == 5 and "unit" not in r.json()

    @pytest.mark.parametrize("type_", ["IN", "OUT"])
    async def test_other_unit_is_refused_and_never_converted(self, client, admin_user, db_session, type_):
        await _login(client)
        p = await _product(db_session)
        assert (await _set_unit(client, p.id, "g")).status_code == 200
        r = await _move(client, p.id, type_, 5, unit="kg")
        assert r.status_code == 409, r.text
        assert r.json()["detail"] == {
            "code": "product_unit_changed",
            "message": "L'unità di questo prodotto è cambiata da kg a g mentre la finestra era aperta: "
                       "controlla la quantità e salva di nuovo.",
        }
        assert await _count() == 0
        # Corretta la quantità, con l'unità nuova si salva.
        assert (await _move(client, p.id, "IN", 5000, unit="g")).status_code == 201
        assert await _stock(client, p.id) == 5000

    async def test_without_unit_nothing_changes_for_older_phones(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        assert (await _set_unit(client, p.id, "g")).status_code == 200
        assert (await _move(client, p.id, "IN", 5)).status_code == 201
        assert (await _move(client, p.id, "OUT", 2, unit=None)).status_code == 201
        assert await _stock(client, p.id) == 3


class TestLotOfProduct:
    @pytest.mark.parametrize("type_", ["IN", "OUT"])
    async def test_lot_of_another_product_is_refused(self, client, admin_user, db_session, type_):
        await _login(client)
        farina, sale = await _product(db_session), await _product(db_session)
        lot = await _lot(db_session, sale)
        assert (await _move(client, sale.id, "IN", 10, lot_id=lot.id)).status_code == 201
        r = await _move(client, farina.id, type_, 1, lot_id=lot.id)
        assert r.status_code == 422, r.text
        assert r.json()["detail"] == {
            "code": "lot_not_of_product",
            "message": "Questo lotto è di un altro prodotto: scegli un lotto del prodotto indicato.",
        }
        rows = (await client.get("/api/v1/movements/stock")).json()
        assert [(row["product_id"], row["lot_id"], row["quantity"]) for row in rows] == [(sale.id, lot.id, 10)]


class TestConcurrency:
    async def _new_product(self) -> int:
        from app.database import AsyncSessionLocal

        async with AsyncSessionLocal() as s:
            return (await _product(s)).id

    async def _queued(self, product_id: int, *requests):
        """Le richieste arrivano in quest'ordine mentre un'altra sessione tiene il prodotto; poi si libera."""
        from app.database import AsyncSessionLocal

        async with AsyncSessionLocal() as other:
            await other.execute(select(Product.id).where(Product.id == product_id).with_for_update())
            tasks = []
            for request in requests:
                tasks.append(asyncio.create_task(request))
                await asyncio.sleep(0.5)
            assert not any(task.done() for task in tasks)
            await other.commit()
        return await asyncio.wait_for(asyncio.gather(*tasks), 15)

    @pytest.mark.parametrize("type_", ["IN", "OUT"])
    async def test_unit_changed_just_before_the_movement(self, live_client, type_):  # noqa: F811
        product_id = await self._new_product()
        changed, moved = await self._queued(
            product_id, _set_unit(live_client, product_id, "g"), _move(live_client, product_id, type_, 5, unit="kg"))
        assert changed.status_code == 200, changed.text
        assert moved.status_code == 409 and moved.json()["detail"]["code"] == "product_unit_changed", moved.text
        assert await _count() == 0

    async def test_movement_just_before_the_unit_change(self, live_client):  # noqa: F811
        product_id = await self._new_product()
        moved, changed = await self._queued(
            product_id, _move(live_client, product_id, "IN", 5, unit="kg"), _set_unit(live_client, product_id, "g"))
        assert moved.status_code == 201, moved.text
        assert changed.status_code == 409 and changed.json()["detail"]["code"] == "product_unit_locked", changed.text
        assert (await live_client.get(f"/api/v1/products/{product_id}")).json()["default_unit"] == "kg"

    @pytest.mark.parametrize("with_lot", [True, False])
    async def test_two_unloads_together_do_not_deadlock(self, live_client, with_lot):  # noqa: F811
        """Entrambi in attesa sullo stesso prodotto: passano uno dopo l'altro, nessuno finisce in errore."""
        product_id, lot_id = await _committed_stock_setup(10)
        if not with_lot:
            lot_id = None
            assert (await _move(live_client, product_id, "IN", 10)).status_code == 201
        results = await self._queued(
            product_id, *[_move(live_client, product_id, "OUT", 4, lot_id=lot_id, unit="kg") for _ in range(2)])
        assert [r.status_code for r in results] == [201, 201], [r.text for r in results]
        assert await _stock(live_client, product_id, lot_id) == 2

    async def test_lot_moved_to_another_product_meanwhile_is_seen(self, live_client):  # noqa: F811
        from app.database import AsyncSessionLocal

        other_product = await self._new_product()
        product_id = await self._new_product()
        async with AsyncSessionLocal() as s:
            lot_id = (await _lot(s, await s.get(Product, product_id))).id
        async with AsyncSessionLocal() as other:
            await other.execute(update(Lot).where(Lot.id == lot_id).values(product_id=other_product))
            task = asyncio.create_task(_move(live_client, product_id, "IN", 1, lot_id=lot_id, unit="kg"))
            await asyncio.sleep(0.5)
            assert not task.done()
            await other.commit()
        r = await asyncio.wait_for(task, 15)
        assert r.status_code == 422 and r.json()["detail"]["code"] == "lot_not_of_product", r.text
        assert await _count() == 0
