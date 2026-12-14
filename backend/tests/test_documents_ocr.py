"""OCR endpoint tests (M1B-B-SYNC-14A).

Il servizio OCR e' MOCKATO: questi test non dipendono dal container
invapp-ocr-service. Coprono successo, documento inesistente, OCR down,
timeout, risposta 400 dal servizio OCR, idempotenza e recupero risultato.
"""
import json
import os
import shutil
import uuid
from typing import Optional
from unittest.mock import AsyncMock, Mock, patch

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.config import settings
from app.database import get_db
from app.main import app
from app.models import Document, RoleEnum, User
from app.auth.security import hash_password
from app.storage import ensure_upload_dir

OCR_SERVICE_URL = settings.ocr_service_url


def _ocr_service_reachable() -> bool:
    """Verifica (senza leggere segreti) se il servizio OCR configurato risponde a /health."""
    try:
        with httpx.Client(timeout=3.0) as c:
            r = c.get(f"{settings.ocr_service_url}/health")
            return r.status_code == 200
    except Exception:
        return False


def _copy_real_test_image() -> Optional[str]:
    """Copia un'immagine di test non sensibile nello storage upload, se disponibile."""
    src = "/Users/Jacopo/AIWA/invapp-ocr-service/test-invoice.jpg"
    if not os.path.exists(src):
        return None
    upload_dir = ensure_upload_dir()
    os.makedirs(upload_dir, exist_ok=True)
    dst = os.path.join(upload_dir, "test_ocr_integration.jpg")
    shutil.copy(src, dst)
    return dst

ADMIN_LOGIN = {"username": "admin", "password": "adminpass123"}


async def _login_as_admin(client: AsyncClient) -> None:
    await client.post("/api/v1/auth/login", json=ADMIN_LOGIN)


def _make_ocr_response(status_code: int = 200, body: Optional[dict] = None) -> AsyncMock:
    from unittest.mock import Mock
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
    """Scrive un file dummy nello storage upload e restituisce il path completo."""
    upload_dir = ensure_upload_dir()
    os.makedirs(upload_dir, exist_ok=True)
    full_path = os.path.join(upload_dir, storage_filename)
    with open(full_path, "wb") as f:
        f.write(b"%PDF-1.4 dummy ocr test file")
    return full_path


def _remove_dummy_file(storage_filename: str) -> None:
    upload_dir = ensure_upload_dir()
    full_path = os.path.join(upload_dir, storage_filename)
    if os.path.exists(full_path):
        os.remove(full_path)


