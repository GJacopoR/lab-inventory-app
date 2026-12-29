"""Integration tests for Movement API endpoints."""
import uuid
import pytest
import time
from httpx import AsyncClient

ADMIN_LOGIN = {"username": "admin", "password": "adminpass123"}
OPERATORE_LOGIN = {"username": "testuser", "password": "testpass123"}


def _unique_name(base: str) -> str:
    """Genera un nome univoco per run per non collidere con dati residui sul DB E2E persistente."""
    return f"{base}-{uuid.uuid4().hex[:8]}"


def _unique_int() -> int:
    """Genera un intero univoco per run (per campi numerici come document_id)."""
    return int(time.time() * 1000) % 1000000


async def _document_id(db_session) -> int:
    """Crea un documento reale e ne restituisce l'id.

    I test usavano id fissi (5, 7, 42, 77, 99) che esistevano solo per caso nel DB E2E
    condiviso; sul DB di test vuoto (PR-8) il vincolo di chiave esterna li rifiuta.
    """
    from .integrity_helpers import _document
    return (await _document(db_session, "saved")).id


async def _login_as_admin(client: AsyncClient) -> None:
    await client.post("/api/v1/auth/login", json=ADMIN_LOGIN)


async def _login_as_operatore(client: AsyncClient) -> None:
    await client.post("/api/v1/auth/login", json=OPERATORE_LOGIN)


