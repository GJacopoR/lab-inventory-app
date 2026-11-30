"""Movement CRUD API endpoints."""
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_capability
from app.config import settings
from app.database import get_db
from app.models import CapabilityEnum, Movement, Product, Supplier, Lot
from app.schemas.movement import (
    MovementCreate,
    MovementListItem,
    MovementResponse,
    MovementUpdate,
    StockItem,
    StockByDocument,
)

VALID_MOVEMENT_TYPES = {"IN", "OUT"}

router = APIRouter(prefix="/movements", tags=["movements"])


def _validate_movement_type(type_value: Optional[str]) -> None:
    if type_value is not None and type_value.upper() not in VALID_MOVEMENT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tipo movimento non valido: usa 'IN' o 'OUT'",
        )


@router.get("", response_model=List[MovementListItem])
async def list_movements(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    search: Optional[str] = Query(None, description="Cerca per tipo movimento"),
    product_id: Optional[int] = Query(None, description="Filtra per prodotto"),
    supplier_id: Optional[int] = Query(None, description="Filtra per fornitore"),
    lot_id: Optional[int] = Query(None, description="Filtra per lotto"),
    document_id: Optional[int] = Query(None, description="Filtra per documento di origine"),
) -> List[MovementListItem]:
    """List movements with optional search, pagination, and filters."""
    stmt = select(Movement)
    if search:
        stmt = stmt.where(Movement.type.ilike(f"%{search}%"))
    if product_id is not None:
        stmt = stmt.where(Movement.product_id == product_id)
    if supplier_id is not None:
        stmt = stmt.where(Movement.supplier_id == supplier_id)
    if lot_id is not None:
        stmt = stmt.where(Movement.lot_id == lot_id)
    if document_id is not None:
        stmt = stmt.where(Movement.document_id == document_id)
    stmt = stmt.offset(skip).limit(limit)
    result = await db.execute(stmt)
    movements = result.scalars().all()
    return [MovementListItem.model_validate(m) for m in movements]


@router.get("/stock", response_model=List[StockItem])
async def read_stock(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    product_id: Optional[int] = Query(None, description="Filtra per prodotto"),
    lot_id: Optional[int] = Query(None, description="Filtra per lotto"),
) -> List[StockItem]:
    """Return derived stock per product/lot from movements.

    Stock is computed as sum of IN quantities minus sum of OUT quantities
    grouped by (product_id, lot_id). No automatic stock column is stored;
    this is a read-only derivation from the movement ledger.
    """
    stmt = select(
        Movement.product_id,
        Movement.lot_id,
        func.sum(
            case((Movement.type == "IN", Movement.quantity), else_=0.0)
        ).label("in_qty"),
        func.sum(
            case((Movement.type == "OUT", Movement.quantity), else_=0.0)
        ).label("out_qty"),
        func.count(Movement.id).label("movements_count"),
        func.max(Movement.created_at).label("last_movement_at"),
    )
    if product_id is not None:
        stmt = stmt.where(Movement.product_id == product_id)
    if lot_id is not None:
        stmt = stmt.where(Movement.lot_id == lot_id)
    stmt = stmt.group_by(Movement.product_id, Movement.lot_id)

    result = await db.execute(stmt)
    rows = result.all()
    return [
        StockItem(
            product_id=r.product_id,
            lot_id=r.lot_id,
            quantity=float((r.in_qty or 0.0) - (r.out_qty or 0.0)),
            movements_count=r.movements_count,
            last_movement_at=r.last_movement_at,
        )
        for r in rows
    ]


@router.get("/stock-by-document", response_model=List[StockByDocument])
async def read_stock_by_document(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    document_id: Optional[int] = Query(None, description="Filtra per documento specifico"),
) -> List[StockByDocument]:
    """Return derived stock per document from movements.

    For each document that has at least one linked movement, returns the
    total IN quantity, total OUT quantity, and net quantity
    (sum of IN minus sum of OUT). This is a read-only derivation from the
    movement ledger; no stock column is stored.
    """
    stmt = select(
        Movement.document_id,
        func.sum(
            case((Movement.type == "IN", Movement.quantity), else_=0.0)
        ).label("total_in"),
        func.sum(
            case((Movement.type == "OUT", Movement.quantity), else_=0.0)
        ).label("total_out"),
        func.count(Movement.id).label("movements_count"),
        func.max(Movement.created_at).label("last_movement_at"),
    ).group_by(Movement.document_id)

    if document_id is not None:
        stmt = stmt.where(Movement.document_id == document_id)

    result = await db.execute(stmt)
    rows = result.all()
    return [
        StockByDocument(
            document_id=r.document_id,
            document_number=None,
            total_in=float(r.total_in or 0.0),
            total_out=float(r.total_out or 0.0),
            net_quantity=float((r.total_in or 0.0) - (r.total_out or 0.0)),
            movements_count=r.movements_count,
            last_movement_at=r.last_movement_at,
        )
        for r in rows
    ]