@pytest.fixture
async def ocr_document(db_session) -> Document:
    """Crea un documento con file su disco (pulito dopo il test)."""
    storage_filename = f"test_ocr_{uuid.uuid4().hex}.pdf"
    full_path = _write_dummy_file(storage_filename)
    doc = Document(
        file_name="test_ocr.pdf",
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
    yield doc
    _remove_dummy_file(storage_filename)


class TestRunOCR:
    async def test_success(self, client: AsyncClient, admin_user, db_session, ocr_document: Document):
        """OCR valido: salva risultato e imposta status ocr_done."""
        await _login_as_admin(client)

        mock_body = {
            "rawText": "DDT-2024-001\nEurofish Napoli S.r.l.",
            "header": {"documentNumber": "DDT-2024-001", "supplierName": "Eurofish Napoli S.r.l."},
            "items": [{"id": "i1", "productName": "Branzino", "quantity": 10}],
            "engine": "paddleocr",
            "processingTimeMs": 1234,
        }

        with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
            mock_client_class.return_value = _make_httpx_client(_make_ocr_response(200, mock_body))

            response = await client.post(f"/api/v1/documents/{ocr_document.id}/ocr")

        assert response.status_code == 200, response.text
        data = response.json()
        assert data["id"] == ocr_document.id
        assert data["status"] == "ocr_done"
        assert data["raw_text"] == mock_body["rawText"]
        assert data["ocr_engine"] == "paddleocr"
        assert data["ocr_processing_ms"] == 1234
        assert data["ocr_error"] is None
        assert json.loads(data["ocr_header_json"])["documentNumber"] == "DDT-2024-001"

        # Verifica sul documento ricaricato dal DB.
        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as session:
            from sqlalchemy import select
            result = await session.execute(select(Document).where(Document.id == ocr_document.id))
            persisted = result.scalar_one()
            assert persisted.status == "ocr_done"
            assert persisted.raw_text == mock_body["rawText"]

    async def test_document_not_found(self, client: AsyncClient, admin_user):
        """Documento inesistente -> 404."""
        await _login_as_admin(client)
        with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
            mock_client_class.return_value = _make_httpx_client(_make_ocr_response(200, {}))
            response = await client.post("/api/v1/documents/999999/ocr")
        assert response.status_code == 404

    async def test_ocr_down(self, client: AsyncClient, admin_user, db_session, ocr_document: Document):
        """OCR service non raggiungibile -> 503 (D42: distinto dal 502 di un errore dell'OCR), status ocr_error."""
        await _login_as_admin(client)
        import httpx

        with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
            mock_client = _make_httpx_client(_make_ocr_response(200, {}))
            mock_client.post = AsyncMock(side_effect=httpx.ConnectError("conn refused"))
            mock_client_class.return_value = mock_client
            response = await client.post(f"/api/v1/documents/{ocr_document.id}/ocr")

        assert response.status_code == 503, response.text
        detail = response.json()["detail"]
        assert "raggiungibile" in detail
        # C4: nessun URL interno, path o corpo grezzo dell'OCR service esposto al client.
        assert settings.ocr_service_url not in detail
        assert "/ocr/extract" not in detail
        assert "Traceback" not in detail
        # Lo stato del documento deve essere ocr_error.
        from app.database import AsyncSessionLocal
        from sqlalchemy import select
        async with AsyncSessionLocal() as session:
            result = await session.execute(select(Document).where(Document.id == ocr_document.id))
            persisted = result.scalar_one()
            assert persisted.status == "ocr_error"
            assert persisted.ocr_error is not None

    async def test_ocr_timeout(self, client: AsyncClient, admin_user, db_session, ocr_document: Document):
        """Timeout OCR -> 504, status ocr_error."""
        await _login_as_admin(client)
        import httpx

        with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
            mock_client = _make_httpx_client(_make_ocr_response(200, {}))
            mock_client.post = AsyncMock(side_effect=httpx.TimeoutException("timeout"))
            mock_client_class.return_value = mock_client
            response = await client.post(f"/api/v1/documents/{ocr_document.id}/ocr")

        assert response.status_code == 504, response.text
        assert "Timeout" in response.json()["detail"]

    async def test_ocr_400_maps_to_422(self, client: AsyncClient, admin_user, db_session, ocr_document: Document):
        """Risposta 400 dal servizio OCR -> 422 verso il client, status ocr_error."""
        await _login_as_admin(client)
        mock_resp = _make_ocr_response(400, {"detail": "Unsupported file type"})
        with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
            mock_client_class.return_value = _make_httpx_client(mock_resp)
            response = await client.post(f"/api/v1/documents/{ocr_document.id}/ocr")

        assert response.status_code == 422, response.text
        detail = response.json()["detail"]
        assert "Unsupported file type" in detail
        # Nessun path interno né stack trace esposto al client.
        assert "/ocr/extract" not in detail
        assert "Traceback" not in detail

    async def test_ocr_image_too_large_maps_to_422(self, client: AsyncClient, admin_user, db_session, ocr_document: Document):
        """D42: foto da 200 MP rifiutata da Pillow nell'OCR (500) -> 422 con messaggio chiaro, senza il testo grezzo."""
        await _login_as_admin(client)
        raw = ("OCR processing failed: Image size (199756800 pixels) exceeds limit of 178956970 pixels, "
               "could be decompression bomb DOS attack.")
        with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
            mock_client_class.return_value = _make_httpx_client(_make_ocr_response(500, {"detail": raw}))
            response = await client.post(f"/api/v1/documents/{ocr_document.id}/ocr")
        assert response.status_code == 422, response.text
        detail = response.json()["detail"]
        assert detail.startswith("Immagine troppo grande per l'OCR (200 megapixel)")
        assert "decompression" not in detail and "OCR processing failed" not in detail
        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as session:
            persisted = (await session.execute(select(Document).where(Document.id == ocr_document.id))).scalar_one()
            assert persisted.status == "ocr_error" and persisted.ocr_error == detail

    async def test_ocr_500_maps_to_502_without_internals(self, client: AsyncClient, admin_user, db_session, ocr_document: Document):
        """D42: errore interno dell'OCR -> 502 con messaggio proprio, mai il dettaglio grezzo."""
        await _login_as_admin(client)
        mock_resp = _make_ocr_response(500, {"detail": "OCR processing failed: Traceback /app/app/main.py line 128"})
        with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
            mock_client_class.return_value = _make_httpx_client(mock_resp)
            response = await client.post(f"/api/v1/documents/{ocr_document.id}/ocr")
        assert response.status_code == 502, response.text
        assert response.json()["detail"] == "Il servizio OCR non è riuscito a elaborare il documento."

    async def test_ocr_other_4xx_maps_to_422(self, client: AsyncClient, admin_user, db_session, ocr_document: Document):
        """D42: ogni 4xx dell'OCR (es. 413) è un problema del file -> 422 con il dettaglio."""
        await _login_as_admin(client)
        with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
            mock_client_class.return_value = _make_httpx_client(_make_ocr_response(413, {"detail": "File too large"}))
            response = await client.post(f"/api/v1/documents/{ocr_document.id}/ocr")
        assert response.status_code == 422 and response.json()["detail"] == "File too large"

    async def test_idempotent(self, client: AsyncClient, admin_user, db_session, ocr_document: Document):
        """Seconda chiamata su documento già ocr_done restituisce il risultato esistente."""
        await _login_as_admin(client)
        mock_body = {
            "rawText": "TESTO",
            "header": {"documentNumber": "DOC-1"},
            "items": [],
            "engine": "paddleocr",
            "processingTimeMs": 100,
        }
        call_count = {"n": 0}

        def counting_post(*args, **kwargs):
            call_count["n"] += 1
            return _make_ocr_response(200, mock_body)

        with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
            mock_client_class.return_value = _make_httpx_client(_make_ocr_response(200, mock_body))
            mock_client_class.return_value.post = AsyncMock(side_effect=counting_post)

            # Prima chiamata.
            r1 = await client.post(f"/api/v1/documents/{ocr_document.id}/ocr")
            assert r1.status_code == 200
            # Seconda chiamata: idempotente, non richiama l'OCR.
            mock_client_class.return_value.post = AsyncMock(side_effect=counting_post)
            r2 = await client.post(f"/api/v1/documents/{ocr_document.id}/ocr")
            assert r2.status_code == 200
            assert r2.json()["status"] == "ocr_done"
            # L'OCR e' stato chiamato una sola volta (la seconda e' servita da cache).
            assert call_count["n"] == 1

    async def test_requires_create_capability(self, client: AsyncClient, db_session, ocr_document: Document):
        """Senza canCreate (lettura) -> 403."""
        result = await db_session.execute(select(User).where(User.username == "lettura_ocr"))
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_ocr",
                password_hash=hash_password("pass"),
                role=RoleEnum.LETTURA,
                is_active=True,
            )
            db_session.add(user)
            await db_session.commit()
        await client.post("/api/v1/auth/login", json={"username": "lettura_ocr", "password": "pass"})

        with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
            mock_client_class.return_value = _make_httpx_client(_make_ocr_response(200, {}))
            response = await client.post(f"/api/v1/documents/{ocr_document.id}/ocr")
        assert response.status_code == 403

    async def test_processing_not_expired_returns_409(
        self, client: AsyncClient, admin_user, db_session
    ):
        """Documento in processing non scaduto -> 409 (nessuna nuova chiamata OCR)."""
        await _login_as_admin(client)
        storage_filename = f"test_ocr_409_{uuid.uuid4().hex}.pdf"
        full_path = _write_dummy_file(storage_filename)
        doc = Document(
            file_name="test_409.pdf",
            stored_filename=storage_filename,
            storage_path=f"uploads/{storage_filename}",
            mime_type="application/pdf",
            file_size=os.path.getsize(full_path),
            file_hash="sha256:dummy",
            status="processing",
        )
        db_session.add(doc)
        await db_session.commit()
        await db_session.refresh(doc)
        try:
            with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
                mock_client_class.return_value = _make_httpx_client(_make_ocr_response(200, {}))
                response = await client.post(f"/api/v1/documents/{doc.id}/ocr")
            assert response.status_code == 409, response.text
            # L'OCR non deve essere stato chiamato.
            mock_client_class.return_value.post.assert_not_awaited()
        finally:
            _remove_dummy_file(storage_filename)

    async def test_processing_expired_retries_ocr(
        self, client: AsyncClient, admin_user, db_session
    ):
        """Documento in processing scaduto -> riesegue OCR (200)."""
        await _login_as_admin(client)
        storage_filename = f"test_ocr_retry_{uuid.uuid4().hex}.pdf"
        full_path = _write_dummy_file(storage_filename)
        doc = Document(
            file_name="test_retry.pdf",
            stored_filename=storage_filename,
            storage_path=f"uploads/{storage_filename}",
            mime_type="application/pdf",
            file_size=os.path.getsize(full_path),
            file_hash="sha256:dummy",
            status="processing",
        )
        db_session.add(doc)
        await db_session.commit()
        await db_session.refresh(doc)
        # Imposta updated_at nel passato (scaduto) sulla stessa sessione.
        from datetime import datetime, timedelta, timezone
        doc.updated_at = datetime.now(timezone.utc) - timedelta(minutes=10)
        await db_session.commit()
        await db_session.refresh(doc)
        try:
            mock_body = {
                "rawText": "TESTO RETRY",
                "header": {"documentNumber": "DOC-RETRY"},
                "items": [],
                "engine": "paddleocr",
                "processingTimeMs": 100,
            }
            with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
                mock_client_class.return_value = _make_httpx_client(_make_ocr_response(200, mock_body))
                response = await client.post(f"/api/v1/documents/{doc.id}/ocr")
            assert response.status_code == 200, response.text
            data = response.json()
            assert data["status"] == "ocr_done"
            assert data["raw_text"] == "TESTO RETRY"
        finally:
            _remove_dummy_file(storage_filename)

    async def test_storage_path_traversal_rejected(
        self, client: AsyncClient, admin_user, db_session
    ):
        """storage_path malevolo (../..) -> 400, nessuna chiamata OCR."""
        await _login_as_admin(client)
        # storage_path malevolo: nessun file reale su disco.
        doc = Document(
            file_name="test_traversal.pdf",
            stored_filename="traversal.pdf",
            storage_path="../../etc/passwd",
            mime_type="application/pdf",
            file_size=100,
            file_hash="sha256:dummy",
            status="draft",
        )
        db_session.add(doc)
        await db_session.commit()
        await db_session.refresh(doc)
        try:
            with patch("app.api.v1.documents.httpx.AsyncClient") as mock_client_class:
                mock_client_class.return_value = _make_httpx_client(_make_ocr_response(200, {}))
                response = await client.post(f"/api/v1/documents/{doc.id}/ocr")
            assert response.status_code == 400, response.text
            assert "Percorso file non valido" in response.json()["detail"]
            # L'OCR non deve essere stato chiamato.
            mock_client_class.return_value.post.assert_not_awaited()
        finally:
            # Nessun file da pulire (storage_path malevolo non ha scritto nulla).
            pass


