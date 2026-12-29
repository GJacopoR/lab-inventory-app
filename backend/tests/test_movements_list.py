"""D52: elenco dei movimenti dal più recente, con data, nomi e cursore `before_id`."""
from datetime import datetime

import pytest

from app.models import Movement, Supplier
from .integrity_helpers import _login, _lot, _move, _product, _uid

URL = "/api/v1/movements"


async def _list(client, **params):
    r = await client.get(URL, params=params)
    assert r.status_code == 200, r.text
    return r.json()


@pytest.mark.asyncio
class TestMovementsListOrder:
    async def test_first_page_has_the_newest_movements(self, client, admin_user, db_session):
        """Con più di 50 movimenti la prima pagina mostrava i 50 più vecchi: il carico appena
        registrato non compariva e veniva inserito due volte."""
        await _login(client)
        product = await _product(db_session)
        db_session.add_all([Movement(product_id=product.id, type="IN", quantity=1) for _ in range(55)])
        await db_session.commit()
        last = (await _move(client, product.id, "IN", 2.125)).json()

        rows = await _list(client)
        assert len(rows) == 50
        assert rows[0]["id"] == last["id"]
        assert rows[0]["quantity"] == 2.125
        ids = [r["id"] for r in rows]
        assert ids == sorted(ids, reverse=True)

    async def test_before_id_reads_the_next_page_without_duplicates(self, client, admin_user, db_session):
        await _login(client)
        product = await _product(db_session)
        created = [(await _move(client, product.id, "IN", 1)).json()["id"] for _ in range(5)]

        first = [r["id"] for r in await _list(client, product_id=product.id, limit=3)]
        # Intanto un altro telefono registra un movimento: con `skip` la riga di confine si ripeterebbe.
        await _move(client, product.id, "IN", 1)
        second = [r["id"] for r in await _list(client, product_id=product.id, limit=3, before_id=first[-1])]

        assert first + second == created[::-1]
        assert await _list(client, product_id=product.id, before_id=created[0]) == []

    async def test_before_id_must_be_positive(self, client, admin_user):
        await _login(client)
        assert (await client.get(URL, params={"before_id": 0})).status_code == 422


@pytest.mark.asyncio
class TestMovementsListFields:
    async def test_date_product_lot_and_supplier_are_in_the_row(self, client, admin_user, db_session):
        await _login(client)
        product = await _product(db_session)
        lot = await _lot(db_session, product)
        supplier = Supplier(name=f"Fornitore {_uid()}")
        db_session.add(supplier)
        await db_session.commit()
        await db_session.refresh(supplier)
        created = (await _move(client, product.id, "IN", 3, lot.id, supplier_id=supplier.id, note="Bolla 12")).json()
        bare = (await _move(client, product.id, "IN", 1)).json()

        without_lot, with_lot = await _list(client, product_id=product.id)
        assert with_lot["id"] == created["id"]
        assert with_lot["product_name"] == product.name
        assert with_lot["product_unit"] == "kg"
        assert with_lot["lot_number"] == lot.lot_number
        assert with_lot["supplier_name"] == supplier.name
        assert with_lot["note"] == "Bolla 12"
        # La stessa data della risposta di creazione, con il fuso orario.
        listed = datetime.fromisoformat(with_lot["created_at"].replace("Z", "+00:00"))
        assert listed == datetime.fromisoformat(created["created_at"].replace("Z", "+00:00"))
        assert listed.tzinfo is not None
        # Senza lotto e senza fornitore la riga c'è lo stesso.
        assert without_lot["id"] == bare["id"]
        assert without_lot["lot_number"] is None
        assert without_lot["supplier_name"] is None