@router.get("/{movement_id}", response_model=MovementResponse)
async def get_movement(
    movement_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
) -> MovementResponse:
    """Get a single movement by ID."""
    result = await db.execute(select(Movement).where(Movement.id == movement_id))
    movement = result.scalar_one_or_none()
    if not movement:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Movimento non trovato")
    return MovementResponse.model_validate(movement)


@router.post("", response_model=MovementResponse, status_code=status.HTTP_201_CREATED)
async def create_movement(
    movement_in: MovementCreate,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> MovementResponse:
    """Create a new movement."""
    _validate_movement_type(movement_in.type)

    # Validate product exists (mandatory)
    result = await db.execute(select(Product).where(Product.id == movement_in.product_id))
    if result.scalar_one_or_none() is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Prodotto di riferimento non esistente",
        )

    # Validate supplier exists if provided (optional)
    if movement_in.supplier_id is not None:
        result = await db.execute(select(Supplier).where(Supplier.id == movement_in.supplier_id))
        if result.scalar_one_or_none() is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Fornitore di riferimento non esistente",
            )

    # Validate lot exists if provided (optional)
    if movement_in.lot_id is not None:
        result = await db.execute(select(Lot).where(Lot.id == movement_in.lot_id))
        if result.scalar_one_or_none() is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Lotto di riferimento non esistente",
            )

    movement = Movement(
        product_id=movement_in.product_id,
        supplier_id=movement_in.supplier_id,
        lot_id=movement_in.lot_id,
        document_id=movement_in.document_id,
        type=movement_in.type.upper(),
        quantity=movement_in.quantity,
        note=movement_in.note,
    )
    db.add(movement)
    await db.commit()
    await db.refresh(movement)
    return MovementResponse.model_validate(movement)


@router.patch("/{movement_id}", response_model=MovementResponse)
async def update_movement(
    movement_id: int,
    movement_in: MovementUpdate,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_EDIT)),
    db: AsyncSession = Depends(get_db),
) -> MovementResponse:
    """Update an existing movement."""
    result = await db.execute(select(Movement).where(Movement.id == movement_id))
    movement = result.scalar_one_or_none()
    if not movement:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Movimento non trovato")

    _validate_movement_type(movement_in.type)

    # Validate product exists if being changed
    if movement_in.product_id is not None:
        result = await db.execute(select(Product).where(Product.id == movement_in.product_id))
        if result.scalar_one_or_none() is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Prodotto di riferimento non esistente",
            )

    # Validate supplier exists if being changed
    if movement_in.supplier_id is not None:
        result = await db.execute(select(Supplier).where(Supplier.id == movement_in.supplier_id))
        if result.scalar_one_or_none() is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Fornitore di riferimento non esistente",
            )

    # Validate lot exists if being changed
    if movement_in.lot_id is not None:
        result = await db.execute(select(Lot).where(Lot.id == movement_in.lot_id))
        if result.scalar_one_or_none() is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Lotto di riferimento non esistente",
            )

    update_data = movement_in.model_dump(exclude_unset=True)
    if "type" in update_data and update_data["type"] is not None:
        update_data["type"] = update_data["type"].upper()
    for field, value in update_data.items():
        setattr(movement, field, value)
    await db.commit()
    await db.refresh(movement)
    return MovementResponse.model_validate(movement)


@router.delete("/{movement_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_movement(
    movement_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_DELETE)),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete a movement."""
    result = await db.execute(select(Movement).where(Movement.id == movement_id))
    movement = result.scalar_one_or_none()
    if not movement:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Movimento non trovato")

    await db.delete(movement)
    await db.commit()
