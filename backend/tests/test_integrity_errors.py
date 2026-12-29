"""D09: IntegrityError e riferimenti inesistenti senza 500 (PR-4)."""
import json

import pytest
from .integrity_helpers import (
    REVIEW_BODY, _assert_insufficient, _document, _login, _lot, _move, _product, _stock, _uid,
)


@pytest.mark.asyncio
class TestIntegrityErrors:
    async def test_movement_with_missing_document_is_400(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        r = await _move(client, p.id, "IN", 1, document_id=2_000_000_000)
        assert r.status_code == 400
        assert r.json()["detail"] == "Documento di riferimento non esistente"

    async def test_patch_movement_with_missing_document_is_409(self, client, admin_user, db_session):
        """Il documento di un movimento non si cambia più, esistente o no (D67)."""
        await _login(client)
        p = await _product(db_session)
        mov = (await _move(client, p.id, "IN", 1)).json()
        r = await client.patch(f"/api/v1/movements/{mov['id']}", json={"document_id": 2_000_000_000})
        assert r.status_code == 409 and r.json()["detail"]["code"] == "movement_immutable"

    @pytest.mark.parametrize("dependency", ["lot", "movement"])
    async def test_delete_product_in_use_is_409(self, client, admin_user, db_session, dependency):
        await _login(client)
        p = await _product(db_session)
        if dependency == "lot":
            await _lot(db_session, p)
        else:
            await _move(client, p.id, "IN", 1)
        r = await client.delete(f"/api/v1/products/{p.id}")
        assert r.status_code == 409, r.text
        assert r.json()["detail"]["code"] == "product_in_use"
        assert (await client.get(f"/api/v1/products/{p.id}")).status_code == 200

    async def test_delete_unused_product_still_works(self, client, admin_user, db_session):
        await _login(client)
        p = await _product(db_session)
        assert (await client.delete(f"/api/v1/products/{p.id}")).status_code == 204

    async def test_unhandled_integrity_error_is_409_without_sql(self, client, admin_user, db_session):
        """Handler globale: un vincolo violato al commit (nome NULL) dà 409 senza SQL."""
        await _login(client)
        supplier = (await client.post("/api/v1/suppliers", json={"name": "Molino"})).json()
        r = await client.patch(f"/api/v1/suppliers/{supplier['id']}", json={"name": None})
        assert r.status_code == 409, r.text
        detail = r.json()["detail"]
        assert detail["code"] == "integrity_conflict"
        text = json.dumps(r.json()).lower()
        for leak in ("sql", "insert", "update", "null value", "suppliers", "violates", "constraint"):
            assert leak not in text
        await db_session.rollback()
