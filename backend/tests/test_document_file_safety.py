"""D55: percorso, tipo e stato di un documento non li sceglie chi chiama l'API.

Prima `POST /documents` li accettava dal client: un operatore poteva far cancellare il file di un
altro documento e far servire un file come HTML nell'origine dell'app. L'endpoint non c'è più; le
righe già create così possono esistere ancora, quindi qui si scrivono direttamente nel DB.
"""
import os

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select

from app.auth.security import hash_password
from app.models import DOCUMENT_STATUSES, Document, RoleEnum, User
from app.storage import document_file_path, ensure_upload_dir

from .integrity_helpers import _document, _login, _uid

PDF = b"%PDF-1.4 documento vero"
OPERATORE_LOGIN = {"username": "testuser", "password": "testpass123"}


async def _login_as(client: AsyncClient, credentials: dict) -> None:
    r = await client.post("/api/v1/auth/login", json=credentials)
    assert r.status_code == 200, r.text


async def _login_as_lettura(client: AsyncClient, db_session) -> None:
    db_session.add(User(
        username="lettura-d55", email="lettura-d55@example.test", password_hash=hash_password("password"),
        role=RoleEnum.LETTURA, is_active=True,
    ))
    await db_session.commit()
    await _login_as(client, {"username": "lettura-d55", "password": "password"})


async def _upload(client: AsyncClient, content: bytes = PDF) -> dict:
    r = await client.post("/api/v1/documents/upload", files={"file": ("ddt.pdf", content, "application/pdf")})
    assert r.status_code == 201, r.text
    return r.json()


async def _old_row(db_session, **fields) -> Document:
    """Riga come quelle che il vecchio POST /documents poteva creare."""
    doc = await _document(db_session, fields.pop("status", "ocr_error"))
    for field, value in fields.items():
        setattr(doc, field, value)
    await db_session.commit()
    return doc


@pytest.mark.asyncio
class TestNoClientMetadata:
    async def test_post_documents_is_gone(self, client, test_user, db_session):
        await _login_as(client, OPERATORE_LOGIN)
        r = await client.post("/api/v1/documents", json={
            "file_name": "x.html", "stored_filename": "x.html", "storage_path": "uploads/x.html",
            "mime_type": "text/html", "file_size": 1, "file_hash": "x", "status": "ocr_error",
        })
        assert r.status_code == 405
        assert (await db_session.execute(select(func.count(Document.id)))).scalar_one() == 0

    async def test_upload_ignores_metadata_in_the_form(self, client, test_user):
        """Campi in più nel modulo di upload non decidono percorso, tipo o stato."""
        await _login_as(client, OPERATORE_LOGIN)
        r = await client.post(
            "/api/v1/documents/upload",
            files={"file": ("ddt.pdf", PDF, "application/pdf")},
            data={"storage_path": "uploads/altro.pdf", "mime_type": "text/html", "status": "ocr_error"},
        )
        assert r.status_code == 201, r.text
        doc = r.json()
        assert doc["storage_path"] == f"uploads/{doc['stored_filename']}" != "uploads/altro.pdf"
        assert (doc["mime_type"], doc["status"]) == ("application/pdf", "saved")

    @pytest.mark.parametrize("current", DOCUMENT_STATUSES)
    async def test_patch_never_changes_status(self, client, test_user, db_session, current):
        """Nessuno stato si raggiunge con PATCH: solo upload, OCR, revisione e create-lots."""
        doc = await _document(db_session, current)
        await _login_as(client, OPERATORE_LOGIN)
        for wanted in (*DOCUMENT_STATUSES, "inventato"):
            r = await client.patch(f"/api/v1/documents/{doc.id}", json={"status": wanted})
            assert r.status_code == (200 if wanted in ("draft", "saved") else 400), (wanted, r.text)
        await db_session.refresh(doc)
        assert doc.status == current