class TestGetOCRResult:
    async def test_success(self, client: AsyncClient, admin_user, db_session, ocr_document: Document):
        """GET /result restituisce il risultato OCR salvato."""
        await _login_as_admin(client)
        # Simula un OCR già completato direttamente sul DB.
        ocr_document.status = "ocr_done"
        ocr_document.raw_text = "TESTO"
        ocr_document.ocr_header_json = json.dumps({"documentNumber": "DOC-1"})
        ocr_document.ocr_items_json = json.dumps([{"id": "i1", "productName": "P"}])
        ocr_document.ocr_engine = "paddleocr"
        ocr_document.ocr_processing_ms = 50
        await db_session.commit()

        response = await client.get(f"/api/v1/documents/{ocr_document.id}/ocr/result")
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["rawText"] == "TESTO"
        assert data["header"]["documentNumber"] == "DOC-1"
        assert data["items"][0]["productName"] == "P"
        assert data["engine"] == "paddleocr"
        assert data["processingTimeMs"] == 50

    async def test_no_result(self, client: AsyncClient, admin_user, ocr_document: Document):
        """Nessun risultato OCR -> 404."""
        await _login_as_admin(client)
        response = await client.get(f"/api/v1/documents/{ocr_document.id}/ocr/result")
        assert response.status_code == 404


