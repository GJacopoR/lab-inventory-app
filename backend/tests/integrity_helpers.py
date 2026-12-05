"""Helper condivisi dai test di integrità del backend (PR-4 dell'audit M1B)."""
import json
import uuid
from datetime import datetime, timezone

import pytest
from httpx import AsyncClient

from app.models import Document, Lot, Product

ADMIN_LOGIN = {"username": "admin", "password": "adminpass123"}


def _uid() -> str:
    return uuid.uuid4().hex[:10]


async def _login(client: AsyncClient) -> None:
    r = await client.post("/api/v1/auth/login", json=ADMIN_LOGIN)
    assert r.status_code == 200, r.text


async def _product(db_session, name: str = "Prodotto integrità") -> Product:
    p = Product(name=f"{name} {_uid()}", sku=f"INT-{_uid()}", default_unit="kg")
    db_session.add(p)
    await db_session.commit()
    await db_session.refresh(p)
    return p


async def _lot(db_session, product: Product) -> Lot:
    lot = Lot(product_id=product.id, lot_number=f"L-{_uid()}", quantity=0)
    db_session.add(lot)
    await db_session.commit()
    await db_session.refresh(lot)
    return lot


async def _move(client: AsyncClient, product_id: int, type_: str, quantity: float, lot_id=None, **extra):
    body = {"product_id": product_id, "type": type_, "quantity": quantity, **extra}
    if lot_id is not None:
        body["lot_id"] = lot_id
    return await client.post("/api/v1/movements", json=body)


async def _stock(client: AsyncClient, product_id: int, lot_id=None) -> float:
    r = await client.get("/api/v1/movements/stock", params={"product_id": product_id})
    assert r.status_code == 200
    return sum(row["quantity"] for row in r.json() if row["lot_id"] == lot_id)


def _assert_insufficient(response, available: float, requested: float) -> None:
    assert response.status_code == 409, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "insufficient_stock"
    assert isinstance(detail["message"], str) and detail["message"]
    assert detail["available"] == pytest.approx(available)
    assert detail["requested"] == pytest.approx(requested)


async def _document(db_session, status: str, review_version: int = 1) -> Document:
    name = f"integrity_{_uid()}.pdf"
    doc = Document(
        file_name=name,
        stored_filename=name,
        storage_path=f"uploads/{name}",
        mime_type="application/pdf",
        file_size=10,
        file_hash="sha256:integrity",
        status=status,
        raw_text="DDT-1",
        ocr_header_json=json.dumps({"documentNumber": "DDT-1"}),
        ocr_items_json=json.dumps([{"id": "i1", "productName": "Branzino"}]),
        ocr_engine="paddleocr",
        ocr_processing_ms=10,
        reviewed_header_json=json.dumps({"documentNumber": "DDT-1"}),
        reviewed_items_json=json.dumps([{"id": "i1", "productName": "Branzino"}]),
        review_version=review_version,
        reviewed_at=datetime.now(timezone.utc),
    )
    db_session.add(doc)
    await db_session.commit()
    await db_session.refresh(doc)
    return doc


REVIEW_BODY = {"header": {"documentNumber": "DDT-ALTERATO"}, "items": [{"id": "i1", "productName": "Altro"}]}
