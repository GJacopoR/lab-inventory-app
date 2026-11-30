"""Integration tests for Lot API endpoints."""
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


class TestLotsList:
    async def test_list_empty(self, client: AsyncClient, admin_user, db_session):
        """Listing lots returns created lots (DB may have pre-existing data)."""
        from app.models import Lot, Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test Empty", default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        lot = Lot(product_id=p.id, lot_number="LOT-EMPTY-UNIQUE", quantity=1.0)
        db_session.add(lot)
        await db_session.commit()

        response = await client.get("/api/v1/lots?search=LOT-EMPTY-UNIQUE")
        assert response.status_code == 200
        data = response.json()
        assert len(data) >= 1
        assert any(d["lot_number"] == "LOT-EMPTY-UNIQUE" for d in data)

    async def test_list_with_data(self, client: AsyncClient, admin_user, db_session):
        """Listing lots returns created lots (DB may have pre-existing data)."""
        from app.models import Lot, Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test WithData", default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        l1 = Lot(product_id=p.id, lot_number="LOT-WITH-001", quantity=10.0)
        l2 = Lot(product_id=p.id, lot_number="LOT-WITH-002", quantity=5.0)
        db_session.add_all([l1, l2])
        await db_session.commit()

        response = await client.get("/api/v1/lots?search=LOT-WITH")
        assert response.status_code == 200
        data = response.json()
        numbers = {d["lot_number"] for d in data}
        assert "LOT-WITH-001" in numbers
        assert "LOT-WITH-002" in numbers

    async def test_list_search_filter(self, client: AsyncClient, admin_user, db_session):
        """Search filter matches lot number case-insensitively (filtered to test data)."""
        from app.models import Lot, Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test Search", default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        alfa_name = _unique_name("LOT-SEARCH-ALFA")
        db_session.add(Lot(product_id=p.id, lot_number=alfa_name, quantity=1.0))
        db_session.add(Lot(product_id=p.id, lot_number=_unique_name("LOT-SEARCH-BETA"), quantity=1.0))
        db_session.add(Lot(product_id=p.id, lot_number="ALTRO", quantity=1.0))
        await db_session.commit()

        response = await client.get(f"/api/v1/lots?search={alfa_name}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["lot_number"] == alfa_name

    async def test_list_product_filter(self, client: AsyncClient, admin_user, db_session):
        """Filter by product_id returns matching lots."""
        from app.models import Lot, Product

        await _login_as_admin(client)
        p1 = Product(name="Prodotto A", default_unit="kg")
        p2 = Product(name="Prodotto B", default_unit="kg")
        db_session.add_all([p1, p2])
        await db_session.flush()
        db_session.add(Lot(product_id=p1.id, lot_number="LOT-A", quantity=1.0))
        db_session.add(Lot(product_id=p2.id, lot_number="LOT-B", quantity=1.0))
        await db_session.commit()

        response = await client.get(f"/api/v1/lots?product_id={p1.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["lot_number"] == "LOT-A"

    async def test_list_supplier_filter(self, client: AsyncClient, admin_user, db_session):
        """Filter by supplier_id returns matching lots."""
        from app.models import Lot, Product, Supplier

        await _login_as_admin(client)
        supplier = Supplier(name="Fornitore Test", contact=None)
        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add_all([supplier, p])
        await db_session.flush()
        db_session.add(Lot(product_id=p.id, supplier_id=supplier.id, lot_number="LOT-S", quantity=1.0))
        db_session.add(Lot(product_id=p.id, lot_number="LOT-NONE", quantity=1.0))
        await db_session.commit()

        response = await client.get(f"/api/v1/lots?supplier_id={supplier.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["lot_number"] == "LOT-S"

    async def test_list_pagination(self, client: AsyncClient, admin_user, db_session):
        """Skip and limit parameters paginate results (filtered to test data)."""
        from app.models import Lot, Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test Pagination", default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        for i in range(5):
            db_session.add(Lot(product_id=p.id, lot_number=f"LOT-PAG-{i}", quantity=float(i)))
        await db_session.commit()

        response = await client.get("/api/v1/lots?search=LOT-PAG&skip=2&limit=2")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 2
        assert data[0]["lot_number"] == "LOT-PAG-2"
        assert data[1]["lot_number"] == "LOT-PAG-3"


class TestLotsCRUD:
    async def test_create_lot(self, client: AsyncClient, admin_user, db_session):
        """POST /lots creates a lot and returns it."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/lots",
            json={
                "product_id": p.id,
                "lot_number": "LOT-001",
                "quantity": 10.5,
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["product_id"] == p.id
        assert data["lot_number"] == "LOT-001"
        assert data["quantity"] == 10.5
        assert data["supplier_id"] is None
        assert data["expiry_date"] is None
        assert "id" in data

    async def test_create_lot_with_supplier(self, client: AsyncClient, admin_user, db_session):
        """POST /lots with optional supplier_id creates a lot with supplier."""
        from app.models import Product, Supplier

        await _login_as_admin(client)
        supplier = Supplier(name="Fornitore Test", contact=None)
        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add_all([supplier, p])
        await db_session.flush()

        response = await client.post(
            "/api/v1/lots",
            json={
                "product_id": p.id,
                "supplier_id": supplier.id,
                "lot_number": "LOT-SUP",
                "quantity": 5.0,
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["supplier_id"] == supplier.id

    async def test_create_lot_quantity_zero_allowed(self, client: AsyncClient, admin_user, db_session):
        """POST /lots with quantity 0 is accepted."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/lots",
            json={
                "product_id": p.id,
                "lot_number": "LOT-ZERO",
                "quantity": 0,
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["quantity"] == 0.0

    async def test_create_lot_past_expiry_date_allowed(self, client: AsyncClient, admin_user, db_session):
        """POST /lots with past expiry_date is accepted."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/lots",
            json={
                "product_id": p.id,
                "lot_number": "LOT-EXPIRED",
                "quantity": 1.0,
                "expiry_date": "2020-01-01T00:00:00Z",
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["expiry_date"] is not None

    async def test_create_lot_missing_name(self, client: AsyncClient, admin_user, db_session):
        """POST /lots with empty lot_number returns 422."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/lots",
            json={
                "product_id": p.id,
                "lot_number": "",
                "quantity": 1.0,
            },
        )
        assert response.status_code == 422

    async def test_create_lot_negative_quantity(self, client: AsyncClient, admin_user, db_session):
        """POST /lots with negative quantity returns 422."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/lots",
            json={
                "product_id": p.id,
                "lot_number": "LOT-NEG",
                "quantity": -1.0,
            },
        )
        assert response.status_code == 422

    async def test_create_lot_invalid_product(self, client: AsyncClient, admin_user):
        """POST /lots with nonexistent product_id returns 400."""
        await _login_as_admin(client)
        response = await client.post(
            "/api/v1/lots",
            json={
                "product_id": 99999,
                "lot_number": "LOT-BAD",
                "quantity": 1.0,
            },
        )
        assert response.status_code == 400

    async def test_create_lot_invalid_supplier(self, client: AsyncClient, admin_user, db_session):
        """POST /lots with nonexistent supplier_id returns 400."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/lots",
            json={
                "product_id": p.id,
                "supplier_id": 99999,
                "lot_number": "LOT-BAD-SUP",
                "quantity": 1.0,
            },
        )
        assert response.status_code == 400

    async def test_get_lot(self, client: AsyncClient, admin_user, db_session):
        """GET /lots/{id} returns the lot."""
        from app.models import Lot, Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        lot = Lot(product_id=p.id, lot_number="LOT-GET", quantity=3.0)
        db_session.add(lot)
        await db_session.commit()
        await db_session.refresh(lot)

        response = await client.get(f"/api/v1/lots/{lot.id}")
        assert response.status_code == 200
        data = response.json()
        assert data["id"] == lot.id
        assert data["lot_number"] == "LOT-GET"

    async def test_get_lot_not_found(self, client: AsyncClient, admin_user):
        """GET /lots/{id} for nonexistent ID returns 404."""
        await _login_as_admin(client)
        response = await client.get("/api/v1/lots/99999")
        assert response.status_code == 404

    async def test_update_lot(self, client: AsyncClient, admin_user, db_session):
        """PATCH /lots/{id} updates fields."""
        from app.models import Lot, Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        lot = Lot(product_id=p.id, lot_number="LOT-ORIG", quantity=1.0)
        db_session.add(lot)
        await db_session.commit()
        await db_session.refresh(lot)

        response = await client.patch(
            f"/api/v1/lots/{lot.id}",
            json={"lot_number": "LOT-UPD", "quantity": 7.5},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["lot_number"] == "LOT-UPD"
        assert data["quantity"] == 7.5

    async def test_delete_lot(self, client: AsyncClient, admin_user, db_session):
        """DELETE /lots/{id} removes the lot."""
        from app.models import Lot, Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        lot = Lot(product_id=p.id, lot_number="LOT-DEL", quantity=1.0)
        db_session.add(lot)
        await db_session.commit()
        await db_session.refresh(lot)

        response = await client.delete(f"/api/v1/lots/{lot.id}")
        assert response.status_code == 204

        response = await client.get(f"/api/v1/lots/{lot.id}")
        assert response.status_code == 404


class TestLotsPermissions:
    async def test_lettura_can_read_lots(self, client: AsyncClient, db_session):
        """Lettura role can list lots."""
        from sqlalchemy import select
        from app.models import User, RoleEnum, Lot, Product
        from app.auth.security import hash_password

        result = await db_session.execute(select(User).where(User.username == "lettura_lot"))
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_lot",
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

        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        db_session.add(Lot(product_id=p.id, lot_number="LOT-R", quantity=1.0))
        await db_session.commit()

        await client.post(
            "/api/v1/auth/login",
            json={"username": "lettura_lot", "password": "pass"},
        )
        response = await client.get("/api/v1/lots")
        assert response.status_code == 200

    async def test_lettura_cannot_create_lot(self, client: AsyncClient, db_session):
        """Lettura role cannot create lots (403)."""
        from sqlalchemy import select
        from app.models import User, RoleEnum, Product
        from app.auth.security import hash_password

        result = await db_session.execute(select(User).where(User.username == "lettura_lot2"))
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_lot2",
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

        p = Product(name="Prodotto Test", default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        await db_session.commit()

        await client.post(
            "/api/v1/auth/login",
            json={"username": "lettura_lot2", "password": "pass"},
        )
        response = await client.post(
            "/api/v1/lots",
            json={
                "product_id": p.id,
                "lot_number": "LOT-NOPE",
                "quantity": 1.0,
            },
        )
        assert response.status_code == 403

    async def test_operatore_can_create_lot(self, client: AsyncClient, db_session, test_user):
        """Operatore role can create lots."""
        from app.models import Product

        await client.post(
            "/api/v1/auth/login",
            json=OPERATORE_LOGIN,
        )
        response = await client.post(
            "/api/v1/lots",
            json={
                "product_id": 1,
                "lot_number": "LOT-OP",
                "quantity": 1.0,
            },
        )
        # product_id 1 may not exist -> 400, but permission (403) must not be returned
        assert response.status_code != 403