class TestOCRIntegration:
    """Test di integrazione opzionale contro il servizio OCR reale (8008).

    Usa monkeypatch per impostare OCR_SERVICE_URL a http://127.0.0.1:8008
    solo per questo test (il valore viene ripristinato automaticamente,
    senza inquinare gli altri test). Crea il documento tramite il vero
    POST /documents/upload, così verifica anche che lo storage_path
    prodotto dall'upload sia accettato dall'endpoint OCR.
    Saltato se il servizio non è raggiungibile o l'immagine di test non e'
    disponibile.
    """

    async def test_real_ocr_service(self, client: AsyncClient, admin_user, db_session, monkeypatch):
        """Chiama l'OCR reale tramite l'endpoint proxy e verifica il risultato persistente."""
        # Override dell'URL OCR solo per questo test, ripristinato dopo.
        monkeypatch.setattr(settings, "ocr_service_url", "http://127.0.0.1:8008")

        if not _ocr_service_reachable():
            pytest.skip("Servizio OCR su 127.0.0.1:8008 non raggiungibile: test di integrazione saltato.")

        dst = _copy_real_test_image()
        if dst is None:
            pytest.skip("Immagine di test non disponibile.")

        try:
            await _login_as_admin(client)

            # Crea il documento tramite il vero endpoint di upload (verifica
            # che storage_path prodotto dall'upload sia accettato dall'OCR).
            with open(dst, "rb") as f:
                upload_resp = await client.post(
                    "/api/v1/documents/upload",
                    files={"file": ("test_ocr_integration.jpg", f, "image/jpeg")},
                )
            assert upload_resp.status_code in (200, 201), upload_resp.text
            doc_id = upload_resp.json()["id"]
            storage_path = upload_resp.json()["storage_path"]
            assert ".." not in storage_path and not storage_path.startswith("/")

            # Chiama l'OCR sul documento appena caricato.
            response = await client.post(f"/api/v1/documents/{doc_id}/ocr")

            # L'OCR è raggiungibile: non deve essere 503/504 (non raggiungibile o timeout).
            assert response.status_code not in (503, 504), response.text

            if response.status_code == 200:
                data = response.json()
                assert data["status"] == "ocr_done"
                assert data["ocr_engine"] == "paddleocr"
                assert data["raw_text"] is not None and len(data["raw_text"]) > 0
                assert data["ocr_error"] is None
            else:
                # Il servizio ha risposto ma non ha potuto elaborare (400 -> 422, o 500 -> 502).
                assert response.status_code in (422, 502)

            # Verifica persistenza sul documento ricaricato.
            from app.database import AsyncSessionLocal
            from sqlalchemy import select as sa_select
            async with AsyncSessionLocal() as session:
                result = await session.execute(
                    sa_select(Document).where(Document.id == doc_id)
                )
                persisted = result.scalar_one()
                assert persisted.status in ("ocr_done", "ocr_error")
        finally:
            # Pulizia file di test dallo storage upload.
            if os.path.exists(dst):
                os.remove(dst)

    async def test_document_not_found(self, client: AsyncClient, admin_user):
        """Documento inesistente -> 404 (non dipende dal servizio OCR)."""
        await _login_as_admin(client)
        response = await client.get("/api/v1/documents/999999/ocr/result")
        assert response.status_code == 404
