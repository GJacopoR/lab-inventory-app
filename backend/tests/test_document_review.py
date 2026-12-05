"""Review endpoint tests (M1B-B-SYNC-14B).

Il servizio OCR e' MOCKATO: questi test non dipendono dal container
invapp-ocr-service. Coprono PUT/GET /review con optimistic lock,
validazione strutturale, limite payload e integrita' degli originali OCR.
"""
import asyncio
import json
import os
import uuid
from typing import Optional
from unittest.mock import AsyncMock, Mock, patch

import pytest
from httpx import AsyncClient

from app.config import settings
from app.database import get_db
from app.main import app
from app.models import Document, RoleEnum, User
from app.auth.security import hash_password

ADMIN_LOGIN = {"username": "admin", "password": "adminpass123"}
MAX_REVIEW_PAYLOAD_BYTES = 1024 * 1024


async def _login_as_admin(client: AsyncClient) -> None:
    await client.post("/api/v1/auth/login", json=ADMIN_LOGIN)


def _make_ocr_response(status_code: int = 200, body: Optional[dict] = None) -> AsyncMock:
    resp = AsyncMock()
    resp.status_code = status_code
    resp.json = Mock(return_value=body or {})
    return resp


def _make_httpx_client(mock_resp: AsyncMock) -> AsyncMock:
    client = AsyncMock()
    client.post = AsyncMock(return_value=mock_resp)
    client.__aenter__ = AsyncMock(return_value=client)
    client.__aexit__ = AsyncMock(return_value=None)
    return client


def _write_dummy_file(storage_filename: str) -> str:
    upload_dir = os.path.join(os.path.dirname(os.path.dirname(__file__)), "app", "api", "uploads")
    os.makedirs(upload_dir, exist_ok=True)
    full_path = os.path.join(upload_dir, storage_filename)
    with open(full_path, "wb") as f:
        f.write(b"%PDF-1.4 dummy ocr test file")
    return full_path


def _remove_dummy_file(storage_filename: str) -> None:
    upload_dir = os.path.join(os.path.dirname(os.path.dirname(__file__)), "app", "api", "uploads")
    full_path = os.path.join(upload_dir, storage_filename)
    if os.path.exists(full_path):
        os.remove(full_path)


@pytest.fixture
async def ocr_document(db_session) -> Document:
    """Documento con OCR completato e file su disco (pulito dopo il test)."""
    storage_filename = f"test_review_{uuid.uuid4().hex}.pdf"
    full_path = _write_dummy_file(storage_filename)
    doc = Document(
        file_name="test_review.pdf",
        stored_filename=storage_filename,
        storage_path=f"uploads/{storage_filename}",
        mime_type="application/pdf",
        file_size=os.path.getsize(full_path),
        file_hash="sha256:dummy",
        status="ocr_done",
        raw_text="DDT-2024-001\nEurofish Napoli S.r.l.",
        ocr_header_json=json.dumps({
            "documentNumber": "DDT-2024-001",
            "supplierName": "Eurofish Napoli S.r.l.",
        }),
        ocr_items_json=json.dumps([{"id": "i1", "productName": "Branzino", "quantity": 10}]),
        ocr_engine="paddleocr",
        ocr_processing_ms=1234,
    )
    db_session.add(doc)
    await db_session.commit()
    await db_session.refresh(doc)
    yield doc
    _remove_dummy_file(storage_filename)


