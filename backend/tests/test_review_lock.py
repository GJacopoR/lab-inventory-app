"""D04: review bloccata su documenti linked/processing (PR-4)."""
import json

import pytest
from sqlalchemy import select

from app.models import Movement
from .integrity_helpers import (
    REVIEW_BODY, _assert_insufficient, _document, _login, _lot, _move, _product, _stock, _uid,
)


@pytest.mark.asyncio
class TestReviewBlockedAfterLink:
    @pytest.mark.parametrize("blocked_status", ["linked", "processing"])
    async def test_review_rejected_and_data_unchanged(self, client, admin_user, db_session, blocked_status):
        await _login(client)
        doc = await _document(db_session, blocked_status, review_version=3)

        r = await client.put(f"/api/v1/documents/{doc.id}/review", json={**REVIEW_BODY, "version": 3})

        assert r.status_code == 409, r.text
        assert "Review non modificabile" in r.json()["detail"]
        await db_session.refresh(doc)
        assert doc.status == blocked_status
        assert doc.review_version == 3
        assert json.loads(doc.reviewed_header_json) == {"documentNumber": "DDT-1"}

    async def test_linked_document_cannot_be_reloaded(self, client, admin_user, db_session):
        """Flusso D04 completo: create-lots, review bloccata, create-lots resta idempotente."""
        await _login(client)
        product = await _product(db_session)
        doc = await _document(db_session, "reviewed")
        payload = {"items": [{"lineIndex": 0, "noExpiry": True, "productId": product.id, "lotNumber": f"D04-{_uid()}",
                              "quantity": 10, "unit": "kg"}]}

        first = await client.post(f"/api/v1/documents/{doc.id}/create-lots", json=payload)
        assert first.status_code == 201, first.text

        # Prima del fix: la review riportava il documento a "reviewed" e un secondo
        # create-lots con un lotto diverso creava un secondo carico.
        blocked = await client.put(
            f"/api/v1/documents/{doc.id}/review", json={**REVIEW_BODY, "version": doc.review_version}
        )
        assert blocked.status_code == 409

        other = {"items": [{**payload["items"][0], "lotNumber": f"D04-ALTRO-{_uid()}"}]}
        again = await client.post(f"/api/v1/documents/{doc.id}/create-lots", json=other)
        assert again.status_code == 200, again.text  # idempotente: restituisce i lotti esistenti

        movements = (await db_session.execute(select(Movement).where(Movement.document_id == doc.id))).scalars().all()
        assert len(movements) == 1
        assert await _stock(client, product.id, movements[0].lot_id) == pytest.approx(10)

    async def test_patch_cannot_change_status(self, client, admin_user, db_session):
        await _login(client)
        doc = await _document(db_session, "linked")

        r_invalid = await client.patch(f"/api/v1/documents/{doc.id}", json={"status": "reviewed"})
        assert r_invalid.status_code == 400  # stato non ammesso dal CRUD generico

        r_ignored = await client.patch(f"/api/v1/documents/{doc.id}", json={"status": "saved"})
        assert r_ignored.status_code == 200
        await db_session.refresh(doc)
        assert doc.status == "linked"  # "status" è un campo protetto: ignorato
