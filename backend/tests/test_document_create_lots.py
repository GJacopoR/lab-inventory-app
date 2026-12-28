"""Create-lots endpoint tests (M1B-B-SYNC-14C).

Test di backend per POST /documents/{id}/create-lots. OCR non necessario:
il documento viene creato direttamente in DB in stato 'reviewed'.
"""
import json
import uuid
from datetime import datetime, timezone
from unittest.mock import patch

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.config import settings
from app.database import get_db
from app.main import app
from app.models import Document, Lot, Movement, Product, RoleEnum, Supplier, User
from app.auth.security import hash_password
from app.storage import ensure_upload_dir

ADMIN_LOGIN = {"username": "admin", "password": "adminpass123"}


async def _login_as_admin(client: AsyncClient) -> None:
    await client.post("/api/v1/auth/login", json=ADMIN_LOGIN)


async def _make_product(db_session, name: str = "Prodotto esistente", unit: str = "kg") -> Product:
    p = Product(name=name, sku=f"SKU-{uuid.uuid4().hex[:8]}", default_unit=unit)
    db_session.add(p)
    await db_session.commit()
    await db_session.refresh(p)
    return p


async def _make_supplier(db_session, name: str = "Fornitore test") -> Supplier:
    s = Supplier(name=name, contact="contatto@test.it")
    db_session.add(s)
    await db_session.commit()
    await db_session.refresh(s)
    return s


@pytest.fixture
async def reviewed_document(db_session) -> Document:
    """Documento in stato 'reviewed' con OCR e review già fatti."""
    storage_filename = f"test_lots_{uuid.uuid4().hex}.pdf"
    upload_dir = ensure_upload_dir()
    import os as _os
    _os.makedirs(upload_dir, exist_ok=True)
    full_path = _os.path.join(upload_dir, storage_filename)
    with open(full_path, "wb") as f:
        f.write(b"%PDF-1.4 dummy create-lots test file")

    doc = Document(
        file_name="test_create_lots.pdf",
        stored_filename=storage_filename,
        storage_path=f"uploads/{storage_filename}",
        mime_type="application/pdf",
        file_size=_os.path.getsize(full_path),
        file_hash="sha256:create-lots-dummy",
        status="reviewed",
        raw_text="DDT-2024-001\nEurofish Napoli S.r.l.",
        ocr_header_json=json.dumps({"documentNumber": "DDT-2024-001"}),
        ocr_items_json=json.dumps([{"id": "i1", "productName": "Branzino"}]),
        ocr_engine="paddleocr",
        ocr_processing_ms=100,
        reviewed_header_json=json.dumps({"documentNumber": "DDT-2024-001"}),
        reviewed_items_json=json.dumps([{"id": "i1", "productName": "Branzino"}]),
        review_version=1,
        reviewed_at=datetime.now(timezone.utc),
    )
    db_session.add(doc)
    await db_session.commit()
    await db_session.refresh(doc)
    yield doc
    try:
        _os.remove(full_path)
    except OSError:
        pass