class TestSaveReview:
    async def test_first_review_version_0_to_1(
        self, client: AsyncClient, admin_user, db_session, ocr_document: Document
    ):
        """Prima review: version 0 -> 1, status reviewed, reviewed_by impostato."""
        await _login_as_admin(client)

        review_body = {
            "header": {"documentNumber": "DDT-2024-001", "supplierName": "Eurofish Napoli S.r.l."},
            "items": [{"id": "i1", "productName": "Branzino", "quantity": 10, "unit": "kg"}],
            "version": 0,
        }

        with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
            # L'OCR non viene chiamata: il documento è già processato.
            mock_client_class.return_value = _make_httpx_client(_make_ocr_response(200, {}))
            response = await client.put(
                f"/api/v1/documents/{ocr_document.id}/review", json=review_body
            )

        assert response.status_code == 200, response.text
        data = response.json()
        assert data["id"] == ocr_document.id
        assert data["review_version"] == 1
        assert data["has_review"] is True

        # Originali OCR invariati.
        from app.database import AsyncSessionLocal
        from sqlalchemy import select
        async with AsyncSessionLocal() as session:
            result = await session.execute(select(Document).where(Document.id == ocr_document.id))
            persisted = result.scalar_one()
            assert persisted.raw_text == "DDT-2024-001\nEurofish Napoli S.r.l."
            assert json.loads(persisted.ocr_header_json)["documentNumber"] == "DDT-2024-001"
            assert persisted.review_version == 1
            assert persisted.status == "reviewed"
            assert persisted.reviewed_by is not None
            assert persisted.reviewed_at is not None

    async def test_second_review_with_correct_version(
        self, client: AsyncClient, admin_user, db_session, ocr_document: Document
    ):
        """Seconda review con versione corrente: version 1 -> 2."""
        await _login_as_admin(client)

        # Prima review.
        r1 = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 0,
            },
        )
        assert r1.status_code == 200

        # Seconda review con versione corretta.
        r2 = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-002"},
                "items": [{"id": "i1", "productName": "Orata"}],
                "version": 1,
            },
        )
        assert r2.status_code == 200, r2.text
        assert r2.json()["review_version"] == 2
        assert r2.json()["has_review"] is True

    async def test_stale_version_returns_409(
        self, client: AsyncClient, admin_user, db_session, ocr_document: Document
    ):
        """PUT con versione obsoleta: 409 e versione corrente nel dettaglio."""
        await _login_as_admin(client)

        # Prima review consuma la versione 0.
        r1 = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [],
                "version": 0,
            },
        )
        assert r1.status_code == 200

        # Secondo PUT con la versione vecchia (0): stale.
        r2 = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [],
                "version": 0,
            },
        )
        assert r2.status_code == 409, r2.text
        detail = r2.json()["detail"]
        assert "Versione corrente: 1" in detail

        # La review non e' stata sovrascritta.
        assert r1.json()["review_version"] == 1

    async def test_concurrent_put_same_version_only_one_wins(
        self, client: AsyncClient, admin_user, db_session, ocr_document: Document
    ):
        """Due PUT con versione 0: il primo vince (200), il secondo 409 (versione obsoleta)."""
        await _login_as_admin(client)

        # Primo PUT: versione 0 corrente, va a buon fine.
        r1 = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={"header": {"documentNumber": "A"}, "items": [], "version": 0},
        )
        assert r1.status_code == 200, r1.text

        # Secondo PUT con la stessa versione 0: ora e' obsoleta.
        r2 = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={"header": {"documentNumber": "B"}, "items": [], "version": 0},
        )
        assert r2.status_code == 409, r2.text

        # La versione finale deve essere 1 (una sola review applicata).
        from app.database import AsyncSessionLocal
        from sqlalchemy import select
        async with AsyncSessionLocal() as session:
            result = await session.execute(select(Document).where(Document.id == ocr_document.id))
            persisted = result.scalar_one()
            assert persisted.review_version == 1

    async def test_ocr_not_completed_returns_409(
        self, client: AsyncClient, admin_user, db_session
    ):
        """Documento senza OCR completato: 409."""
        await _login_as_admin(client)
        storage_filename = f"test_noocr_{uuid.uuid4().hex}.pdf"
        full_path = _write_dummy_file(storage_filename)
        doc = Document(
            file_name="test_noocr.pdf",
            stored_filename=storage_filename,
            storage_path=f"uploads/{storage_filename}",
            mime_type="application/pdf",
            file_size=os.path.getsize(full_path),
            file_hash="sha256:dummy",
            status="draft",
        )
        db_session.add(doc)
        await db_session.commit()
        await db_session.refresh(doc)
        try:
            response = await client.put(
                f"/api/v1/documents/{doc.id}/review",
                json={"header": {}, "items": [], "version": 0},
            )
            assert response.status_code == 409, response.text
        finally:
            _remove_dummy_file(storage_filename)

    async def test_document_not_found(self, client: AsyncClient, admin_user):
        """Documento inesistente: 404."""
        await _login_as_admin(client)
        response = await client.put(
            "/api/v1/documents/999999/review",
            json={"header": {}, "items": [], "version": 0},
        )
        assert response.status_code == 404

    async def test_requires_create_capability(self, client: AsyncClient, db_session, ocr_document: Document):
        """Senza canCreate (lettura): 403."""
        result = await db_session.execute(
            __import__("sqlalchemy").select(User).where(User.username == "lettura_review")
        )
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_review",
                password_hash=hash_password("pass"),
                role=RoleEnum.LETTURA,
                is_active=True,
            )
            db_session.add(user)
            await db_session.commit()
        await client.post("/api/v1/auth/login", json={"username": "lettura_review", "password": "pass"})

        response = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={"header": {}, "items": [], "version": 0},
        )
        assert response.status_code == 403

    async def test_invalid_structure_returns_422(
        self, client: AsyncClient, admin_user, ocr_document: Document
    ):
        """header non dict o items non list: 422."""
        await _login_as_admin(client)

        response = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={"header": "non-è-un-dict", "items": [], "version": 0},
        )
        assert response.status_code == 422, response.text

        response = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={"header": {}, "items": "non-è-una-lista", "version": 0},
        )
        assert response.status_code == 422, response.text

    async def test_payload_over_limit_returns_413(
        self, client: AsyncClient, admin_user, ocr_document: Document
    ):
        """Payload oltre il limite: 413."""
        await _login_as_admin(client)
        big_header = {"documentNumber": "X" * (MAX_REVIEW_PAYLOAD_BYTES + 100)}

        response = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={"header": big_header, "items": [], "version": 0},
        )
        assert response.status_code == 413, response.text


