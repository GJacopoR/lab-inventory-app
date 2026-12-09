"""Product CRUD API endpoints."""
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_capability
from app.config import settings
from app.database import get_db
from app.models import CapabilityEnum, Lot, Movement, Product, RecipeIngredient, Supplier
from app.schemas.product import (
    ProductCreate,
    ProductListItem,
    ProductResponse,
    ProductUpdate,
)

router = APIRouter(prefix="/products", tags=["products"])


@router.get("", response_model=List[ProductListItem])
async def list_products(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    search: Optional[str] = Query(None),
    supplier_id: Optional[int] = Query(None),
) -> List[ProductListItem]:
    """List products with optional search, pagination, and supplier filter."""
    stmt = select(Product)
    if search:
        stmt = stmt.where(Product.name.ilike(f"%{search}%"))
    if supplier_id is not None:
        stmt = stmt.where(Product.default_supplier_id == supplier_id)
    stmt = stmt.order_by(Product.id).offset(skip).limit(limit)
    result = await db.execute(stmt)
    products = result.scalars().all()
    return [ProductListItem.model_validate(p) for p in products]


@router.get("/{product_id}", response_model=ProductResponse)
async def get_product(
    product_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
) -> ProductResponse:
    """Get a single product by ID."""
    result = await db.execute(select(Product).where(Product.id == product_id))
    product = result.scalar_one_or_none()
    if not product:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prodotto non trovato")
    return ProductResponse.model_validate(product)


@router.post("", response_model=ProductResponse, status_code=status.HTTP_201_CREATED)
async def create_product(
    product_in: ProductCreate,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> ProductResponse:
    """Create a new product."""
    # Validate supplier exists if provided
    if product_in.default_supplier_id is not None:
        result = await db.execute(select(Supplier).where(Supplier.id == product_in.default_supplier_id))
        if result.scalar_one_or_none() is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Fornitore di riferimento non esistente",
            )

    product = Product(
        name=product_in.name,
        sku=product_in.sku,
        default_unit=product_in.default_unit,
        default_supplier_id=product_in.default_supplier_id,
        label_name=product_in.label_name,
        allergens=product_in.allergens,
        may_contain=product_in.may_contain,
    )
    db.add(product)
    await db.commit()
    await db.refresh(product)
    return ProductResponse.model_validate(product)


@router.patch("/{product_id}", response_model=ProductResponse)
async def update_product(
    product_id: int,
    product_in: ProductUpdate,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_EDIT)),
    db: AsyncSession = Depends(get_db),
) -> ProductResponse:
    """Update an existing product."""
    result = await db.execute(select(Product).where(Product.id == product_id))
    product = result.scalar_one_or_none()
    if not product:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prodotto non trovato")

    # Validate supplier exists if being changed
    if product_in.default_supplier_id is not None:
        result = await db.execute(select(Supplier).where(Supplier.id == product_in.default_supplier_id))
        if result.scalar_one_or_none() is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Fornitore di riferimento non esistente",
            )

    update_data = product_in.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        if field in ("allergens", "may_contain") and value is None:
            value = []  # null esplicito = nessun allergene (colonne NOT NULL, PR-12a)
        setattr(product, field, value)

    await db.commit()
    await db.refresh(product)
    return ProductResponse.model_validate(product)


@router.delete("/{product_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_product(
    product_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_DELETE)),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete a product."""
    result = await db.execute(select(Product).where(Product.id == product_id))
    product = result.scalar_one_or_none()
    if not product:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prodotto non trovato")

    # Lotti e movimenti referenziano il prodotto (FK RESTRICT): la cancellazione fallirebbe
    # nel DB (prima: 500). Si risponde 409 con un messaggio chiaro, senza toccare i dati.
    has_lots = (await db.execute(select(Lot.id).where(Lot.product_id == product_id).limit(1))).first()
    has_movements = (
        await db.execute(select(Movement.id).where(Movement.product_id == product_id).limit(1))
    ).first()
    # Anche le righe delle ricette lo referenziano (FK RESTRICT, PR-12a).
    in_recipes = (
        await db.execute(select(RecipeIngredient.id).where(RecipeIngredient.product_id == product_id).limit(1))
    ).first()
    if has_lots or has_movements or in_recipes:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "product_in_use",
                "message": "Impossibile eliminare il prodotto: ha lotti, movimenti o ricette collegati.",
            },
        )

    await db.delete(product)
    await db.commit()