class TestCreateLotsUnits:
    """D47: lotto e movimento sono nell'unità del prodotto, non in quella della riga."""

    async def _create(self, client: AsyncClient, document: Document, items: list) -> object:
        return await client.post(f"/api/v1/documents/{document.id}/create-lots", json={"items": items})

    async def test_grams_on_a_kg_product(self, client: AsyncClient, admin_user, db_session, reviewed_document: Document):
        await _login_as_admin(client)
        burro = await _make_product(db_session, "Burro", "kg")
        latte = await _make_product(db_session, "Latte", "Litri")
        r = await self._create(client, reviewed_document, [
            {"lineIndex": 0, "noExpiry": True, "productId": burro.id, "lotNumber": "B1", "quantity": 500, "unit": "g"},
            {"lineIndex": 1, "noExpiry": True, "productId": latte.id, "lotNumber": "L1", "quantity": 1500, "unit": "ml"},
            {"lineIndex": 2, "noExpiry": True, "newProduct": {"name": "Zafferano", "unit": "Kg"}, "lotNumber": "Z1", "quantity": 2, "unit": "g"},
        ])
        assert r.status_code == 201, r.text
        lots = r.json()["createdLots"]
        assert [(x["quantity"], x["unit"]) for x in lots] == [(0.5, "kg"), (1.5, "Litri"), (0.002, "kg")]
        assert [m["quantity"] for m in r.json()["createdMovements"]] == [0.5, 1.5, 0.002]

        stock = (await client.get("/api/v1/inventory?search=Burro")).json()
        assert [(s["total_quantity"], s["unit"]) for s in stock] == [(0.5, "kg")]
        note = (await client.get(f"/api/v1/movements/{r.json()['createdMovements'][0]['movementId']}")).json()["note"]
        assert "500 g nel documento" in note
        zafferano = (await client.get(f"/api/v1/products/{r.json()['createdProducts'][0]['productId']}")).json()
        assert zafferano["default_unit"] == "kg"

    @pytest.mark.parametrize("unit, row, code, text", [
        ("kg", {"quantity": 20, "unit": "pz"}, "unit_mismatch", "non si può convertire"),
        ("l", {"quantity": 1, "unit": "kg"}, "unit_mismatch", "non si può convertire"),
        ("kg", {"quantity": 0.5, "unit": "g"}, "unit_mismatch", "più di 3 decimali"),
    ])
    async def test_not_convertible_creates_nothing(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document, unit, row, code, text
    ):
        await _login_as_admin(client)
        ok = await _make_product(db_session, "Farina", "kg")
        product = await _make_product(db_session, "Prodotto", unit)
        # Da qui la sessione vera dell'app (get_db, che annulla sugli errori): la fixture condivide
        # invece una sola sessione, dove le righe non confermate resterebbero visibili.
        app.dependency_overrides.pop(get_db, None)
        r = await self._create(client, reviewed_document, [
            {"lineIndex": 0, "noExpiry": True, "productId": ok.id, "lotNumber": "F1", "quantity": 1, "unit": "kg"},
            {"lineIndex": 1, "noExpiry": True, "productId": product.id, "lotNumber": "P1", **row},
        ])
        assert r.status_code == 422, r.text
        detail = r.json()["detail"]
        assert detail["code"] == code and detail["lineIndex"] == 1
        assert detail["message"].startswith("Riga 2: ") and text in detail["message"]
        assert (await client.get("/api/v1/lots")).json() == [], "rollback totale: nemmeno la riga valida"
        assert (await client.get(f"/api/v1/documents/{reviewed_document.id}")).json()["status"] == "reviewed"

    async def test_new_product_with_unknown_unit(self, client: AsyncClient, admin_user, db_session, reviewed_document: Document):
        await _login_as_admin(client)
        r = await self._create(client, reviewed_document, [
            {"lineIndex": 0, "noExpiry": True, "newProduct": {"name": "Uova", "unit": "cartoni"}, "lotNumber": "U1", "quantity": 3, "unit": "pz"},
        ])
        assert r.status_code == 422
        assert r.json()["detail"]["code"] == "invalid_unit" and r.json()["detail"]["lineIndex"] == 0
        assert (await client.get("/api/v1/products")).json() == []


