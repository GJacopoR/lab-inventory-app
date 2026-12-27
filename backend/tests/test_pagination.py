"""D30: liste paginate con ordinamento stabile (PR-4)."""
import pytest
from sqlalchemy import select

from app.models import Document, Lot, Product, Supplier
from .integrity_helpers import (
    REVIEW_BODY, _assert_insufficient, _document, _login, _lot, _move, _product, _stock, _uid,
)


@pytest.mark.asyncio
class TestStablePagination:
    async def _pages(self, client, url: str, params: dict, total: int, page: int = 3):
        ids = []
        for skip in range(0, total + page, page):
            r = await client.get(url, params={**params, "skip": skip, "limit": page})
            assert r.status_code == 200
            batch = [item["id"] for item in r.json()]
            ids.extend(batch)
            if len(batch) < page:
                break
        return ids

    async def test_products_suppliers_lots_movements_documents(self, client, admin_user, db_session):
        await _login(client)
        tag = _uid()
        created = {"products": [], "suppliers": [], "lots": [], "movements": [], "documents": []}
        owner = await _product(db_session, name=f"Pag owner {tag}")
        for i in range(7):
            p = Product(name=f"Pag {tag} {i}", sku=f"PG-{tag}-{i}", default_unit="kg")
            s = Supplier(name=f"Pag {tag} {i}")
            lot = Lot(product_id=owner.id, lot_number=f"PAG-{tag}-{i}", quantity=0)
            db_session.add_all([p, s, lot])
            await db_session.flush()
            created["products"].append(p.id)
            created["suppliers"].append(s.id)
            created["lots"].append(lot.id)
            created["movements"].append((await _move(client, owner.id, "IN", 1)).json()["id"])
            created["documents"].append((await _document(db_session, "saved")).id)
        await db_session.commit()
        doc_names = [d.file_name for d in (await db_session.execute(
            select(Document).where(Document.id.in_(created["documents"])))).scalars()]
        assert len(doc_names) == 7

        cases = {
            "products": ("/api/v1/products", {"search": f"Pag {tag}"}),
            "suppliers": ("/api/v1/suppliers", {"search": f"Pag {tag}"}),
            "lots": ("/api/v1/lots", {"product_id": owner.id}),
            "movements": ("/api/v1/movements", {"product_id": owner.id}),
        }
        for key, (url, params) in cases.items():
            ids = await self._pages(client, url, params, total=7)
            # Ordine per id, niente buchi; i movimenti dal più recente (D52).
            assert ids == sorted(created[key], reverse=key == "movements"), key
            assert len(ids) == len(set(ids)), key  # niente duplicati

        # Documenti: niente filtro per tag; si verifica l'ordine globale e l'assenza di duplicati.
        all_doc_ids = await self._pages(client, "/api/v1/documents", {}, total=10_000, page=100)
        assert all_doc_ids == sorted(all_doc_ids)
        assert len(all_doc_ids) == len(set(all_doc_ids))
        assert set(created["documents"]) <= set(all_doc_ids)
