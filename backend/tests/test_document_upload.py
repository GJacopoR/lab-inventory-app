"""Backend-first document file upload tests (M1B-B-SYNC-13).

Run on the dedicated test database (inventory_test, recreated on every run):
    npm run e2e:backend:test -- tests/test_document_upload.py -v
"""
import hashlib
import io
import os
import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.main import app
from app.models import Document, User, RoleEnum
from app.auth.security import hash_password


ADMIN_LOGIN = {"username": "admin", "password": "adminpass123"}
OPERATORE_LOGIN = {"username": "testuser", "password": "testpass123"}
LETTURA_LOGIN = {"username": "lettura", "password": "password"}


def _unique_name(base: str) -> str:
    """Genera un nome univoco per run per non collidere con dati residui."""
    return f"{base}-{uuid.uuid4().hex[:8]}"


async def _login(client: AsyncClient, username: str, password: str) -> None:
    await client.post("/api/v1/auth/login", json={"username": username, "password": password})


async def _login_as_admin(client: AsyncClient) -> None:
    await _login(client, "admin", "adminpass123")


async def _make_user(client: AsyncClient, db_session, username: str, role: RoleEnum, password: str = "password") -> User:
    """Crea o riusa un utente (idempotente su DB condiviso/E2E)."""
    result = await db_session.execute(select(User).where(User.username == username))
    user = result.scalar_one_or_none()
    if user is None:
        user = User(
            username=username,
            email=f"{username}@example.test",
            password_hash=hash_password(password),
            role=role,
            is_active=True,
        )
        db_session.add(user)
    else:
        user.password_hash = hash_password(password)
        user.role = role
        user.is_active = True
    await db_session.commit()
    await db_session.refresh(user)
    return user


def _make_file(content: bytes, name: str, content_type: str):
    """Costruisce un oggetto file simil-UploadFile per i test multipart."""
    return (content, name, content_type)


