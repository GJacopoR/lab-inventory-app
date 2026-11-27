"""Integration tests for Supplier API endpoints."""
import pytest
from httpx import AsyncClient

ADMIN_LOGIN = {"username": "admin", "password": "adminpass123"}
OPERATORE_LOGIN = {"username": "testuser", "password": "testpass123"}


async def _login_as_admin(client: AsyncClient) -> None:
    await client.post("/api/v1/auth/login", json=ADMIN_LOGIN)


async def _login_as_operatore(client: AsyncClient) -> None:
    await client.post("/api/v1/auth/login", json=OPERATORE_LOGIN)


class TestSuppliersList:
    async def test_list_empty(self, client: AsyncClient, admin_user):
        """Listing suppliers when none exist returns empty list."""
        await _login_as_admin(client)
        response = await client.get("/api/v1/suppliers")
        assert response.status_code == 200
        assert response.json() == []

    async def test_list_with_data(self, client: AsyncClient, admin_user, db_session):
        """Listing suppliers returns created suppliers."""
        from app.models import Supplier

        await _login_as_admin(client)
        s1 = Supplier(name="Fornitore Uno", contact="info@uno.it")
        s2 = Supplier(name="Fornitore Due", contact=None)
        db_session.add_all([s1, s2])
        await db_session.commit()

        response = await client.get("/api/v1/suppliers")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 2
        names = {d["name"] for d in data}
        assert names == {"Fornitore Uno", "Fornitore Due"}

    async def test_list_search_filter(self, client: AsyncClient, admin_user, db_session):
        """Search filter matches supplier name case-insensitively."""
        from app.models import Supplier

        await _login_as_admin(client)
        db_session.add(Supplier(name="Fornitore Alfa", contact=None))
        db_session.add(Supplier(name="Fornitore Beta", contact=None))
        db_session.add(Supplier(name="Altro Fornitore", contact=None))
        await db_session.commit()

        response = await client.get("/api/v1/suppliers?search=alfa")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["name"] == "Fornitore Alfa"

    async def test_list_pagination(self, client: AsyncClient, admin_user, db_session):
        """Skip and limit parameters paginate results."""
        from app.models import Supplier

        await _login_as_admin(client)
        for i in range(5):
            db_session.add(Supplier(name=f"Fornitore {i}"))
        await db_session.commit()

        response = await client.get("/api/v1/suppliers?skip=2&limit=2")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 2
        assert data[0]["name"] == "Fornitore 2"
        assert data[1]["name"] == "Fornitore 3"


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
        from app.models import User, RoleEnum
        from app.auth.security import hash_password

        user = User(
            username="lettura_sync",
            password_hash=hash_password("pass"),
            role=RoleEnum.LETTURA,
            is_active=True,
        )
        db_session.add(user)
        await db_session.commit()

        await client.post(
            "/api/v1/auth/login",
            json={"username": "lettura_sync", "password": "pass"},
        )
        response = await client.get("/api/v1/suppliers")
        assert response.status_code == 200

    async def test_lettura_cannot_create_supplier(self, client: AsyncClient, db_session):
        """Lettura role cannot create suppliers (403)."""
        from app.models import User, RoleEnum
        from app.auth.security import hash_password

        user = User(
            username="lettura_sync2",
            password_hash=hash_password("pass"),
            role=RoleEnum.LETTURA,
            is_active=True,
        )
        db_session.add(user)
        await db_session.commit()

        await client.post(
            "/api/v1/auth/login",
            json={"username": "lettura_sync2", "password": "pass"},
        )
        response = await client.post(
            "/api/v1/suppliers",
            json={"name": "Nope"},
        )
        assert response.status_code == 403
