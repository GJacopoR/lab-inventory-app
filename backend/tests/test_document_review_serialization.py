"""Copertura degli endpoint documento dopo review e dopo create-lots.

Verifica che GET singolo, lista, PATCH e DELETE rispondano correttamente
dopo che un documento e' passato in stato 'reviewed' (PUT /documents/{id}/review,
payload realistico con null, campi extra originalValues/isModified e date) e
dopo create-lots (stato 'linked'). L'OCR e' simulato direttamente nel DB.

Non dipendono dal container invapp-ocr-service.
"""
import json
from typing import AsyncGenerator

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.models import Document, User

ADMIN_LOGIN = {"username": "admin", "password": "adminpass123"}


async def _login_as_admin(client: AsyncClient) -> None:
    await client.post("/api/v1/auth/login", json=ADMIN_LOGIN)


async def _create_saved_document(session, file_name: str = "regression_test.pdf") -> int:
    """Crea un documento nello stato 'saved' direttamente nel DB."""
    doc = Document(
        file_name=file_name,
        stored_filename=file_name,
        storage_path=f"uploads/{file_name}",
        mime_type="application/pdf",
        file_size=100,
        file_hash="regression_hash",
        status="saved",
    )
    session.add(doc)
    await session.commit()
    await session.refresh(doc)
    return doc.id


async def _simulate_ocr_done(session, doc_id: int) -> None:
    """Segna il documento come 'ocr_done' (simula completamento OCR)."""
    result = await session.execute(select(Document).where(Document.id == doc_id))
    doc = result.scalar_one()
    doc.raw_text = "testo ocr regressione"
    doc.ocr_header_json = json.dumps({"documentNumber": "REG-001"})
    doc.ocr_items_json = json.dumps([{"productName": "Prodotto REG", "quantity": 5, "unit": "kg"}])
    doc.ocr_engine = "paddleocr"
    doc.ocr_processing_ms = 100
    doc.status = "ocr_done"
    await session.commit()


async def _save_review(client: AsyncClient, doc_id: int, version: int = 0) -> None:
    """Esegue PUT /documents/{id}/review con payload realistico."""
    payload = {
        "header": {
            "documentNumber": "REG-001",
            "documentDate": "2027-12-01",
            "supplierName": "Fornitore Test",
            "notes": None,
            "needsReview": False,
            "originalValues": {"documentNumber": "REG-001"},
            "isModified": False,
        },
        "items": [
            {
                "productName": "Prodotto REG",
                "quantity": 5,
                "unit": "kg",
                "lotCode": "LOT-REG-001",
                "expiryDate": "2027-12-31",
                "notes": "",
                "confidence": "high",
                "needsReview": False,
                "originalValues": {},
                "isModified": True,
            }
        ],
        "version": version,
    }
    resp = await client.put(f"/api/v1/documents/{doc_id}/review", json=payload)
    assert resp.status_code == 200, f"PUT /review fallito: {resp.status_code} {resp.text[:200]}"
    data = resp.json()
    assert data["has_review"] is True
    assert data["review_version"] == version + 1


@pytest.mark.asyncio
async def test_get_document_after_review(client: AsyncClient, admin_user: User, db_session: AsyncGenerator):
    """GET /documents/{id} dopo PUT /review deve restituire 200."""
    await _login_as_admin(client)
    doc_id = await _create_saved_document(db_session, "reg_get_single.pdf")
    await _simulate_ocr_done(db_session, doc_id)
    await _save_review(client, doc_id)

    resp = await client.get(f"/api/v1/documents/{doc_id}")
    assert resp.status_code == 200, f"GET dopo review fallito: {resp.status_code}"
    data = resp.json()
    assert data["id"] == doc_id
    assert data["status"] == "reviewed"
    assert data["has_review"] is True
    assert data["review_version"] == 1


@pytest.mark.asyncio
async def test_list_documents_after_review(client: AsyncClient, admin_user: User, db_session: AsyncGenerator):
    """GET /documents (lista) dopo PUT /review deve restituire 200."""
    await _login_as_admin(client)
    doc_id = await _create_saved_document(db_session, "reg_list.pdf")
    await _simulate_ocr_done(db_session, doc_id)
    await _save_review(client, doc_id)

    resp = await client.get("/api/v1/documents")
    assert resp.status_code == 200, f"GET lista dopo review fallito: {resp.status_code}"
    # La lista e' paginata: verifichiamo solo che l'endpoint risponda 200
    # e che i documenti abbiano i campi attesi.
    data = resp.json()
    assert isinstance(data, list)
    if data:
        assert "id" in data[0]
        assert "status" in data[0]
        assert "has_review" not in data[0]  # DocumentListItem non espone has_review


@pytest.mark.asyncio
async def test_patch_document_after_review(client: AsyncClient, admin_user: User, db_session: AsyncGenerator):
    """PATCH /documents/{id} dopo PUT /review deve restituire 200."""
    await _login_as_admin(client)
    doc_id = await _create_saved_document(db_session, "reg_patch.pdf")
    await _simulate_ocr_done(db_session, doc_id)
    await _save_review(client, doc_id)

    resp = await client.patch(f"/api/v1/documents/{doc_id}", json={"file_name": "reg_patch_renamed.pdf"})
    assert resp.status_code == 200, f"PATCH dopo review fallito: {resp.status_code} {resp.text[:200]}"
    data = resp.json()
    assert data["file_name"] == "reg_patch_renamed.pdf"


@pytest.mark.asyncio
async def test_delete_document_after_review(client: AsyncClient, admin_user: User, db_session: AsyncGenerator):
    """DELETE /documents/{id} dopo PUT /review deve restituire 200/204."""
    await _login_as_admin(client)
    doc_id = await _create_saved_document(db_session, "reg_delete.pdf")
    await _simulate_ocr_done(db_session, doc_id)
    await _save_review(client, doc_id)

    resp = await client.delete(f"/api/v1/documents/{doc_id}")
    assert resp.status_code in (200, 204), f"DELETE dopo review fallito: {resp.status_code}"


@pytest.mark.asyncio
async def test_get_document_after_create_lots(client: AsyncClient, admin_user: User, db_session: AsyncGenerator):
    """GET /documents/{id} dopo POST /create-lots (stato 'linked') deve restituire 200."""
    await _login_as_admin(client)
    doc_id = await _create_saved_document(db_session, "reg_create_lots.pdf")
    await _simulate_ocr_done(db_session, doc_id)
    await _save_review(client, doc_id)

    # Crea lotti (documento passa in stato 'linked')
    lots_payload = {
        "items": [
            {
                "lineIndex": 0, "noExpiry": True,
                "newProduct": {"name": "Prodotto REG", "unit": "kg"},
                "lotNumber": "LOT-REG-001",
                "quantity": 5,
                "unit": "kg",
            }
        ]
    }
    lots_resp = await client.post(f"/api/v1/documents/{doc_id}/create-lots", json=lots_payload)
    assert lots_resp.status_code in (200, 201), f"create-lots fallito: {lots_resp.status_code} {lots_resp.text[:200]}"

    resp = await client.get(f"/api/v1/documents/{doc_id}")
    assert resp.status_code == 200, f"GET dopo create-lots fallito: {resp.status_code}"
    data = resp.json()
    assert data["status"] == "linked"