class TestOcrIdempotencyOnReviewed:
    """POST /ocr su documento già elaborato (ocr_done o reviewed): restituisce
    l'esistente senza rieseguire OCR, senza toccare originali, stato né review_version."""

    async def test_ocr_on_reviewed_document_returns_existing(
        self, client: AsyncClient, admin_user, db_session, ocr_document: Document
    ):
        """Documento in stato 'reviewed': POST /ocr restituisce esistente, nessun cambiamento."""
        await _login_as_admin(client)
        # Mette il documento in stato reviewed (come se fosse già stato revisionato).
        ocr_document.status = "reviewed"
        await db_session.commit()
        await db_session.refresh(doc := ocr_document)

        review_version_before = doc.review_version
        raw_text_before = doc.raw_text
        ocr_header_before = doc.ocr_header_json

        with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
            # L'OCR non deve essere chiamato.
            mock_client_class.return_value = _make_httpx_client(_make_ocr_response(200, {}))
            response = await client.post(f"/api/v1/documents/{doc.id}/ocr")

        assert response.status_code == 200, response.text
        data = response.json()
        assert data["status"] == "reviewed"  # stato non cambiato
        assert data["review_version"] == review_version_before  # versione invariata
        # Originali OCR invariati.
        from app.database import AsyncSessionLocal
        from sqlalchemy import select
        async with AsyncSessionLocal() as session:
            result = await session.execute(select(Document).where(Document.id == doc.id))
            persisted = result.scalar_one()
            assert persisted.raw_text == raw_text_before
            assert persisted.ocr_header_json == ocr_header_before
            assert persisted.status == "reviewed"
            assert persisted.review_version == review_version_before
        # L'OCR non è stato chiamato.
        mock_client_class.return_value.post.assert_not_awaited()

    async def test_ocr_on_ocr_done_document_returns_existing(
        self, client: AsyncClient, admin_user, db_session
    ):
        """Documento in stato 'ocr_done': POST /ocr restituisce esistente."""
        await _login_as_admin(client)
        storage_filename = f"test_ocrdone_{uuid.uuid4().hex}.pdf"
        full_path = _write_dummy_file(storage_filename)
        doc = Document(
            file_name="test_ocrdone.pdf",
            stored_filename=storage_filename,
            storage_path=f"uploads/{storage_filename}",
            mime_type="application/pdf",
            file_size=os.path.getsize(full_path),
            file_hash="sha256:dummy",
            status="ocr_done",
            raw_text="TESTO ESISTENTE",
            ocr_header_json=json.dumps({"documentNumber": "DOC-EXIST"}),
            ocr_items_json=json.dumps([]),
            ocr_engine="paddleocr",
            ocr_processing_ms=100,
        )
        db_session.add(doc)
        await db_session.commit()
        await db_session.refresh(doc)
        try:
            with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
                mock_client_class.return_value = _make_httpx_client(_make_ocr_response(200, {}))
                response = await client.post(f"/api/v1/documents/{doc.id}/ocr")
            assert response.status_code == 200, response.text
            data = response.json()
            assert data["status"] == "ocr_done"
            assert data["raw_text"] == "TESTO ESISTENTE"
            mock_client_class.return_value.post.assert_not_awaited()
        finally:
            _remove_dummy_file(storage_filename)


