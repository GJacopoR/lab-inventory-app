"""Integration tests for Supplier API endpoints."""
import uuid
import pytest
from httpx import AsyncClient

ADMIN_LOGIN = {"username": "admin", "password": "adminpass123"}
OPERATORE_LOGIN = {"username": "testuser", "password": "testpass123"}


def _unique_name(base: str) -> str:
    """Genera un nome univoco per run per non collidere con dati residui sul DB E2E persistente."""
    return f"{base}-{uuid.uuid4().hex[:8]}"


async def _login_as_admin(client: AsyncClient) -> None:
    await client.post("/api/v1/auth/login", json=ADMIN_LOGIN)


async def _login_as_operatore(client: AsyncClient) -> None:
    await client.post("/api/v1/auth/login", json=OPERATORE_LOGIN)


class TestSuppliersList:
    async def test_list_empty(self, client: AsyncClient, admin_user, db_session):
        """Listing suppliers returns created supplier (DB may have pre-existing data)."""
        from app.models import Supplier

        await _login_as_admin(client)
        s = Supplier(name=_unique_name("Fornitore Vuoto"), contact=None)
        db_session.add(s)
        await db_session.commit()
        await db_session.refresh(s)

        response = await client.get(f"/api/v1/suppliers?search={s.name}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) >= 1
        assert any(d["id"] == s.id for d in data)

    async def test_list_with_data(self, client: AsyncClient, admin_user, db_session):
        """Listing suppliers returns created suppliers (DB may have pre-existing data)."""
        from app.models import Supplier

        await _login_as_admin(client)
        prefix = _unique_name("Fornitore")
        s1 = Supplier(name=f"{prefix} Uno", contact="info@uno.it")
        s2 = Supplier(name=f"{prefix} Due", contact=None)
        db_session.add_all([s1, s2])
        await db_session.commit()

        response = await client.get(f"/api/v1/suppliers?search={prefix}")
        assert response.status_code == 200
        data = response.json()
        names = {d["name"] for d in data}
        assert s1.name in names
        assert s2.name in names

    async def test_list_search_filter(self, client: AsyncClient, admin_user, db_session):
        """Search filter matches supplier name case-insensitively (filtered to test data)."""
        from app.models import Supplier

        await _login_as_admin(client)
        alfa_name = _unique_name("Fornitore Alfa")
        db_session.add(Supplier(name=alfa_name, contact=None))
        db_session.add(Supplier(name=_unique_name("Fornitore Beta"), contact=None))
        db_session.add(Supplier(name="Altro Fornitore", contact=None))
        await db_session.commit()

        response = await client.get(f"/api/v1/suppliers?search={alfa_name}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["name"] == alfa_name

    async def test_list_pagination(self, client: AsyncClient, admin_user, db_session):
        """Skip and limit parameters paginate results (filtered to test data)."""
        from app.models import Supplier

        await _login_as_admin(client)
        prefix = _unique_name("Fornitore")
        for i in range(5):
            db_session.add(Supplier(name=f"{prefix}-{i}"))
        await db_session.commit()

        response = await client.get(f"/api/v1/suppliers?search={prefix}&skip=2&limit=2")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 2
        assert data[0]["name"] == f"{prefix}-2"
        assert data[1]["name"] == f"{prefix}-3"


class TestSupplierCRUD:
    async def test_create_supplier(self, client: AsyncClient, admin_user):
        """POST /suppliers creates a supplier and returns it."""
        await _login_as_admin(client)
        response = await client.post(
            "/api/v1/suppliers",
            json={"name": "Nuovo Fornitore", "contact": "contatti@nuovo.it"},
        )
        assert response.status_code == 201
        data = response.json()
        assert data["name"] == "Nuovo Fornitore"
        assert data["contact"] == "contatti@nuovo.it"
        assert "id" in data

    async def test_create_supplier_missing_name(self, client: AsyncClient, admin_user):
        """POST /suppliers with empty name returns 422."""
        await _login_as_admin(client)
        response = await client.post("/api/v1/suppliers", json={"name": ""})
        assert response.status_code == 422

    async def test_get_supplier(self, client: AsyncClient, admin_user, db_session):
        """GET /suppliers/{id} returns the supplier."""
        from app.models import Supplier

        await _login_as_admin(client)
        s = Supplier(name="Test Supplier", contact="c@test.it")
        db_session.add(s)
        await db_session.commit()
        await db_session.refresh(s)

        response = await client.get(f"/api/v1/suppliers/{s.id}")
        assert response.status_code == 200
        data = response.json()
        assert data["id"] == s.id
        assert data["name"] == "Test Supplier"

    async def test_get_supplier_not_found(self, client: AsyncClient, admin_user):
        """GET /suppliers/{id} for nonexistent ID returns 404."""
        await _login_as_admin(client)
        response = await client.get("/api/v1/suppliers/99999")
        assert response.status_code == 404

    async def test_update_supplier(self, client: AsyncClient, admin_user, db_session):
        """PATCH /suppliers/{id} updates fields."""
        from app.models import Supplier

        await _login_as_admin(client)
        s = Supplier(name="Original", contact=None)
        db_session.add(s)
        await db_session.commit()
        await db_session.refresh(s)

        response = await client.patch(
            f"/api/v1/suppliers/{s.id}",
            json={"name": "Updated", "contact": "updated@test.it"},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["name"] == "Updated"
        assert data["contact"] == "updated@test.it"

    async def test_delete_supplier(self, client: AsyncClient, admin_user, db_session):
        """DELETE /suppliers/{id} removes the supplier."""
        from app.models import Supplier

        await _login_as_admin(client)
        s = Supplier(name="To Delete", contact=None)
        db_session.add(s)
        await db_session.commit()
        await db_session.refresh(s)

        response = await client.delete(f"/api/v1/suppliers/{s.id}")
        assert response.status_code == 204

        response = await client.get(f"/api/v1/suppliers/{s.id}")
        assert response.status_code == 404


class TestSupplierPermissions:
    async def test_lettura_can_read_suppliers(self, client: AsyncClient, db_session):
        """Lettura role can list suppliers."""
        from sqlalchemy import select
        from app.models import User, RoleEnum
        from app.auth.security import hash_password

        result = await db_session.execute(select(User).where(User.username == "lettura_sync"))
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_sync",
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
            json={"username": "lettura_sync", "password": "pass"},
        )
        response = await client.get("/api/v1/suppliers")
        assert response.status_code == 200

    async def test_lettura_cannot_create_supplier(self, client: AsyncClient, db_session):
        """Lettura role cannot create suppliers (403)."""
        from sqlalchemy import select
        from app.models import User, RoleEnum
        from app.auth.security import hash_password

        result = await db_session.execute(select(User).where(User.username == "lettura_sync2"))
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_sync2",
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
            json={"username": "lettura_sync2", "password": "pass"},
        )
        response = await client.post(
            "/api/v1/suppliers",
            json={"name": "Nope"},
        )
        assert response.status_code == 403
