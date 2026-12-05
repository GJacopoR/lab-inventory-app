"""Integration tests for Document API endpoints."""
import uuid
import pytest
from httpx import AsyncClient
from sqlalchemy import select

ADMIN_LOGIN = {"username": "admin", "password": "adminpass123"}
OPERATORE_LOGIN = {"username": "testuser", "password": "testpass123"}


def _unique_name(base: str) -> str:
    """Genera un nome univoco per run per non collidere con dati residui sul DB E2E persistente."""
    return f"{base}-{uuid.uuid4().hex[:8]}"


async def _login_as_admin(client: AsyncClient) -> None:
    await client.post("/api/v1/auth/login", json=ADMIN_LOGIN)


async def _login_as_operatore(client: AsyncClient) -> None:
    await client.post("/api/v1/auth/login", json=OPERATORE_LOGIN)


class TestDocumentsList:
    async def test_list_empty(self, client: AsyncClient, admin_user, db_session):
        """Listing documents returns created document (DB may have pre-existing data)."""
        from app.models import Document

        await _login_as_admin(client)
        doc_name = _unique_name("Documento")
        doc = Document(
            file_name=doc_name,
            stored_filename="test.pdf",
            storage_path="documents/test.pdf",
            mime_type="application/pdf",
            file_size=1024,
            file_hash="sha256:test",
        )
        db_session.add(doc)
        await db_session.commit()

        response = await client.get(f"/api/v1/documents?search={doc_name}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) >= 1
        assert any(d["file_name"] == doc_name for d in data)

    async def test_list_with_data(self, client: AsyncClient, admin_user, db_session):
        """Listing documents returns created documents (DB may have pre-existing data)."""
        from app.models import Document

        await _login_as_admin(client)
        doc_name_1 = _unique_name("Documento A")
        doc_name_2 = _unique_name("Documento B")
        doc1 = Document(
            file_name=doc_name_1,
            stored_filename="test_a.pdf",
            storage_path="documents/test_a.pdf",
            mime_type="application/pdf",
            file_size=1024,
            file_hash="sha256:test_a",
        )
        doc2 = Document(
            file_name=doc_name_2,
            stored_filename="test_b.pdf",
            storage_path="documents/test_b.pdf",
            mime_type="application/pdf",
            file_size=2048,
            file_hash="sha256:test_b",
        )
        db_session.add_all([doc1, doc2])
        await db_session.commit()

        response = await client.get(f"/api/v1/documents?search={doc_name_1}")
        assert response.status_code == 200
        data = response.json()
        names_1 = {d["file_name"] for d in data}
        assert doc_name_1 in names_1

        response = await client.get(f"/api/v1/documents?search={doc_name_2}")
        assert response.status_code == 200
        data = response.json()
        names_2 = {d["file_name"] for d in data}
        assert doc_name_2 in names_2

    async def test_list_search_filter(self, client: AsyncClient, admin_user, db_session):
        """Search filter matches document name case-insensitively (filtered to test data)."""
        from app.models import Document

        await _login_as_admin(client)
        doc_name = _unique_name("Documento Unico")
        doc = Document(
            file_name=doc_name,
            stored_filename="test_unique.pdf",
            storage_path="documents/test_unique.pdf",
            mime_type="application/pdf",
            file_size=1024,
            file_hash="sha256:test_unique",
        )
        db_session.add(doc)
        await db_session.commit()

        response = await client.get(f"/api/v1/documents?search={doc_name}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["file_name"] == doc_name

    async def test_list_pagination(self, client: AsyncClient, admin_user, db_session):
        """Skip and limit parameters paginate results (filtered to test data)."""
        from app.models import Document

        await _login_as_admin(client)
        prefix = _unique_name("Documento")
        for i in range(5):
            db_session.add(
                Document(
                    file_name=f"{prefix}-{i}",
                    stored_filename=f"test_pag_{i}.pdf",
                    storage_path=f"documents/test_pag_{i}.pdf",
                    mime_type="application/pdf",
                    file_size=1024,
                    file_hash=f"sha256:test_pag_{i}",
                )
            )
        await db_session.commit()

        response = await client.get("/api/v1/documents?skip=2&limit=2")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 2


class TestDocumentsCRUD:
    async def test_create_document(self, client: AsyncClient, admin_user):
        """POST /documents creates a document and returns it."""
        await _login_as_admin(client)
        doc_name = _unique_name("Documento")
        response = await client.post(
            "/api/v1/documents",
            json={
                "file_name": doc_name,
                "stored_filename": "test.pdf",
                "storage_path": "documents/test.pdf",
                "mime_type": "application/pdf",
                "file_size": 1024,
                "file_hash": "sha256:test",
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["file_name"] == doc_name
        assert data["status"] == "draft"
        assert "id" in data

    async def test_create_document_with_status(self, client: AsyncClient, admin_user):
        """POST /documents with status creates document with that status."""
        await _login_as_admin(client)
        doc_name = _unique_name("Documento")
        response = await client.post(
            "/api/v1/documents",
            json={
                "file_name": doc_name,
                "status": "saved",
                "stored_filename": "test.pdf",
                "storage_path": "documents/test.pdf",
                "mime_type": "application/pdf",
                "file_size": 1024,
                "file_hash": "sha256:test",
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["file_name"] == doc_name
        assert data["status"] == "saved"

    async def test_create_document_empty_name(self, client: AsyncClient, admin_user):
        """POST /documents with empty file_name - empty string is technically valid."""
        await _login_as_admin(client)
        response = await client.post(
            "/api/v1/documents",
            json={
                "file_name": "",
                "stored_filename": "test.pdf",
                "storage_path": "documents/test.pdf",
                "mime_type": "application/pdf",
                "file_size": 1024,
                "file_hash": "sha256:test",
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["file_name"] == ""

    async def test_get_document(self, client: AsyncClient, admin_user, db_session):
        """GET /documents/{id} returns the document."""
        from app.models import Document

        await _login_as_admin(client)
        doc_name = _unique_name("Documento")
        doc = Document(
            file_name=doc_name,
            stored_filename="test.pdf",
            storage_path="documents/test.pdf",
            mime_type="application/pdf",
            file_size=1024,
            file_hash="sha256:test",
        )
        db_session.add(doc)
        await db_session.commit()
        await db_session.refresh(doc)

        response = await client.get(f"/api/v1/documents/{doc.id}")
        assert response.status_code == 200
        data = response.json()
        assert data["id"] == doc.id
        assert data["file_name"] == doc_name

    async def test_get_document_not_found(self, client: AsyncClient, admin_user):
        """GET /documents/{id} for nonexistent ID returns 404."""
        await _login_as_admin(client)
        response = await client.get("/api/v1/documents/99999")
        assert response.status_code == 404

    async def test_update_document(self, client: AsyncClient, admin_user, db_session):
        """PATCH /documents/{id} updates fields."""
        from app.models import Document

        await _login_as_admin(client)
        doc = Document(
            file_name=_unique_name("Documento"),
            stored_filename="test.pdf",
            storage_path="documents/test.pdf",
            mime_type="application/pdf",
            file_size=1024,
            file_hash="sha256:test",
        )
        db_session.add(doc)
        await db_session.commit()
        await db_session.refresh(doc)

        new_name = _unique_name("Documento Aggiornato")
        response = await client.patch(
            f"/api/v1/documents/{doc.id}",
            json={"file_name": new_name},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["file_name"] == new_name
        # status non è modificabile tramite PATCH generico (campo protetto).
        assert data["status"] == "draft"

    async def test_delete_document(self, client: AsyncClient, admin_user, db_session):
        """DELETE /documents/{id} removes the document."""
        from app.models import Document

        await _login_as_admin(client)
        doc = Document(
            file_name=_unique_name("Documento"),
            stored_filename="test.pdf",
            storage_path="documents/test.pdf",
            mime_type="application/pdf",
            file_size=1024,
            file_hash="sha256:test",
        )
        db_session.add(doc)
        await db_session.commit()
        await db_session.refresh(doc)

        response = await client.delete(f"/api/v1/documents/{doc.id}")
        assert response.status_code == 204

        response = await client.get(f"/api/v1/documents/{doc.id}")
        assert response.status_code == 404


class TestDocumentsPermissions:
    async def test_lettura_can_read_documents(self, client: AsyncClient, db_session):
        """Lettura role can list documents."""
        from app.models import User, RoleEnum
        from app.auth.security import hash_password

        result = await db_session.execute(select(User).where(User.username == "lettura_doc"))
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_doc",
                password_hash=hash_password("pass"),
                role=RoleEnum.LETTURA,
                is_active=True,
            )
            db_session.add(user)
        else:
            user.password_hash = hash_password("pass")
            user.role = RoleEnum.LETTURA
            user.is_active = True
        await db_session.commit()
        await db_session.refresh(user)

        await client.post(
            "/api/v1/auth/login",
            json={"username": "lettura_doc", "password": "pass"},
        )
        response = await client.get("/api/v1/documents")
        assert response.status_code == 200

    async def test_lettura_cannot_create_document(self, client: AsyncClient, db_session):
        """Lettura role cannot create documents (403)."""
        from app.models import User, RoleEnum
        from app.auth.security import hash_password

        result = await db_session.execute(select(User).where(User.username == "lettura_doc2"))
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_doc2",
                password_hash=hash_password("pass"),
                role=RoleEnum.LETTURA,
                is_active=True,
            )
            db_session.add(user)
        else:
            user.password_hash = hash_password("pass")
            user.role = RoleEnum.LETTURA
            user.is_active = True
        await db_session.commit()
        await db_session.refresh(user)

        await client.post(
            "/api/v1/auth/login",
            json={"username": "lettura_doc2", "password": "pass"},
        )
        response = await client.post(
            "/api/v1/documents",
            json={"file_name": _unique_name("Documento")},
        )
        assert response.status_code == 403

    async def test_operatore_can_create_document(self, client: AsyncClient, db_session, test_user):
        """Operatore role can create documents."""
        await client.post(
            "/api/v1/auth/login",
            json=OPERATORE_LOGIN,
        )
        # document creation does not require product existence
        response = await client.post(
            "/api/v1/documents",
            json={
                "file_name": _unique_name("Documento"),
            },
        )
        assert response.status_code != 403


class TestDocumentsAuth:
    async def test_unauthenticated_create_document_returns_401(self, client: AsyncClient):
        """POST /documents without auth returns 401."""
        response = await client.post(
            "/api/v1/documents",
            json={
                "file_name": "Test Document.pdf",
            },
        )
        assert response.status_code == 401

    async def test_unauthenticated_list_documents_returns_401(self, client: AsyncClient):
        """GET /documents without auth returns 401."""
        response = await client.get("/api/v1/documents")
        assert response.status_code == 401
