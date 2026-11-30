"""Integration tests for Product API endpoints."""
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


class TestProductsList:
    async def test_list_empty(self, client: AsyncClient, admin_user, db_session):
        """Listing products returns created product (DB may have pre-existing data)."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Vuoto"), sku=None, default_unit="kg")
        db_session.add(p)
        await db_session.commit()
        await db_session.refresh(p)

        response = await client.get(f"/api/v1/products?search={p.name}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) >= 1
        assert any(d["id"] == p.id for d in data)

    async def test_list_with_data(self, client: AsyncClient, admin_user, db_session):
        """Listing products returns created products (DB may have pre-existing data)."""
        from app.models import Product

        await _login_as_admin(client)
        prefix = _unique_name("Prodotto")
        p1 = Product(name=f"{prefix} Farina 00", sku=f"{prefix}-FAR-00", default_unit="kg")
        p2 = Product(name=f"{prefix} Zucchero", sku=None, default_unit="kg")
        db_session.add_all([p1, p2])
        await db_session.commit()

        response = await client.get(f"/api/v1/products?search={prefix}")
        assert response.status_code == 200
        data = response.json()
        names = {d["name"] for d in data}
        assert p1.name in names
        assert p2.name in names

    async def test_list_search_filter(self, client: AsyncClient, admin_user, db_session):
        """Search filter matches product name case-insensitively (filtered to test data)."""
        from app.models import Product

        await _login_as_admin(client)
        farina_name = _unique_name("Farina Integrale")
        db_session.add(Product(name=farina_name, default_unit="kg"))
        db_session.add(Product(name=_unique_name("Zucchero Semolato"), default_unit="kg"))
        db_session.add(Product(name="Sale Fino", default_unit="g"))
        await db_session.commit()

        response = await client.get(f"/api/v1/products?search={farina_name}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["name"] == farina_name

    async def test_list_supplier_filter(self, client: AsyncClient, admin_user, db_session):
        """Filter by default_supplier_id returns matching products."""
        from app.models import Product, Supplier

        await _login_as_admin(client)
        supplier = Supplier(name=_unique_name("Fornitore Prodotto"), contact=None)
        db_session.add(supplier)
        await db_session.flush()

        p1 = Product(name=_unique_name("Prodotto A"), default_unit="kg", default_supplier_id=supplier.id)
        p2 = Product(name=_unique_name("Prodotto B"), default_unit="kg")
        db_session.add_all([p1, p2])
        await db_session.commit()

        response = await client.get(f"/api/v1/products?supplier_id={supplier.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["name"] == p1.name

    async def test_list_pagination(self, client: AsyncClient, admin_user, db_session):
        """Skip and limit parameters paginate results (filtered to test data)."""
        from app.models import Product

        await _login_as_admin(client)
        prefix = _unique_name("Prodotto")
        for i in range(5):
            db_session.add(Product(name=f"{prefix} {i}", default_unit="kg"))
        await db_session.commit()

        response = await client.get(f"/api/v1/products?search={prefix}&skip=2&limit=2")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 2
        assert data[0]["name"] == f"{prefix} 2"
        assert data[1]["name"] == f"{prefix} 3"


class TestProductCRUD:
    async def test_create_product(self, client: AsyncClient, admin_user):
        """POST /products creates a product and returns it."""
        await _login_as_admin(client)
        response = await client.post(
            "/api/v1/products",
            json={
                "name": "Nuovo Prodotto",
                "sku": "NP-001",
                "default_unit": "l",
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["name"] == "Nuovo Prodotto"
        assert data["sku"] == "NP-001"
        assert data["default_unit"] == "l"
        assert "id" in data

    async def test_create_product_missing_name(self, client: AsyncClient, admin_user):
        """POST /products with empty name returns 422."""
        await _login_as_admin(client)
        response = await client.post(
            "/api/v1/products", json={"name": "", "default_unit": "kg"}
        )
        assert response.status_code == 422

    async def test_create_product_invalid_supplier(self, client: AsyncClient, admin_user):
        """POST /products with nonexistent supplier_id returns 400."""
        await _login_as_admin(client)
        response = await client.post(
            "/api/v1/products",
            json={"name": "Test", "default_unit": "kg", "default_supplier_id": 99999},
        )
        assert response.status_code == 400

    async def test_get_product(self, client: AsyncClient, admin_user, db_session):
        """GET /products/{id} returns the product."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name="Test Product", sku="TP-1", default_unit="kg")
        db_session.add(p)
        await db_session.commit()
        await db_session.refresh(p)

        response = await client.get(f"/api/v1/products/{p.id}")
        assert response.status_code == 200
        data = response.json()
        assert data["id"] == p.id
        assert data["name"] == "Test Product"

    async def test_get_product_not_found(self, client: AsyncClient, admin_user):
        """GET /products/{id} for nonexistent ID returns 404."""
        await _login_as_admin(client)
        response = await client.get("/api/v1/products/99999")
        assert response.status_code == 404

    async def test_update_product(self, client: AsyncClient, admin_user, db_session):
        """PATCH /products/{id} updates fields."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name="Original", default_unit="kg")
        db_session.add(p)
        await db_session.commit()
        await db_session.refresh(p)

        response = await client.patch(
            f"/api/v1/products/{p.id}",
            json={"name": "Updated", "default_unit": "l"},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["name"] == "Updated"
        assert data["default_unit"] == "l"

    async def test_delete_product(self, client: AsyncClient, admin_user, db_session):
        """DELETE /products/{id} removes the product."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name="To Delete", default_unit="kg")
        db_session.add(p)
        await db_session.commit()
        await db_session.refresh(p)

        response = await client.delete(f"/api/v1/products/{p.id}")
        assert response.status_code == 204

        response = await client.get(f"/api/v1/products/{p.id}")
        assert response.status_code == 404


class TestProductPermissions:
    async def test_lettura_can_read_products(self, client: AsyncClient, db_session):
        """Lettura role can list products."""
        from sqlalchemy import select
        from app.models import User, RoleEnum
        from app.auth.security import hash_password

        result = await db_session.execute(select(User).where(User.username == "lettura_prod"))
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_prod",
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
            json={"username": "lettura_prod", "password": "pass"},
        )
        response = await client.get("/api/v1/products")
        assert response.status_code == 200

    async def test_lettura_cannot_create_product(self, client: AsyncClient, db_session):
        """Lettura role cannot create products (403)."""
        from sqlalchemy import select
        from app.models import User, RoleEnum
        from app.auth.security import hash_password

        result = await db_session.execute(select(User).where(User.username == "lettura_prod2"))
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_prod2",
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
            json={"username": "lettura_prod2", "password": "pass"},
        )
        response = await client.post(
            "/api/v1/products",
            json={"name": "Nope", "default_unit": "kg"},
        )
        assert response.status_code == 403

    async def test_admin_can_delete_product(self, client: AsyncClient, admin_user, db_session):
        """Admin role can delete products."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name="Deletable", default_unit="kg")
        db_session.add(p)
        await db_session.commit()
        await db_session.refresh(p)

        response = await client.delete(f"/api/v1/products/{p.id}")
        assert response.status_code == 204