class TestCreateLotsSuccess:
    async def test_create_lots_existing_products(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Creazione lotti da prodotti esistenti: 201, documento linked."""
        await _login_as_admin(client)
        product = await _make_product(db_session, "Branzino", "kg")

        response = await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        assert response.status_code == 200

        response = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 0,
                        "productId": product.id,
                        "lotNumber": "LOT-001",
                        "quantity": 10.5,
                        "unit": "kg",
                        "expiryDate": "2024-06-30",
                    }
                ]
            },
        )
        assert response.status_code == 201, response.text
        data = response.json()
        assert data["documentId"] == reviewed_document.id
        assert data["status"] == "linked"
        assert len(data["createdProducts"]) == 0
        assert len(data["createdLots"]) == 1
        assert len(data["createdMovements"]) == 1
        assert data["createdLots"][0]["lotNumber"] == "LOT-001"
        assert data["createdLots"][0]["quantity"] == 10.5
        assert data["createdMovements"][0]["type"] == "IN"
        assert data["createdMovements"][0]["quantity"] == 10.5

        # Verifica sul DB: documento linked.
        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as session:
            result = await session.execute(
                select(Document).where(Document.id == reviewed_document.id)
            )
            persisted = result.scalar_one()
            assert persisted.status == "linked"

            # Movimento con document_id.
            result = await session.execute(
                select(Movement).where(Movement.document_id == reviewed_document.id)
            )
            movements = result.scalars().all()
            assert len(movements) == 1
            assert movements[0].document_id == reviewed_document.id
            assert movements[0].type == "IN"

    async def test_create_lots_new_product(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Creazione lotto con newProduct: prodotto creato, lotto collegato."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )

        response = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 0, "noExpiry": True,
                        "newProduct": {
                            "name": "Novità Test",
                            "unit": "kg",
                            "sku": "NOV-001",
                        },
                        "lotNumber": "LOT-NEW",
                        "quantity": 3,
                        "unit": "kg",
                    }
                ]
            },
        )
        assert response.status_code == 201, response.text
        data = response.json()
        assert len(data["createdProducts"]) == 1
        assert data["createdProducts"][0]["name"] == "Novità Test"
        assert data["createdLots"][0]["lotNumber"] == "LOT-NEW"

        # Verifica prodotto creato sul DB (usa l'id restituito dalla risposta,
        # perché i nomi non sono unici tra run di test sul DB E2E persistente).
        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as session:
            new_product_id = data["createdProducts"][0]["productId"]
            result = await session.execute(
                select(Product).where(Product.id == new_product_id)
            )
            product = result.scalar_one_or_none()
            assert product is not None
            assert product.default_unit == "kg"
            assert product.name == "Novità Test"

    async def test_document_becomes_linked(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Dopo create-lots successo, documento passa a 'linked'."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        product = await _make_product(db_session, "P", "kg")

        await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 0, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-LINKED",
                        "quantity": 1,
                        "unit": "kg",
                    }
                ]
            },
        )

        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as session:
            result = await session.execute(
                select(Document).where(Document.id == reviewed_document.id)
            )
            persisted = result.scalar_one()
            assert persisted.status == "linked"

    async def test_lots_and_movements_visible_via_endpoints(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Lotti e movimenti visibili dagli endpoint esistenti (GET lots, GET movements?document_id)."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        product = await _make_product(db_session, "VIS", "kg")
        supplier = await _make_supplier(db_session)

        await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "supplierId": supplier.id,
                "items": [
                    {
                        "lineIndex": 0, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-VIS",
                        "quantity": 7,
                        "unit": "kg",
                    }
                ]
            },
        )

        # GET /lots filtra per prodotto.
        response = await client.get(f"/api/v1/lots?product_id={product.id}")
        assert response.status_code == 200
        lots = response.json()
        assert any(l["lot_number"] == "LOT-VIS" for l in lots)

        # GET /movements filtra per document_id.
        response = await client.get(f"/api/v1/movements?document_id={reviewed_document.id}")
        assert response.status_code == 200
        movements = response.json()
        assert len(movements) == 1
        assert movements[0]["document_id"] == reviewed_document.id
        assert movements[0]["type"] == "IN"


class TestCreateLotsErrors:
    async def test_document_not_reviewed_409(
        self, client: AsyncClient, admin_user, db_session
    ):
        """Documento non in stato 'reviewed': 409."""
        await _login_as_admin(client)
        storage_filename = f"test_norev_{uuid.uuid4().hex}.pdf"
        upload_dir = ensure_upload_dir()
        import os as _os
        _os.makedirs(upload_dir, exist_ok=True)
        full_path = _os.path.join(upload_dir, storage_filename)
        with open(full_path, "wb") as f:
            f.write(b"%PDF-1.4 dummy")

        doc = Document(
            file_name="test_norev.pdf",
            stored_filename=storage_filename,
            storage_path=f"uploads/{storage_filename}",
            mime_type="application/pdf",
            file_size=_os.path.getsize(full_path),
            file_hash="sha256:norev",
            status="draft",
        )
        db_session.add(doc)
        await db_session.commit()
        await db_session.refresh(doc)
        try:
            product = await _make_product(db_session, "P", "kg")
            response = await client.post(
                f"/api/v1/documents/{doc.id}/create-lots",
                json={
                    "items": [
                        {
                            "lineIndex": 0, "noExpiry": True,
                            "productId": product.id,
                            "lotNumber": "LOT-X",
                            "quantity": 1,
                            "unit": "kg",
                        }
                    ]
                },
            )
            assert response.status_code == 409, response.text
        finally:
            try:
                _os.remove(full_path)
            except OSError:
                pass

    async def test_document_not_found_404(
        self, client: AsyncClient, admin_user
    ):
        """Documento inesistente: 404."""
        await _login_as_admin(client)
        response = await client.post(
            "/api/v1/documents/999999/create-lots",
            json={"items": []},
        )
        assert response.status_code == 404

    async def test_already_linked_idempotent(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Documento già 'linked': seconda chiamata 200, nessun doppione."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        product = await _make_product(db_session, "IDEMP", "kg")

        # Prima chiamata: crea.
        r1 = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 0, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-IDEM",
                        "quantity": 2,
                        "unit": "kg",
                    }
                ]
            },
        )
        assert r1.status_code == 201

        # Seconda chiamata: documento già linked, restituisce esistente (200).
        r2 = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 0, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-IDEM",
                        "quantity": 2,
                        "unit": "kg",
                    }
                ]
            },
        )
        assert r2.status_code == 200, r2.text
        assert r2.json()["status"] == "linked"

        # Nessun doppione: un solo lotto.
        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as session:
            result = await session.execute(
                select(Lot).where(Lot.product_id == product.id, Lot.lot_number == "LOT-IDEM")
            )
            assert len(result.scalars().all()) == 1

    async def test_stock_not_doubled(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Stock non raddoppiato: un lotto = un movimento IN, quantità corretta."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        product = await _make_product(db_session, "StockProd", "kg")

        r = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 0, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-STOCK",
                        "quantity": 10.5,
                        "unit": "kg",
                    }
                ]
            },
        )
        assert r.status_code == 201, r.text

        # Verifica stock via endpoint esistente (somma IN - OUT per lotto).
        r_stock = await client.get(f"/api/v1/movements/stock?lot_id={r.json()['createdLots'][0]['lotId']}")
        assert r_stock.status_code == 200
        stock_rows = r_stock.json()
        assert len(stock_rows) == 1
        assert stock_rows[0]["quantity"] == 10.5  # 10.5 IN, 0 OUT
        assert stock_rows[0]["movements_count"] == 1

        # Verifica che ci sia un solo movimento IN con document_id corretto.
        r_mov = await client.get(f"/api/v1/movements?document_id={reviewed_document.id}")
        assert r_mov.status_code == 200
        movs = r_mov.json()
        assert len(movs) == 1
        assert movs[0]["type"] == "IN"
        assert movs[0]["quantity"] == 10.5
        assert movs[0]["document_id"] == reviewed_document.id

    async def test_duplicate_lot_same_request_409(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Due righe stessa richiesta con stesso (productId, lotNumber): 409, nessun lotto creato."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        product = await _make_product(db_session, "DUPREQ", "kg")

        r = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 0, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-DUP-REQ",
                        "quantity": 5,
                        "unit": "kg",
                    },
                    {
                        "lineIndex": 1, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-DUP-REQ",
                        "quantity": 3,
                        "unit": "kg",
                    },
                ]
            },
        )
        assert r.status_code == 409, r.text

        # Nessun lotto creato (rollback totale).
        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as session:
            result = await session.execute(
                select(Lot).where(Lot.product_id == product.id, Lot.lot_number == "LOT-DUP-REQ")
            )
            assert len(result.scalars().all()) == 0
            result = await session.execute(
                select(Document).where(Document.id == reviewed_document.id)
            )
            doc = result.scalar_one()
            assert doc.status == "reviewed"

    async def test_rollback_on_invalid_second_row(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Seconda riga invalida: rollback totale, nessuno lotto/prodotto, stato invariato."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        product = await _make_product(db_session, "ROLLBACK", "kg")

        response = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 0, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-ROLLBACK-OK",
                        "quantity": 5,
                        "unit": "kg",
                    },
                    {
                        "lineIndex": 1, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-ROLLBACK-BAD",
                        "quantity": 0,
                        "unit": "kg",
                    },
                ]
            },
        )
        assert response.status_code == 422, response.text

        # Verifica rollback: nessun lotto, nessun nuovo prodotto, stato ancora reviewed.
        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as session:
            result = await session.execute(
                select(Lot).where(Lot.product_id == product.id)
            )
            assert len(result.scalars().all()) == 0

            result = await session.execute(
                select(Document).where(Document.id == reviewed_document.id)
            )
            doc = result.scalar_one()
            assert doc.status == "reviewed"

    async def test_duplicate_lot_409_with_lineindex(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Lotto già esistente per (prodotto, numero lotto): 409 con lineIndex."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        product = await _make_product(db_session, "DUP", "kg")
        # Crea lotto esistente.
        existing = Lot(
            product_id=product.id,
            lot_number="LOT-DUP-EXIST",
            quantity=1,
        )
        db_session.add(existing)
        await db_session.commit()

        response = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 3, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-DUP-EXIST",
                        "quantity": 1,
                        "unit": "kg",
                    }
                ]
            },
        )
        assert response.status_code == 409, response.text
        # Righe contate da 1, come le schede della revisione (D51): lineIndex 3 è la "Riga 4".
        assert response.json()["detail"] == "Riga 4: lotto già esistente 'LOT-DUP-EXIST'"

        # Nessun nuovo lotto creato.
        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as session:
            result = await session.execute(
                select(Lot).where(Lot.product_id == product.id, Lot.lot_number == "LOT-DUP-EXIST")
            )
            assert len(result.scalars().all()) == 1
            result = await session.execute(
                select(Document).where(Document.id == reviewed_document.id)
            )
            doc = result.scalar_one()
            assert doc.status == "reviewed"

    async def test_quantity_zero_422(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Quantity <= 0: 422 con lineIndex."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        product = await _make_product(db_session, "QTY", "kg")

        response = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 2, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-QTY",
                        "quantity": 0,
                        "unit": "kg",
                    }
                ]
            },
        )
        assert response.status_code == 422, response.text

    async def test_invalid_unit_422(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Unit non valida: 422 con lineIndex."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        product = await _make_product(db_session, "UNIT", "kg")

        response = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 4, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-UNIT",
                        "quantity": 1,
                        "unit": "xyz",
                    }
                ]
            },
        )
        assert response.status_code == 422, response.text

    async def test_invalid_expirydate_422(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Data di scadenza non valida: 422 con lineIndex."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        product = await _make_product(db_session, "EXP", "kg")

        response = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 5,
                        "productId": product.id,
                        "lotNumber": "LOT-EXP",
                        "quantity": 1,
                        "unit": "kg",
                        "expiryDate": "non-è-una-data",
                    }
                ]
            },
        )
        assert response.status_code == 422, response.text

    async def test_too_many_items_422(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Più di 500 item: 422."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        product = await _make_product(db_session, "MANY", "kg")
        items = [
            {
                "lineIndex": i, "noExpiry": True,
                "productId": product.id,
                "lotNumber": f"LOT-MANY-{i}",
                "quantity": 1,
                "unit": "kg",
            }
            for i in range(501)
        ]
        response = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={"items": items},
        )
        assert response.status_code == 422, response.text

    async def test_unauthorized_401(
        self, client: AsyncClient, reviewed_document: Document
    ):
        """Senza autenticazione: 401."""
        response = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={"items": []},
        )
        assert response.status_code == 401

    async def test_forbidden_403(
        self, client: AsyncClient, db_session, reviewed_document: Document
    ):
        """Ruolo lettura: 403."""
        # Crea utente lettura.
        from sqlalchemy import select as _select
        result = await db_session.execute(
            _select(User).where(User.username == "lettura_create_lots")
        )
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura_create_lots",
                password_hash=hash_password("pass"),
                role=RoleEnum.LETTURA,
                is_active=True,
            )
            db_session.add(user)
            await db_session.commit()
        await client.post(
            "/api/v1/auth/login",
            json={"username": "lettura_create_lots", "password": "pass"},
        )

        product = await _make_product(db_session, "F", "kg")
        response = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots",
            json={
                "items": [
                    {
                        "lineIndex": 0, "noExpiry": True,
                        "productId": product.id,
                        "lotNumber": "LOT-FORB",
                        "quantity": 1,
                        "unit": "kg",
                    }
                ]
            },
        )
        assert response.status_code == 403


class TestCreateLotsConcurrency:
    async def test_two_requests_same_document_no_duplicates(
        self, client: AsyncClient, admin_user, db_session, reviewed_document: Document
    ):
        """Due richieste sullo stesso documento: una crea, l'altra 200 (idempotente), nessun doppione."""
        await _login_as_admin(client)
        await client.put(
            f"/api/v1/documents/{reviewed_document.id}/review",
            json={
                "header": {"documentNumber": "DDT-2024-001"},
                "items": [{"id": "i1", "productName": "Branzino"}],
                "version": 1,
            },
        )
        product = await _make_product(db_session, "CONC", "kg")

        body = {
            "items": [
                {
                    "lineIndex": 0, "noExpiry": True,
                    "productId": product.id,
                    "lotNumber": "LOT-CONC",
                    "quantity": 1,
                    "unit": "kg",
                }
            ]
        }

        r1 = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots", json=body
        )
        assert r1.status_code == 201, r1.text

        r2 = await client.post(
            f"/api/v1/documents/{reviewed_document.id}/create-lots", json=body
        )
        assert r2.status_code == 200, r2.text
        assert r2.json()["status"] == "linked"

        from app.database import AsyncSessionLocal
        async with AsyncSessionLocal() as session:
            result = await session.execute(
                select(Lot).where(Lot.product_id == product.id, Lot.lot_number == "LOT-CONC")
            )
            assert len(result.scalars().all()) == 1