@pytest.mark.asyncio
class TestFileIsNeverHtml:
    @pytest.mark.parametrize("mime_type", ["text/html", "image/svg+xml", "application/xhtml+xml", "", None])
    async def test_old_row_with_other_type_is_refused(self, client, admin_user, db_session, mime_type):
        name = f"{_uid()}.html"
        with open(os.path.join(ensure_upload_dir(), name), "wb") as f:
            f.write(b"<script>alert(1)</script>")
        doc = await _old_row(db_session, file_name="fattura.html", storage_path=f"uploads/{name}", mime_type=mime_type)
        await _login(client)
        r = await client.get(f"/api/v1/documents/{doc.id}/file")
        assert r.status_code == 415
        assert "script" not in r.text
        assert "si aprono solo PDF, PNG e JPEG" in r.json()["detail"]

    async def test_allowed_file_has_nosniff(self, client, admin_user):
        await _login(client)
        doc = await _upload(client)
        r = await client.get(f"/api/v1/documents/{doc['id']}/file")
        assert (r.status_code, r.content) == (200, PDF)
        assert r.headers["content-type"] == "application/pdf"
        assert r.headers["x-content-type-options"] == "nosniff"


@pytest.mark.asyncio
class TestDeleteKeepsFilesOfOthers:
    @pytest.mark.parametrize("folder", ["uploads/", "documents/", ""])
    async def test_operatore_cannot_remove_the_file_of_another_document(
        self, client, test_user, db_session, folder
    ):
        """La riga falsa in ocr_error si elimina, il file del documento vero resta e si apre."""
        await _login_as(client, OPERATORE_LOGIN)
        real = await _upload(client)
        fake = await _old_row(db_session, storage_path=folder + real["stored_filename"])

        assert (await client.delete(f"/api/v1/documents/{fake.id}")).status_code == 204
        assert (await client.get(f"/api/v1/documents/{fake.id}")).status_code == 404
        r = await client.get(f"/api/v1/documents/{real['id']}/file")
        assert (r.status_code, r.content) == (200, PDF)

    async def test_last_document_removes_the_file(self, client, admin_user, db_session):
        """Il file sparisce con l'ultimo documento che lo usa; un nome simile non conta."""
        await _login(client)
        real = await _upload(client)
        path = document_file_path(real["storage_path"])
        fake = await _old_row(db_session, storage_path=real["storage_path"])
        await _old_row(db_session, storage_path=f"uploads/copia-{real['stored_filename']}")

        assert (await client.delete(f"/api/v1/documents/{real['id']}")).status_code == 204
        assert os.path.exists(path)
        assert (await client.delete(f"/api/v1/documents/{fake.id}")).status_code == 204
        assert not os.path.exists(path)

    async def test_file_outside_upload_dir_is_never_removed(self, client, admin_user, db_session):
        outside = os.path.join(os.path.dirname(ensure_upload_dir()), f"fuori-{_uid()}.pdf")
        with open(outside, "wb") as f:
            f.write(PDF)
        try:
            await _login(client)
            for bad in (f"../{os.path.basename(outside)}", outside):
                doc = await _old_row(db_session, storage_path=bad)
                assert (await client.get(f"/api/v1/documents/{doc.id}/file")).status_code == 400
                assert (await client.delete(f"/api/v1/documents/{doc.id}")).status_code == 204
            assert os.path.exists(outside)
        finally:
            os.remove(outside)


@pytest.mark.asyncio
class TestOcrDataOnlyForReviewers:
    OCR_FIELDS = ("raw_text", "ocr_header_json", "ocr_items_json")

    async def test_lettura_gets_metadata_without_ocr(self, client, db_session):
        """Q14: OCR e revisione richiedono canCreate, anche passando da GET /documents/{id}."""
        doc = await _document(db_session, "reviewed")
        await _login_as_lettura(client, db_session)
        r = await client.get(f"/api/v1/documents/{doc.id}")
        assert r.status_code == 200
        data = r.json()
        assert [data[f] for f in self.OCR_FIELDS] == [None, None, None]
        assert (data["file_name"], data["status"], data["has_review"]) == (doc.file_name, "reviewed", True)

    async def test_operatore_still_gets_ocr(self, client, test_user, db_session):
        doc = await _document(db_session, "reviewed")
        await _login_as(client, OPERATORE_LOGIN)
        data = (await client.get(f"/api/v1/documents/{doc.id}")).json()
        assert all(data[f] for f in self.OCR_FIELDS)
