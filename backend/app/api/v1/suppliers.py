"""Supplier CRUD API endpoints."""
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_capability
from app.config import settings
from app.database import get_db
from app.models import CapabilityEnum, Lot, Movement, Supplier
from app.schemas.supplier import (
    SupplierCreate,
    SupplierListItem,
    SupplierResponse,
    SupplierUpdate,
)

router = APIRouter(prefix="/suppliers", tags=["suppliers"])


@router.get("", response_model=List[SupplierListItem])
async def list_suppliers(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    search: Optional[str] = Query(None),
    order: Literal["id", "name"] = Query("id", description="name: per nome, senza badare alle maiuscole"),
) -> List[SupplierListItem]:
    """List suppliers with optional search and pagination."""
    stmt = select(Supplier)
    if search:
        stmt = stmt.where(Supplier.name.ilike(f"%{search}%"))
    if order == "name":
        stmt = stmt.order_by(func.lower(Supplier.name))
    stmt = stmt.order_by(Supplier.id).offset(skip).limit(limit)
    result = await db.execute(stmt)
    suppliers = result.scalars().all()
    return [SupplierListItem.model_validate(s) for s in suppliers]


@router.get("/{supplier_id}", response_model=SupplierResponse)
async def get_supplier(
    supplier_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
) -> SupplierResponse:
    """Get a single supplier by ID."""
    result = await db.execute(select(Supplier).where(Supplier.id == supplier_id))
    supplier = result.scalar_one_or_none()
    if not supplier:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Fornitore non trovato")
    return SupplierResponse.model_validate(supplier)


@router.post("", response_model=SupplierResponse, status_code=status.HTTP_201_CREATED)
async def create_supplier(
    supplier_in: SupplierCreate,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> SupplierResponse:
    """Create a new supplier."""
    supplier = Supplier(
        name=supplier_in.name,
        contact=supplier_in.contact,
    )
    db.add(supplier)
    await db.commit()
    await db.refresh(supplier)
    return SupplierResponse.model_validate(supplier)


@router.patch("/{supplier_id}", response_model=SupplierResponse)
async def update_supplier(
    supplier_id: int,
    supplier_in: SupplierUpdate,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_EDIT)),
    db: AsyncSession = Depends(get_db),
) -> SupplierResponse:
    """Update an existing supplier."""
    result = await db.execute(select(Supplier).where(Supplier.id == supplier_id))
    supplier = result.scalar_one_or_none()
    if not supplier:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Fornitore non trovato")

    update_data = supplier_in.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(supplier, field, value)

    await db.commit()
    await db.refresh(supplier)
    return SupplierResponse.model_validate(supplier)


@router.delete("/{supplier_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_supplier(
    supplier_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_DELETE)),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete a supplier that no lot or movement refers to (D67)."""
    # Riga bloccata: un carico registrato nello stesso istante si vede nel controllo qui sotto.
    result = await db.execute(select(Supplier).where(Supplier.id == supplier_id).with_for_update())
    supplier = result.scalar_one_or_none()
    if not supplier:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Fornitore non trovato")
    has_lots = (await db.execute(select(Lot.id).where(Lot.supplier_id == supplier_id).limit(1))).first()
    has_movements = (
        await db.execute(select(Movement.id).where(Movement.supplier_id == supplier_id).limit(1))
    ).first()
    if has_lots or has_movements:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "supplier_in_use",
                "message": "Il fornitore non si può eliminare: ha lotti o movimenti, che restano per la "
                "tracciabilità. Se il nome è sbagliato, correggilo.",
            },
        )

    await db.delete(supplier)
    await db.commit()
