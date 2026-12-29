"""Inventario in sola lettura dal ledger dei movimenti (PR-6, audit D06).

La giacenza è quella di GET /movements/stock: IN − OUT per (prodotto, lotto) senza i movimenti
annullati (D67), arrotondata a 6 decimali. `Lot.quantity` non entra nel calcolo (resta scollegato, audit D08 → PR-9).
Aggregazione, ricerca, filtro scadenza e paginazione avvengono lato server, così la
pagina Inventario non deve scaricare l'intero catalogo né l'intero ledger.
"""
from datetime import timedelta
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import Numeric, and_, case, cast, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_capability
from app.database import get_db
from app.lab_time import lab_day_start, lab_today
from app.models import CapabilityEnum, Lot, Movement, Product, Supplier
from app.schemas.inventory import InventoryDetail, InventoryItem, InventoryLotRow

router = APIRouter(prefix="/inventory", tags=["inventory"])

STOCK_DECIMALS = 6
EXPIRING_DAYS = 30


def _stock_buckets(product_id: Optional[int] = None):
    """Subquery (product_id, lot_id, qty) con qty = IN − OUT per coppia prodotto/lotto."""
    signed = case((Movement.type == "IN", Movement.quantity), else_=-Movement.quantity)
    stmt = select(
        Movement.product_id.label("product_id"),
        Movement.lot_id.label("lot_id"),
        func.sum(signed).label("qty"),
    ).where(Movement.voided_at.is_(None))
    if product_id is not None:
        stmt = stmt.where(Movement.product_id == product_id)
    return stmt.group_by(Movement.product_id, Movement.lot_id).subquery()


def _rounded(expr):
    return func.round(cast(expr, Numeric), STOCK_DECIMALS)


@router.get("", response_model=List[InventoryItem])
async def list_inventory(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    search: Optional[str] = Query(None, description="Cerca nel nome o nello SKU del prodotto"),
    expiry: Literal["all", "expiring", "expired"] = Query(
        "all", description="expired: lotto con giacenza già scaduto; expiring: scadenza entro 30 giorni"
    ),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
) -> List[InventoryItem]:
    """Prodotti con giacenza derivata positiva, ordinati per nome e id.

    `lot_count` ed `earliest_expiry` considerano solo i lotti con giacenza positiva.
    """
    b = _stock_buckets()
    total = func.sum(b.c.qty)
    positive_lot = and_(b.c.lot_id.isnot(None), _rounded(b.c.qty) > 0)
    earliest = func.min(Lot.expiry_date).filter(positive_lot)

    stmt = (
        select(
            Product.id,
            Product.name,
            Product.sku,
            Product.default_unit,
            total.label("total"),
            func.coalesce(func.sum(case((b.c.lot_id.is_(None), b.c.qty), else_=0.0)), 0.0).label("unlotted"),
            func.count(b.c.lot_id).filter(positive_lot).label("lot_count"),
            earliest.label("earliest_expiry"),
        )
        .join(b, b.c.product_id == Product.id)
        .outerjoin(Lot, Lot.id == b.c.lot_id)
        .group_by(Product.id)
        .having(_rounded(total) > 0)
    )
    if search:
        pattern = f"%{search}%"
        stmt = stmt.where(or_(Product.name.ilike(pattern), Product.sku.ilike(pattern)))
    # La scadenza è un giorno: il lotto è scaduto dal giorno dopo, nel fuso del laboratorio (D43).
    today = lab_today()
    if expiry == "expired":
        stmt = stmt.having(earliest < lab_day_start(today))
    elif expiry == "expiring":
        after_last_day = lab_day_start(today + timedelta(days=EXPIRING_DAYS + 1))
        stmt = stmt.having(and_(earliest >= lab_day_start(today), earliest < after_last_day))
    stmt = stmt.order_by(Product.name, Product.id).offset(skip).limit(limit)

    rows = (await db.execute(stmt)).all()
    return [
        InventoryItem(
            product_id=r.id,
            name=r.name,
            sku=r.sku,
            unit=r.default_unit,
            total_quantity=round(float(r.total or 0.0), STOCK_DECIMALS),
            unlotted_quantity=round(float(r.unlotted or 0.0), STOCK_DECIMALS),
            lot_count=r.lot_count or 0,
            earliest_expiry=r.earliest_expiry,
        )
        for r in rows
    ]


@router.get("/{product_id}", response_model=InventoryDetail)
async def get_inventory_detail(
    product_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
) -> InventoryDetail:
    """Giacenza del prodotto per lotto (solo lotti con giacenza diversa da zero) e senza lotto."""
    product = await db.get(Product, product_id)
    if product is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prodotto non trovato")

    b = _stock_buckets(product_id)
    stmt = (
        select(b.c.lot_id, b.c.qty, Lot.lot_number, Lot.expiry_date, Lot.no_expiry, Lot.supplier_id, Supplier.name.label("supplier_name"))
        .select_from(b)
        .outerjoin(Lot, Lot.id == b.c.lot_id)
        .outerjoin(Supplier, Supplier.id == Lot.supplier_id)
        .order_by(Lot.expiry_date.asc().nulls_last(), b.c.lot_id.asc().nulls_last())
    )
    rows = (await db.execute(stmt)).all()

    lots: List[InventoryLotRow] = []
    unlotted = 0.0
    for r in rows:
        qty = round(float(r.qty or 0.0), STOCK_DECIMALS)
        if r.lot_id is None:
            unlotted += qty
        elif qty != 0:
            lots.append(InventoryLotRow(
                lot_id=r.lot_id,
                lot_number=r.lot_number,
                quantity=qty,
                expiry_date=r.expiry_date,
                no_expiry=bool(r.no_expiry),
                supplier_id=r.supplier_id,
                supplier_name=r.supplier_name,
            ))
    total = round(sum(l.quantity for l in lots) + unlotted, STOCK_DECIMALS)
    return InventoryDetail(
        product_id=product.id,
        name=product.name,
        sku=product.sku,
        unit=product.default_unit,
        total_quantity=total,
        unlotted_quantity=round(unlotted, STOCK_DECIMALS),
        lots=lots,
    )
