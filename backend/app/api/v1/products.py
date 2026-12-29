"""Product CRUD API endpoints."""
from datetime import datetime, timezone
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_capability
from app.config import settings
from app.database import get_db
from app.models import CapabilityEnum, Lot, Movement, Product, RecipeIngredient, Supplier, User
from app.schemas.product import (
    AllergensConfirm,
    ProductCreate,
    ProductListItem,
    ProductResponse,
    ProductUpdate,
)
from app.units import canonical_unit, is_known_unit

router = APIRouter(prefix="/products", tags=["products"])


async def _unit_locked(db: AsyncSession, product_id: int) -> bool:
    """Con lotti o movimenti l'unità non si cambia: le loro quantità sono scritte in quell'unità (D68)."""
    return (
        await db.execute(
            select(or_(exists().where(Lot.product_id == product_id), exists().where(Movement.product_id == product_id)))
        )
    ).scalar_one()


async def _product_response(db: AsyncSession, product: Product) -> ProductResponse:
    """Prodotto con il nome di chi ha confermato gli allergeni e l'unità bloccata o no."""
    response = ProductResponse.model_validate(product)
    response.unit_locked = await _unit_locked(db, product.id)
    if product.allergens_verified_by is not None:
        response.allergens_verified_by_name = (
            await db.execute(select(User.username).where(User.id == product.allergens_verified_by))
        ).scalar_one_or_none()
    return response


@router.get("", response_model=List[ProductListItem])
async def list_products(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    search: Optional[str] = Query(None),
    supplier_id: Optional[int] = Query(None),
    allergens_unverified: bool = Query(False, description="Solo i prodotti con gli allergeni da verificare (D49)"),
    order: Literal["id", "name"] = Query("id", description="name: per nome, senza badare alle maiuscole"),
) -> List[ProductListItem]:
    """List products with optional search, pagination, and supplier filter."""
    stmt = select(Product, Supplier.name).outerjoin(Supplier, Supplier.id == Product.default_supplier_id)
    if search:
        stmt = stmt.where(Product.name.ilike(f"%{search}%"))
    if supplier_id is not None:
        stmt = stmt.where(Product.default_supplier_id == supplier_id)
    if allergens_unverified:
        stmt = stmt.where(Product.allergens_verified_at.is_(None))
    if order == "name":
        stmt = stmt.order_by(func.lower(Product.name))
    stmt = stmt.order_by(Product.id).offset(skip).limit(limit)
    result = await db.execute(stmt)
    return [
        ProductListItem.model_validate(p).model_copy(update={"default_supplier_name": supplier_name})
        for p, supplier_name in result.all()
    ]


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
    return await _product_response(db, product)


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
    """Update an existing product. Cambiare allergeni o tracce riporta il prodotto a "da verificare".

    Con `seen_allergens`/`seen_may_contain` (gli elenchi visti da chi salva) la modifica è rifiutata
    con 409 se nel frattempo un altro dispositivo li ha cambiati: nessun campo viene scritto (D58).
    Un'altra unità è rifiutata con 409 se il prodotto ha lotti o movimenti (D68).
    """
    # FOR UPDATE: una conferma contemporanea aspetta e poi vede l'elenco nuovo.
    result = await db.execute(select(Product).where(Product.id == product_id).with_for_update())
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

    declared = (set(product.allergens or []), set(product.may_contain or []))
    update_data = product_in.model_dump(exclude_unset=True)
    seen = (update_data.pop("seen_allergens", None), update_data.pop("seen_may_contain", None))
    if any(s is not None and set(s) != stored for s, stored in zip(seen, declared)):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "allergens_changed",
                "message": "Gli allergeni del prodotto sono cambiati nel frattempo: le modifiche non sono state salvate.",
            },
        )
    # Il lock sul prodotto ferma anche i lotti e i movimenti in arrivo (chiave esterna).
    new_unit = update_data.get("default_unit")
    if new_unit is not None and new_unit != product.default_unit:
        if not is_known_unit(new_unit):
            raise HTTPException(
                status_code=422,
                detail={"code": "unit_unknown", "message": "Unità non valida: usa kg, g, l, ml o pz."},
            )
        # "Kg." → "kg" è la stessa unità scritta meglio: le quantità non cambiano significato.
        update_data["default_unit"] = canonical_unit(new_unit)
        if canonical_unit(new_unit) != canonical_unit(product.default_unit) and await _unit_locked(db, product_id):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "product_unit_locked",
                    "message": f"L'unità non si può cambiare: il prodotto ha lotti o movimenti con quantità in {product.default_unit}.",
                },
            )
    for field, value in update_data.items():
        if field in ("allergens", "may_contain") and value is None:
            value = []  # null esplicito = nessun allergene (colonne NOT NULL, PR-12a)
        setattr(product, field, value)
    if (set(product.allergens or []), set(product.may_contain or [])) != declared:
        product.allergens_verified_at = None
        product.allergens_verified_by = None

    await db.commit()
    await db.refresh(product)
    return await _product_response(db, product)


@router.post("/{product_id}/allergens/confirm", response_model=ProductResponse)
async def confirm_allergens(
    product_id: int,
    data: AllergensConfirm,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_EDIT)),
    db: AsyncSession = Depends(get_db),
) -> ProductResponse:
    """Conferma allergeni e tracce del prodotto (operatore e admin), con data e autore (D49).

    Non modifica l'elenco: `allergens` e `may_contain` sono quelli visti da chi conferma e devono
    coincidere con quelli salvati (altrimenti 409). Un elenco di allergeni vuoto va confermato con
    `no_allergens`, così "nessun allergene" è una scelta e non una dimenticanza.
    """
    product = (
        await db.execute(select(Product).where(Product.id == product_id).with_for_update())
    ).scalar_one_or_none()
    if product is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prodotto non trovato")
    if bool(data.allergens) == data.no_allergens:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "no_allergens_choice",
                "message": "Senza allergeni serve la scelta esplicita \"nessun allergene\"; con allergeni non è ammessa.",
            },
        )
    if set(data.allergens) != set(product.allergens or []) or set(data.may_contain) != set(product.may_contain or []):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "allergens_changed",
                "message": "Gli allergeni del prodotto sono cambiati nel frattempo: ricontrolla l'elenco e conferma di nuovo.",
            },
        )
    product.allergens_verified_at = datetime.now(timezone.utc)
    product.allergens_verified_by = current_user.id
    await db.commit()
    await db.refresh(product)
    return await _product_response(db, product)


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