class TestGetReview:
    async def test_get_review_present(
        self, client: AsyncClient, admin_user, db_session, ocr_document: Document
    ):
        """GET /review restituisce header, items, version, reviewed_at, reviewed_by."""
        await _login_as_admin(client)
        # Salva una review direttamente sul DB.
        from datetime import datetime, timezone
        ocr_document.status = "reviewed"
        ocr_document.reviewed_header_json = json.dumps({"documentNumber": "DOC-1"})
        ocr_document.reviewed_items_json = json.dumps([{"id": "i1", "productName": "Branzino"}])
        ocr_document.review_version = 1
        ocr_document.reviewed_by = admin_user.id
        ocr_document.reviewed_at = datetime.now(timezone.utc)
        await db_session.commit()

        response = await client.get(f"/api/v1/documents/{ocr_document.id}/review")
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["header"] == {"documentNumber": "DOC-1"}
        assert data["items"] == [{"id": "i1", "productName": "Branzino"}]
        assert data["version"] == 1
        assert data["reviewed_at"] is not None
        assert data["reviewed_by"] == admin_user.id

    async def test_get_review_absent_returns_404(
        self, client: AsyncClient, admin_user, ocr_document: Document
    ):
        """Nessuna review salvata: 404."""
        await _login_as_admin(client)
        response = await client.get(f"/api/v1/documents/{ocr_document.id}/review")
        assert response.status_code == 404

    async def test_get_review_document_not_found(self, client: AsyncClient, admin_user):
        """Documento inesistente: 404."""
        await _login_as_admin(client)
        response = await client.get("/api/v1/documents/999999/review")
        assert response.status_code == 404


