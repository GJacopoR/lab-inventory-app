"""Lot CRUD API endpoints."""
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_capability
from app.config import settings
from app.database import get_db
from app.models import CapabilityEnum, Lot, Movement, PreparationLot, Product, Supplier
from app.lot_numbers import number_contains, whole_number_first
from app.preparation_lots import lot_load_voided
from app.schemas.lot import (
    LotCreate,
    LotListItem,
    LotResponse,
    LotUpdate,
)

router = APIRouter(prefix="/lots", tags=["lots"])


async def _has_movements(db: AsyncSession, lot_id: int) -> bool:
    """Movimenti del lotto, anche annullati (D67)."""
    return (await db.execute(select(Movement.id).where(Movement.lot_id == lot_id).limit(1))).first() is not None


async def _in_preparations(db: AsyncSession, lot_id: int) -> bool:
    """Lotto indicato in una preparazione, anche se poi tolto con una correzione (D69)."""
    return (
        await db.execute(select(PreparationLot.id).where(PreparationLot.lot_id == lot_id).limit(1))
    ).first() is not None


def _lot_in_use(message: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"code": "lot_in_use", "message": message})


@router.get("", response_model=List[LotListItem])
async def list_lots(
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    search: Optional[str] = Query(None, description="Cerca per numero di lotto"),
    product_id: Optional[int] = Query(None, description="Filtra per prodotto"),
    supplier_id: Optional[int] = Query(None, description="Filtra per fornitore"),
    order: Literal["id", "newest"] = Query("id", description=(
        "newest: dal lotto creato per ultimo; cercando, prima il numero intero, e spazi, trattini, barre e punti non contano"
    )),
    usable: bool = Query(False, description="true = senza i lotti mai arrivati: tutti i movimenti annullati (D67)"),
) -> List[LotListItem]:
    """List lots with optional search, pagination, and filters."""
    stmt = select(Lot, Supplier.name).outerjoin(Supplier, Supplier.id == Lot.supplier_id)
    by_number = order == "newest" and bool(search)
    if by_number:
        stmt = stmt.where(number_contains(Lot.lot_number, search))
    elif search:
        stmt = stmt.where(Lot.lot_number.ilike(f"%{search}%"))
    if product_id is not None:
        stmt = stmt.where(Lot.product_id == product_id)
    if supplier_id is not None:
        stmt = stmt.where(Lot.supplier_id == supplier_id)
    if usable:
        stmt = stmt.where(~lot_load_voided())
    if by_number:
        stmt = stmt.order_by(whole_number_first(search, Lot.lot_number))
    stmt = stmt.order_by(Lot.id.desc() if order == "newest" else Lot.id).offset(skip).limit(limit)
    result = await db.execute(stmt)
    return [
        LotListItem.model_validate(lot).model_copy(update={"supplier_name": supplier_name})
        for lot, supplier_name in result.all()
    ]


@router.get("/{lot_id}", response_model=LotResponse)
async def get_lot(
    lot_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
) -> LotResponse:
    """Get a single lot by ID."""
    result = await db.execute(select(Lot).where(Lot.id == lot_id))
    lot = result.scalar_one_or_none()
    if not lot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lotto non trovato")
    return LotResponse.model_validate(lot)


@router.post("", response_model=LotResponse, status_code=status.HTTP_201_CREATED)
async def create_lot(
    lot_in: LotCreate,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> LotResponse:
    """Create a new lot."""
    # Validate product exists (mandatory)
    result = await db.execute(select(Product).where(Product.id == lot_in.product_id))
    if result.scalar_one_or_none() is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Prodotto di riferimento non esistente",
        )

    # Validate supplier exists if provided (optional)
    if lot_in.supplier_id is not None:
        result = await db.execute(select(Supplier).where(Supplier.id == lot_in.supplier_id))
        if result.scalar_one_or_none() is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Fornitore di riferimento non esistente",
            )

    lot = Lot(
        product_id=lot_in.product_id,
        supplier_id=lot_in.supplier_id,
        quantity=lot_in.quantity,
        expiry_date=lot_in.expiry_date,
        no_expiry=lot_in.no_expiry,
        lot_number=lot_in.lot_number,
    )
    db.add(lot)
    await db.commit()
    await db.refresh(lot)
    return LotResponse.model_validate(lot)