def _sha256(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


class TestDocumentUpload:
    """Suite di test per l'upload di file documenti."""

    async def test_upload_pdf(self, client: AsyncClient, admin_user, db_session):
        """Upload di un PDF valido restituisce 201 e metadati corretti."""
        await _login_as_admin(client)
        content = b"%PDF-1.4 dummy pdf content"
        file_name = _unique_name("Documento") + ".pdf"
        files = {"file": (file_name, content, "application/pdf")}

        res = await client.post("/api/v1/documents/upload", files=files)
        assert res.status_code == 201, res.text
        data = res.json()
        assert data["file_name"] == file_name
        assert data["status"] == "saved"
        assert data["mime_type"] == "application/pdf"
        assert data["file_size"] == len(content)
        assert data["file_hash"] == _sha256(content)
        assert data["stored_filename"]
        assert data["storage_path"]

    async def test_upload_png(self, client: AsyncClient, admin_user, db_session):
        """Upload di un PNG valido restituisce 201."""
        await _login_as_admin(client)
        content = b"\x89PNG dummy png content"
        file_name = _unique_name("Immagine") + ".png"
        files = {"file": (file_name, content, "image/png")}

        res = await client.post("/api/v1/documents/upload", files=files)
        assert res.status_code == 201, res.text
        data = res.json()
        assert data["file_name"] == file_name
        assert data["mime_type"] == "image/png"
        assert data["file_size"] == len(content)
        assert data["file_hash"] == _sha256(content)

    async def test_upload_jpeg(self, client: AsyncClient, admin_user, db_session):
        """Upload di un JPEG valido restituisce 201."""
        await _login_as_admin(client)
        content = b"\xff\xd8\xff dummy jpeg content"
        file_name = _unique_name("Foto") + ".jpeg"
        files = {"file": (file_name, content, "image/jpeg")}

        res = await client.post("/api/v1/documents/upload", files=files)
        assert res.status_code == 201, res.text
        data = res.json()
        assert data["file_name"] == file_name
        assert data["mime_type"] == "image/jpeg"
        assert data["file_size"] == len(content)

    async def test_upload_unsupported_type(self, client: AsyncClient, admin_user, db_session):
        """Tipo di file non supportato restituisce 400."""
        await _login_as_admin(client)
        content = b"dummy text content"
        file_name = _unique_name("Documento") + ".txt"
        files = {"file": (file_name, content, "text/plain")}

        res = await client.post("/api/v1/documents/upload", files=files)
        assert res.status_code == 400, res.text
        assert "non supportato" in res.json()["detail"].lower()

    async def test_upload_file_too_large(self, client: AsyncClient, admin_user, db_session):
        """File troppo grande restituisce 413."""
        await _login_as_admin(client)
        # Oltre il limite di 50 MB.
        content = b"x" * (50 * 1024 * 1024 + 1)
        file_name = _unique_name("Grande") + ".pdf"
        files = {"file": (file_name, content, "application/pdf")}

        res = await client.post("/api/v1/documents/upload", files=files)
        assert res.status_code == 413, res.text
        assert "troppo grande" in res.json()["detail"].lower()

    async def test_upload_dangerous_filename(self, client: AsyncClient, admin_user, db_session):
        """Nome file pericoloso (path traversal) viene sanificato."""
        await _login_as_admin(client)
        content = b"%PDF-1.4 dummy"
        file_name = "../../../etc/passwd"
        files = {"file": (file_name, content, "application/pdf")}

        res = await client.post("/api/v1/documents/upload", files=files)
        assert res.status_code == 201, res.text
        data = res.json()
        # Il stored_filename deve essere un UUID + estensione, non il nome originale pericoloso.
        assert data["stored_filename"] != file_name
        assert ".." not in data["stored_filename"]
        assert data["file_name"] == file_name

    async def test_upload_unauthenticated_returns_401(self, client: AsyncClient):
        """Upload senza autenticazione restituisce 401."""
        content = b"%PDF-1.4 dummy"
        files = {"file": ("test.pdf", content, "application/pdf")}

        res = await client.post("/api/v1/documents/upload", files=files)
        assert res.status_code == 401

    async def test_upload_without_can_create_returns_403(self, client: AsyncClient, db_session):
        """Ruolo lettura (senza CAN_CREATE) non può caricare: 403."""
        await _make_user(client, db_session, "lettura_upload", RoleEnum.LETTURA, "password")
        await _login(client, "lettura_upload", "password")
        content = b"%PDF-1.4 dummy"
        files = {"file": ("test.pdf", content, "application/pdf")}

        res = await client.post("/api/v1/documents/upload", files=files)
        assert res.status_code == 403, res.text

    async def test_upload_hash_sha256_correct(self, client: AsyncClient, admin_user, db_session):
        """L'hash SHA-256 restituito corrisponde al contenuto del file."""
        await _login_as_admin(client)
        content = b"contenuto deterministico per hash"
        file_name = _unique_name("Hash") + ".pdf"
        files = {"file": (file_name, content, "application/pdf")}

        res = await client.post("/api/v1/documents/upload", files=files)
        assert res.status_code == 201, res.text
        data = res.json()
        assert data["file_hash"] == _sha256(content)

    async def test_upload_metadata_correct(self, client: AsyncClient, admin_user, db_session):
        """I metadati del file (dimensione, mime, nome) sono corretti."""
        await _login_as_admin(client)
        content = b"%PDF-1.4 metadata test"
        file_name = _unique_name("Meta") + ".pdf"
        files = {"file": (file_name, content, "application/pdf")}

        res = await client.post("/api/v1/documents/upload", files=files)
        assert res.status_code == 201, res.text
        data = res.json()
        assert data["file_name"] == file_name
        assert data["mime_type"] == "application/pdf"
        assert data["file_size"] == len(content)
        assert data["status"] == "saved"

    async def test_download_authenticated(self, client: AsyncClient, admin_user, db_session):
        """Download autenticato del file caricato restituisce 200 e i bytes."""
        await _login_as_admin(client)
        content = b"%PDF-1.4 download test"
        file_name = _unique_name("Download") + ".pdf"
        files = {"file": (file_name, content, "application/pdf")}

        res = await client.post("/api/v1/documents/upload", files=files)
        assert res.status_code == 201
        doc_id = res.json()["id"]

        res = await client.get(f"/api/v1/documents/{doc_id}/file")
        assert res.status_code == 200, res.text
        assert res.content == content
        assert res.headers["content-type"] == "application/pdf"
        # D41: mostrato nel browser (non scaricato) e mai in cache.
        assert res.headers["content-disposition"].startswith("inline;")
        assert file_name in res.headers["content-disposition"]
        assert res.headers["cache-control"] == "private, no-store"

    async def test_download_unauthenticated_returns_401(self, client: AsyncClient, admin_user, db_session):
        """Download senza autenticazione restituisce 401."""
        await _login_as_admin(client)
        content = b"%PDF-1.4 download 401"
        files = {"file": ("test.pdf", content, "application/pdf")}
        res = await client.post("/api/v1/documents/upload", files=files)
        doc_id = res.json()["id"]

        # Client nuovo, non autenticato (nessun cookie/token).
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as unauth_client:
            res = await unauth_client.get(f"/api/v1/documents/{doc_id}/file")
        assert res.status_code == 401

    async def test_delete_document_removes_file(self, client: AsyncClient, admin_user, db_session):
        """La cancellazione di un documento rimuove anche il file su disco."""
        await _login_as_admin(client)
        content = b"%PDF-1.4 delete test"
        file_name = _unique_name("Delete") + ".pdf"
        files = {"file": (file_name, content, "application/pdf")}

        res = await client.post("/api/v1/documents/upload", files=files)
        assert res.status_code == 201
        doc_id = res.json()["id"]
        stored_filename = res.json()["stored_filename"]

        # Cancella il documento.
        res = await client.delete(f"/api/v1/documents/{doc_id}")
        assert res.status_code == 204, res.text

        # Il file su disco non deve più esistere: il download deve restituire 404.
        res = await client.get(f"/api/v1/documents/{doc_id}/file")
        assert res.status_code == 404

        # Il documento record deve essere sparito.
        res = await client.get(f"/api/v1/documents/{doc_id}")
        assert res.status_code == 404

    async def test_delete_permissions_ocr_error(self, client: AsyncClient, admin_user, test_user, db_session):
        """D42: l'operatore elimina solo i documenti in ocr_error; la lettura nessuno; l'admin tutti."""
        await _login_as_admin(client)
        ids = []
        for label in ("OcrErr", "Saved"):
            res = await client.post("/api/v1/documents/upload", files={"file": (_unique_name(label) + ".pdf", b"%PDF-1.4 x", "application/pdf")})
            assert res.status_code == 201
            ids.append(res.json()["id"])
        failed_id, saved_id = ids
        doc = (await db_session.execute(select(Document).where(Document.id == failed_id))).scalar_one()
        doc.status = "ocr_error"
        await db_session.commit()

        await _make_user(client, db_session, "lettura-d42", RoleEnum.LETTURA)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as reader:
            await _login(reader, "lettura-d42", "password")
            assert (await reader.delete(f"/api/v1/documents/{failed_id}")).status_code == 403

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as operatore:
            await _login(operatore, OPERATORE_LOGIN["username"], OPERATORE_LOGIN["password"])
            res = await operatore.delete(f"/api/v1/documents/{saved_id}")
            assert res.status_code == 403 and "errore OCR" in res.json()["detail"]
            assert (await operatore.delete(f"/api/v1/documents/{failed_id}")).status_code == 204
            assert (await operatore.get(f"/api/v1/documents/{failed_id}")).status_code == 404
            assert (await operatore.delete("/api/v1/documents/999999")).status_code == 404

        assert (await client.delete(f"/api/v1/documents/{saved_id}")).status_code == 204

    async def test_file_not_found_after_delete(self, client: AsyncClient, admin_user, db_session):
        """File non trovato dopo cancellazione del documento."""
        await _login_as_admin(client)
        content = b"%PDF-1.4 not found"
        file_name = _unique_name("Gone") + ".pdf"
        files = {"file": (file_name, content, "application/pdf")}

        res = await client.post("/api/v1/documents/upload", files=files)
        doc_id = res.json()["id"]

        await client.delete(f"/api/v1/documents/{doc_id}")

        res = await client.get(f"/api/v1/documents/{doc_id}/file")
        assert res.status_code == 404