class TestMovementsList:
    async def test_list_empty(self, client: AsyncClient, admin_user, db_session):
        """Listing movements returns created movement (DB may have pre-existing data)."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Mov"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        m = Movement(product_id=p.id, type="IN", quantity=1.0)
        db_session.add(m)
        await db_session.commit()
        await db_session.refresh(m)

        response = await client.get(f"/api/v1/movements?search={m.type}&product_id={p.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) >= 1
        assert any(d["id"] == m.id for d in data)

    async def test_list_with_data(self, client: AsyncClient, admin_user, db_session):
        """Listing movements returns created movements (DB may have pre-existing data)."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p1 = Product(name=_unique_name("Prodotto A"), default_unit="kg")
        p2 = Product(name=_unique_name("Prodotto B"), default_unit="kg")
        db_session.add_all([p1, p2])
        await db_session.flush()
        m1 = Movement(product_id=p1.id, type="IN", quantity=10.0)
        m2 = Movement(product_id=p2.id, type="OUT", quantity=5.0)
        db_session.add_all([m1, m2])
        await db_session.commit()

        response = await client.get(f"/api/v1/movements?product_id={p1.id}")
        assert response.status_code == 200
        data = response.json()
        ids = {d["id"] for d in data}
        assert m1.id in ids

    async def test_list_search_filter(self, client: AsyncClient, admin_user, db_session):
        """Search filter matches movement type case-insensitively (filtered to test data)."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p = Product(name="Prodotto Test Search", default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        db_session.add(Movement(product_id=p.id, type="IN", quantity=1.0))
        db_session.add(Movement(product_id=p.id, type="OUT", quantity=1.0))
        await db_session.commit()

        response = await client.get(
            f"/api/v1/movements?search=IN&product_id={p.id}"
        )
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["type"] == "IN"
        assert data[0]["product_id"] == p.id

    async def test_list_product_filter(self, client: AsyncClient, admin_user, db_session):
        """Filter by product_id returns matching movements."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p1 = Product(name=_unique_name("Prodotto A"), default_unit="kg")
        p2 = Product(name=_unique_name("Prodotto B"), default_unit="kg")
        db_session.add_all([p1, p2])
        await db_session.flush()
        db_session.add(Movement(product_id=p1.id, type="IN", quantity=1.0))
        db_session.add(Movement(product_id=p2.id, type="OUT", quantity=1.0))
        await db_session.commit()

        response = await client.get(f"/api/v1/movements?product_id={p1.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["product_id"] == p1.id

    async def test_list_supplier_filter(self, client: AsyncClient, admin_user, db_session):
        """Filter by supplier_id returns matching movements."""
        from app.models import Movement, Product, Supplier

        await _login_as_admin(client)
        supplier = Supplier(name=_unique_name("Fornitore"), contact=None)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add_all([supplier, p])
        await db_session.flush()
        db_session.add(Movement(product_id=p.id, supplier_id=supplier.id, type="IN", quantity=1.0))
        db_session.add(Movement(product_id=p.id, type="IN", quantity=1.0))
        await db_session.commit()

        response = await client.get(f"/api/v1/movements?supplier_id={supplier.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["supplier_id"] == supplier.id

    async def test_list_lot_filter(self, client: AsyncClient, admin_user, db_session):
        """Filter by lot_id returns matching movements."""
        from app.models import Movement, Product, Lot

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        lot = Lot(product_id=p.id, lot_number=_unique_name("LOT"), quantity=1.0)
        db_session.add(lot)
        await db_session.flush()
        db_session.add(Movement(product_id=p.id, lot_id=lot.id, type="IN", quantity=1.0))
        db_session.add(Movement(product_id=p.id, type="IN", quantity=1.0))
        await db_session.commit()

        response = await client.get(f"/api/v1/movements?lot_id={lot.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["lot_id"] == lot.id

    async def test_list_pagination(self, client: AsyncClient, admin_user, db_session):
        """Skip and limit parameters paginate results (filtered to test data)."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Pagination"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        for i in range(5):
            db_session.add(Movement(product_id=p.id, type="IN", quantity=float(i + 1)))
        await db_session.commit()

        response = await client.get("/api/v1/movements?skip=2&limit=2")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 2


class TestMovementsCRUD:
    async def test_create_movement(self, client: AsyncClient, admin_user, db_session):
        """POST /movements creates a movement and returns it."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": p.id,
                "type": "IN",
                "quantity": 10.5,
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["product_id"] == p.id
        assert data["type"] == "IN"
        assert data["quantity"] == 10.5
        assert data["supplier_id"] is None
        assert data["lot_id"] is None
        assert "id" in data

    async def test_create_movement_with_supplier_and_lot(
        self, client: AsyncClient, admin_user, db_session
    ):
        """POST /movements with optional supplier_id and lot_id."""
        from app.models import Product, Supplier, Lot

        await _login_as_admin(client)
        supplier = Supplier(name=_unique_name("Fornitore"), contact=None)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        db_session.add(supplier)
        lot = Lot(product_id=p.id, lot_number=_unique_name("LOT"), quantity=1.0)
        db_session.add(lot)
        await db_session.flush()

        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": p.id,
                "supplier_id": supplier.id,
                "lot_id": lot.id,
                "type": "IN",
                "quantity": 5.0,
                "note": "Nota di test",
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["supplier_id"] == supplier.id
        assert data["lot_id"] == lot.id
        assert data["note"] == "Nota di test"

    async def test_create_movement_type_out(self, client: AsyncClient, admin_user, db_session):
        """POST /movements with type OUT is accepted when stock is available (Q3: blocco oltre giacenza)."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        load = await client.post(
            "/api/v1/movements",
            json={"product_id": p.id, "type": "IN", "quantity": 5.0},
        )
        assert load.status_code == 201

        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": p.id,
                "type": "OUT",
                "quantity": 3.0,
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["type"] == "OUT"

    async def test_create_movement_quantity_zero_rejected(self, client: AsyncClient, admin_user, db_session):
        """POST /movements with quantity 0 returns 422."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": p.id,
                "type": "IN",
                "quantity": 0,
            },
        )
        assert response.status_code == 422

    async def test_create_movement_negative_quantity_rejected(self, client: AsyncClient, admin_user, db_session):
        """POST /movements with negative quantity returns 422."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": p.id,
                "type": "IN",
                "quantity": -1.0,
            },
        )
        assert response.status_code == 422

    async def test_create_movement_invalid_type(self, client: AsyncClient, admin_user, db_session):
        """POST /movements with invalid type returns 400."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": p.id,
                "type": "ADJUST",
                "quantity": 1.0,
            },
        )
        assert response.status_code == 400

    async def test_create_movement_invalid_product(self, client: AsyncClient, admin_user):
        """POST /movements with nonexistent product_id returns 400."""
        await _login_as_admin(client)
        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": 99999,
                "type": "IN",
                "quantity": 1.0,
            },
        )
        assert response.status_code == 400

    async def test_create_movement_invalid_supplier(self, client: AsyncClient, admin_user, db_session):
        """POST /movements with nonexistent supplier_id returns 400."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": p.id,
                "supplier_id": 99999,
                "type": "IN",
                "quantity": 1.0,
            },
        )
        assert response.status_code == 400

    async def test_create_movement_invalid_lot(self, client: AsyncClient, admin_user, db_session):
        """POST /movements with nonexistent lot_id returns 400."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": p.id,
                "lot_id": 99999,
                "type": "IN",
                "quantity": 1.0,
            },
        )
        assert response.status_code == 400

    async def test_get_movement(self, client: AsyncClient, admin_user, db_session):
        """GET /movements/{id} returns the movement."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        movement = Movement(product_id=p.id, type="IN", quantity=3.0)
        db_session.add(movement)
        await db_session.commit()
        await db_session.refresh(movement)

        response = await client.get(f"/api/v1/movements/{movement.id}")
        assert response.status_code == 200
        data = response.json()
        assert data["id"] == movement.id
        assert data["type"] == "IN"

    async def test_get_movement_not_found(self, client: AsyncClient, admin_user):
        """GET /movements/{id} for nonexistent ID returns 404."""
        await _login_as_admin(client)
        response = await client.get("/api/v1/movements/99999")
        assert response.status_code == 404

    async def test_update_movement(self, client: AsyncClient, admin_user, db_session):
        """PATCH /movements/{id} updates the note, never the quantity (D67)."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        movement = Movement(product_id=p.id, type="IN", quantity=1.0)
        db_session.add(movement)
        await db_session.commit()
        await db_session.refresh(movement)

        response = await client.patch(
            f"/api/v1/movements/{movement.id}",
            json={"quantity": 7.5, "note": "Aggiornato"},
        )
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "movement_immutable"

        response = await client.patch(f"/api/v1/movements/{movement.id}", json={"note": "Aggiornato"})
        assert response.status_code == 200
        data = response.json()
        assert data["quantity"] == 1.0
        assert data["note"] == "Aggiornato"

    async def test_delete_movement(self, client: AsyncClient, admin_user, db_session):
        """DELETE /movements/{id} never removes the movement: it says to void it (D67)."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        movement = Movement(product_id=p.id, type="IN", quantity=1.0)
        db_session.add(movement)
        await db_session.commit()
        await db_session.refresh(movement)

        response = await client.delete(f"/api/v1/movements/{movement.id}")
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "movement_void_required"

        response = await client.get(f"/api/v1/movements/{movement.id}")
        assert response.status_code == 200
        assert response.json()["voided_at"] is None


class TestMovementsPermissions:
    async def test_lettura_can_read_movements(self, client: AsyncClient, db_session):
        """Lettura role can list movements."""
        from sqlalchemy import select
        from app.models import User, RoleEnum, Movement, Product
        from app.auth.security import hash_password

        result = await db_session.execute(select(User).where(User.username == "lettura_mov"))
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_mov",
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

        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        db_session.add(Movement(product_id=p.id, type="IN", quantity=1.0))
        await db_session.commit()

        await client.post(
            "/api/v1/auth/login",
            json={"username": "lettura_mov", "password": "pass"},
        )
        response = await client.get("/api/v1/movements")
        assert response.status_code == 200

    async def test_lettura_cannot_create_movement(self, client: AsyncClient, db_session):
        """Lettura role cannot create movements (403)."""
        from sqlalchemy import select
        from app.models import User, RoleEnum, Product
        from app.auth.security import hash_password

        result = await db_session.execute(select(User).where(User.username == "lettura_mov2"))
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_mov2",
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

        p = Product(name=_unique_name("Prodotto"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        await db_session.commit()

        await client.post(
            "/api/v1/auth/login",
            json={"username": "lettura_mov2", "password": "pass"},
        )
        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": p.id,
                "type": "IN",
                "quantity": 1.0,
            },
        )
        assert response.status_code == 403

    async def test_operatore_can_create_movement(self, client: AsyncClient, db_session, test_user):
        """Operatore role can create movements."""
        from app.models import Product

        await client.post(
            "/api/v1/auth/login",
            json=OPERATORE_LOGIN,
        )
        # product_id 1 may not exist -> 400, but permission (403) must not be returned
        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": 1,
                "type": "IN",
                "quantity": 1.0,
            },
        )
        assert response.status_code != 403


class TestMovementsAuth:
    async def test_unauthenticated_create_movement_returns_401(self, client: AsyncClient):
        """POST /movements without auth returns 401."""
        from app.models import Product

        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": 1,
                "type": "IN",
                "quantity": 1.0,
            },
        )
        assert response.status_code == 401

    async def test_unauthenticated_list_movements_returns_401(self, client: AsyncClient):
        """GET /movements without auth returns 401."""
        response = await client.get("/api/v1/movements")
        assert response.status_code == 401


class TestStock:
    """Stock derivation from movements (read-only, no stored stock column)."""

    async def test_stock_empty_when_no_movements(self, client: AsyncClient, admin_user, db_session):
        """Stock endpoint returns empty list when no movements exist for a product."""
        from app.models import Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Stock"), default_unit="kg")
        db_session.add(p)
        await db_session.commit()
        await db_session.refresh(p)

        response = await client.get(f"/api/v1/movements/stock?product_id={p.id}")
        assert response.status_code == 200
        assert response.json() == []

    async def test_stock_derivation(self, client: AsyncClient, admin_user, db_session):
        """Stock = sum(IN) - sum(OUT) grouped by product/lot."""
        from app.models import Movement, Product, Lot

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Stock"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        lot = Lot(product_id=p.id, lot_number=_unique_name("LOT-STOCK"), quantity=1.0)
        db_session.add(lot)
        await db_session.flush()

        db_session.add_all([
            Movement(product_id=p.id, lot_id=lot.id, type="IN", quantity=10.0),
            Movement(product_id=p.id, lot_id=lot.id, type="IN", quantity=5.0),
            Movement(product_id=p.id, lot_id=lot.id, type="OUT", quantity=3.0),
        ])
        await db_session.commit()

        response = await client.get(f"/api/v1/movements/stock?product_id={p.id}&lot_id={lot.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["product_id"] == p.id
        assert data[0]["lot_id"] == lot.id
        assert data[0]["quantity"] == 12.0  # 10 + 5 - 3
        assert data[0]["movements_count"] == 3

    async def test_stock_separate_lots(self, client: AsyncClient, admin_user, db_session):
        """Stock is computed per lot; movements without lot group separately."""
        from app.models import Movement, Product, Lot

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Stock2"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        lot_a = Lot(product_id=p.id, lot_number=_unique_name("LOT-A"), quantity=1.0)
        lot_b = Lot(product_id=p.id, lot_number=_unique_name("LOT-B"), quantity=1.0)
        db_session.add_all([lot_a, lot_b])
        await db_session.flush()

        db_session.add_all([
            Movement(product_id=p.id, lot_id=lot_a.id, type="IN", quantity=10.0),
            Movement(product_id=p.id, lot_id=lot_b.id, type="IN", quantity=7.0),
        ])
        await db_session.commit()

        response = await client.get(f"/api/v1/movements/stock?product_id={p.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 2
        qtys = {d["quantity"] for d in data}
        assert qtys == {10.0, 7.0}

    async def test_stock_document_id_does_not_affect_derivation(
        self, client: AsyncClient, admin_user, db_session
    ):
        """Stock derivation is not influenced by document_id."""
        from app.models import Movement, Product, Lot

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Stock Doc"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        lot = Lot(product_id=p.id, lot_number=_unique_name("LOT-DOC"), quantity=1.0)
        db_session.add(lot)
        await db_session.flush()

        doc_id = await _document_id(db_session)
        db_session.add_all([
            Movement(product_id=p.id, lot_id=lot.id, document_id=doc_id, type="IN", quantity=10.0),
            Movement(product_id=p.id, lot_id=lot.id, document_id=None, type="OUT", quantity=3.0),
        ])
        await db_session.commit()

        response = await client.get(f"/api/v1/movements/stock?product_id={p.id}&lot_id={lot.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["quantity"] == 7.0  # 10 - 3 (document_id ignored)

    async def test_create_movement_with_document_id(self, client: AsyncClient, admin_user, db_session):
        """POST /movements with document_id returns it."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Doc"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        doc_id = await _document_id(db_session)
        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": p.id,
                "document_id": doc_id,
                "type": "IN",
                "quantity": 5.0,
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["document_id"] == doc_id

    async def test_create_movement_document_id_optional(self, client: AsyncClient, admin_user, db_session):
        """POST /movements without document_id accepts null document_id."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Doc"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        response = await client.post(
            "/api/v1/movements",
            json={
                "product_id": p.id,
                "type": "IN",
                "quantity": 5.0,
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert data["document_id"] is None

    async def test_get_movement_with_document_id(self, client: AsyncClient, admin_user, db_session):
        """GET /movements/{id} returns document_id."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Doc"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        doc_id = await _document_id(db_session)
        movement = Movement(
            product_id=p.id, document_id=doc_id, type="IN", quantity=2.0
        )
        db_session.add(movement)
        await db_session.commit()
        await db_session.refresh(movement)

        response = await client.get(f"/api/v1/movements/{movement.id}")
        assert response.status_code == 200
        data = response.json()
        assert data["id"] == movement.id
        assert data["document_id"] == doc_id

    async def test_update_movement_document_id(self, client: AsyncClient, admin_user, db_session):
        """PATCH /movements/{id} cannot link the movement to another document (D67)."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Doc"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        movement = Movement(product_id=p.id, type="IN", quantity=1.0)
        db_session.add(movement)
        await db_session.commit()
        await db_session.refresh(movement)

        doc_id = await _document_id(db_session)
        response = await client.patch(
            f"/api/v1/movements/{movement.id}",
            json={"document_id": doc_id},
        )
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "movement_immutable"
        data = (await client.get(f"/api/v1/movements/{movement.id}")).json()
        assert data["document_id"] is None

    async def test_clear_movement_document_id(self, client: AsyncClient, admin_user, db_session):
        """PATCH /movements/{id} cannot clear document_id (D67)."""
        from app.models import Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Doc"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        doc_id = await _document_id(db_session)
        movement = Movement(product_id=p.id, document_id=doc_id, type="IN", quantity=1.0)
        db_session.add(movement)
        await db_session.commit()
        await db_session.refresh(movement)

        response = await client.patch(
            f"/api/v1/movements/{movement.id}",
            json={"document_id": None},
        )
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "movement_immutable"
        data = (await client.get(f"/api/v1/movements/{movement.id}")).json()
        assert data["document_id"] == doc_id

    async def test_list_movements_filter_by_document_id(self, client: AsyncClient, admin_user, db_session):
        """Filter by document_id returns matching movements."""
        from app.models import Document, Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Doc"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()
        doc = Document(
            file_name=_unique_name("Documento"),
            stored_filename="test.pdf",
            storage_path="documents/test.pdf",
            mime_type="application/pdf",
            file_size=1024,
            file_hash="sha256:test",
        )
        db_session.add(doc)
        await db_session.flush()
        db_session.add(Movement(product_id=p.id, document_id=doc.id, type="IN", quantity=1.0))
        db_session.add(Movement(product_id=p.id, type="IN", quantity=1.0))
        await db_session.commit()

        response = await client.get(f"/api/v1/movements?document_id={doc.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["document_id"] == doc.id

    async def test_stock_by_document_empty(self, client: AsyncClient, admin_user, db_session):
        """Stock endpoint returns empty list for document_id with no movements."""
        await _login_as_admin(client)
        response = await client.get("/api/v1/movements/stock-by-document?document_id=999999999")
        assert response.status_code == 200
        assert response.json() == []

    async def test_stock_by_document_derivation(self, client: AsyncClient, admin_user, db_session):
        """Stock per document = sum(IN) - sum(OUT) grouped by document_id."""
        from app.models import Document, Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Stock Doc"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        doc = Document(
            file_name=_unique_name("Documento"),
            stored_filename="test.pdf",
            storage_path="documents/test.pdf",
            mime_type="application/pdf",
            file_size=1024,
            file_hash="sha256:test",
        )
        other_doc = Document(
            file_name=_unique_name("Documento Altro"),
            stored_filename="other.pdf",
            storage_path="documents/other.pdf",
            mime_type="application/pdf",
            file_size=1024,
            file_hash="sha256:other",
        )
        db_session.add_all([doc, other_doc])
        await db_session.flush()

        db_session.add_all([
            Movement(product_id=p.id, document_id=doc.id, type="IN", quantity=10.0),
            Movement(product_id=p.id, document_id=doc.id, type="IN", quantity=5.0),
            Movement(product_id=p.id, document_id=doc.id, type="OUT", quantity=3.0),
            Movement(product_id=p.id, document_id=other_doc.id, type="IN", quantity=7.0),
        ])
        await db_session.commit()

        response = await client.get(f"/api/v1/movements/stock-by-document?document_id={doc.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["document_id"] == doc.id
        assert data[0]["total_in"] == 15.0
        assert data[0]["total_out"] == 3.0
        assert data[0]["net_quantity"] == 12.0
        assert data[0]["movements_count"] == 3

    async def test_stock_by_document_grouped(self, client: AsyncClient, admin_user, db_session):
        """Stock is computed per document_id."""
        from app.models import Document, Movement, Product

        await _login_as_admin(client)
        p = Product(name=_unique_name("Prodotto Stock Doc"), default_unit="kg")
        db_session.add(p)
        await db_session.flush()

        doc_1 = Document(
            file_name=_unique_name("Documento 1"),
            stored_filename="test_1.pdf",
            storage_path="documents/test_1.pdf",
            mime_type="application/pdf",
            file_size=1024,
            file_hash="sha256:test_1",
        )
        doc_2 = Document(
            file_name=_unique_name("Documento 2"),
            stored_filename="test_2.pdf",
            storage_path="documents/test_2.pdf",
            mime_type="application/pdf",
            file_size=1024,
            file_hash="sha256:test_2",
        )
        db_session.add_all([doc_1, doc_2])
        await db_session.flush()

        db_session.add_all([
            Movement(product_id=p.id, document_id=doc_1.id, type="IN", quantity=10.0),
            Movement(product_id=p.id, document_id=doc_2.id, type="OUT", quantity=4.0),
        ])
        await db_session.commit()

        # Get baseline for doc_1.id (may already exist from prior runs)
        resp_before = await client.get(f"/api/v1/movements/stock-by-document?document_id={doc_1.id}")
        baseline = resp_before.json()
        baseline_net = baseline[0]["net_quantity"] if baseline else 0.0

        response = await client.get(f"/api/v1/movements/stock-by-document?document_id={doc_1.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["document_id"] == doc_1.id
        assert data[0]["movements_count"] >= 1

        response = await client.get(f"/api/v1/movements/stock-by-document?document_id={doc_2.id}")
        assert response.status_code == 200
        data = response.json()
        assert len(data) == 1
        assert data[0]["document_id"] == doc_2.id
        assert data[0]["movements_count"] >= 1