@router.patch("/{lot_id}", response_model=LotResponse)
async def update_lot(
    lot_id: int,
    lot_in: LotUpdate,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_EDIT)),
    db: AsyncSession = Depends(get_db),
) -> LotResponse:
    """Update an existing lot. Il prodotto non cambia più se il lotto ha movimenti o preparazioni (D69)."""
    # Prima il prodotto e poi il lotto, come movimenti e preparazioni: scrivere il prodotto nel lotto lo
    # blocca comunque (chiave esterna), e nell'ordine inverso ci sarebbe uno stallo con uno scarico.
    product_missing = False
    if lot_in.product_id is not None:
        product = await db.execute(
            select(Product.id).where(Product.id == lot_in.product_id).with_for_update(read=True, key_share=True)
        )
        product_missing = product.first() is None
    # Riga bloccata: un movimento o una preparazione nello stesso istante si vede nei controlli qui sotto.
    result = await db.execute(select(Lot).where(Lot.id == lot_id).with_for_update())
    lot = result.scalar_one_or_none()
    if not lot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lotto non trovato")

    if product_missing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Prodotto di riferimento non esistente",
        )

    # Validate supplier exists if being changed
    if lot_in.supplier_id is not None:
        result = await db.execute(select(Supplier).where(Supplier.id == lot_in.supplier_id))
        if result.scalar_one_or_none() is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Fornitore di riferimento non esistente",
            )

    update_data = lot_in.model_dump(exclude_unset=True)
    if lot_in.product_id is not None and lot_in.product_id != lot.product_id and (
        await _has_movements(db, lot_id) or await _in_preparations(db, lot_id)
    ):
        raise _lot_in_use(
            "Il prodotto del lotto non si può cambiare: il lotto ha dei movimenti o è indicato in una preparazione."
        )
    # La quantità è quella iniziale del lotto: dopo il primo movimento la giacenza si ricava
    # solo dal ledger e la quantità non è più modificabile (PR-9, audit D08). Gli annullati non contano (D67).
    new_quantity = update_data.get("quantity")
    if new_quantity is not None and new_quantity != lot.quantity:
        has_movements = (
            await db.execute(
                select(Movement.id).where(Movement.lot_id == lot_id, Movement.voided_at.is_(None)).limit(1)
            )
        ).first() is not None
        if has_movements:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "lot_quantity_locked",
                    "message": "Quantità non modificabile: il lotto ha già movimenti. "
                    "La giacenza si corregge con un movimento di rettifica.",
                },
            )
    # Data e "senza scadenza" si escludono: indicare l'una toglie l'altra (D66).
    if update_data.get("no_expiry"):
        update_data["expiry_date"] = None
    elif update_data.get("expiry_date") is not None or update_data.get("no_expiry", True) is None:
        update_data["no_expiry"] = False
    for field, value in update_data.items():
        setattr(lot, field, value)

    await db.commit()
    await db.refresh(lot)
    return LotResponse.model_validate(lot)


@router.delete("/{lot_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_lot(
    lot_id: int,
    current_user: None = Depends(require_capability(CapabilityEnum.CAN_DELETE)),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete a lot that no movement (voided or not, D67) and no preparation (D69) refers to."""
    # Riga bloccata: un movimento o una preparazione nello stesso istante si vede nei controlli qui sotto.
    result = await db.execute(select(Lot).where(Lot.id == lot_id).with_for_update())
    lot = result.scalar_one_or_none()
    if not lot:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lotto non trovato")
    if await _has_movements(db, lot_id):
        raise _lot_in_use(
            "Il lotto non si può eliminare: ha dei movimenti, che restano per la tracciabilità. "
            "Se è stato caricato per errore, annulla il movimento di carico."
        )
    if await _in_preparations(db, lot_id):
        raise _lot_in_use(
            "Il lotto non si può eliminare: è indicato in una preparazione e resta per la tracciabilità."
        )

    await db.delete(lot)
    await db.commit()