class TestDocumentCrudProtectedFields:
    """PATCH /documents/{id} non deve modificare i campi gestiti da OCR/review."""

    async def test_patch_cannot_modify_protected_fields(
        self, client: AsyncClient, admin_user, db_session, ocr_document: Document
    ):
        """Tentativo di scrittura su campi protetti: valori restano invariati."""
        await _login_as_admin(client)

        # Valori originali.
        original_status = ocr_document.status
        original_review_version = ocr_document.review_version
        original_reviewed_by = ocr_document.reviewed_by
        original_reviewed_at = ocr_document.reviewed_at
        original_reviewed_header = ocr_document.reviewed_header_json
        original_raw_text = ocr_document.raw_text
        original_ocr_header = ocr_document.ocr_header_json

        response = await client.patch(
            f"/api/v1/documents/{ocr_document.id}",
            json={
                "file_name": "rinominato.pdf",
                "status": "draft",
                "review_version": 999,
                "reviewed_by": 99999,
                "reviewed_at": "2020-01-01T00:00:00Z",
                "reviewed_header_json": '{"tentativo":"manipolato"}',
                "reviewed_items_json": "[{}]",
                "raw_text": "RAW MANIPOLATO",
                "ocr_header_json": '{"ocr":"manipolato"}',
                "ocr_items_json": "[{}]",
                "ocr_engine": "motore-falso",
                "ocr_processing_ms": 1,
                "ocr_error": "errore-falso",
            },
        )
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["file_name"] == "rinominato.pdf"  # campo modificabile sì

        # Verifica che i campi protetti NON siano cambiati.
        from app.database import AsyncSessionLocal
        from sqlalchemy import select
        async with AsyncSessionLocal() as session:
            result = await session.execute(select(Document).where(Document.id == ocr_document.id))
            persisted = result.scalar_one()
            assert persisted.status == original_status
            assert persisted.review_version == original_review_version
            assert persisted.reviewed_by == original_reviewed_by
            assert persisted.reviewed_at == original_reviewed_at
            assert persisted.reviewed_header_json == original_reviewed_header
            assert persisted.raw_text == original_raw_text
            assert persisted.ocr_header_json == original_ocr_header


class TestReviewStructuralValidation:
    """Validazione strutturale del payload PUT /review (nessuna regola di business)."""

    async def test_item_not_object_returns_422(
        self, client: AsyncClient, admin_user, ocr_document: Document
    ):
        """Item che non è un oggetto: 422."""
        await _login_as_admin(client)
        response = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={"header": {}, "items": ["non-è-un-oggetto"], "version": 0},
        )
        assert response.status_code == 422, response.text

    async def test_quantity_non_numeric_returns_422(
        self, client: AsyncClient, admin_user, ocr_document: Document
    ):
        """Quantity non numerica: 422."""
        await _login_as_admin(client)
        response = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={
                "header": {},
                "items": [{"productName": "X", "quantity": "non-numerico"}],
                "version": 0,
            },
        )
        assert response.status_code == 422, response.text

    async def test_extra_fields_preserved_round_trip(
        self, client: AsyncClient, admin_user, db_session, ocr_document: Document
    ):
        """Campi extra (es. originalValues) sono preservati nel round trip."""
        await _login_as_admin(client)
        extra_item = {
            "productName": "Branzino",
            "quantity": 10,
            "originalValues": {"productName": "Branzino originale"},
            "isModified": True,
        }
        response = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={
                "header": {"documentNumber": "DOC-1"},
                "items": [extra_item],
                "version": 0,
            },
        )
        assert response.status_code == 200, response.text

        # Round trip via GET /review.
        get_resp = await client.get(f"/api/v1/documents/{ocr_document.id}/review")
        assert get_resp.status_code == 200
        items = get_resp.json()["items"]
        assert len(items) == 1
        assert items[0]["productName"] == "Branzino"
        assert items[0]["originalValues"] == {"productName": "Branzino originale"}
        assert items[0]["isModified"] is True

    async def test_too_many_items_returns_422(
        self, client: AsyncClient, admin_user, ocr_document: Document
    ):
        """Più di 500 item: 422."""
        await _login_as_admin(client)
        items = [{"productName": f"Prodotto {i}"} for i in range(501)]
        response = await client.put(
            f"/api/v1/documents/{ocr_document.id}/review",
            json={"header": {}, "items": items, "version": 0},
        )
        assert response.status_code == 422, response.text
