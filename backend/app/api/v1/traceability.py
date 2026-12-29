"""Tracciabilità per lotto, in sola lettura (D69): da un lotto del fornitore alle etichette e ritorno."""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import case, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.api.v1.movements import _bucket_stock
from app.auth.dependencies import require_capability
from app.database import get_db
from app.lab_time import lab_date, lab_day_start, lab_today
from app.models import (
    CapabilityEnum, Document, Lot, Movement, PreparationLot, Product, RecipePreparation, Supplier, User,
)
from app.preparation_lots import lot_load_voided
from app.schemas.traceability import (
    FoundLot, LotDetail, LotLoad, LotTrace, PreparationWithLot, TraceabilitySearch, TracedPreparation,
)

router = APIRouter(prefix="/traceability", tags=["traceability"])

SEARCH_MIN, SEARCH_MAX = 2, 100
SEARCH_RESULTS = 20
TRACE_RESULTS = 200


def _lots(*columns):
    return (
        select(
            Lot.id.label("lot_id"),
            Lot.lot_number,
            Lot.product_id,
            Product.name.label("product_name"),
            Supplier.name.label("supplier_name"),
            Lot.expiry_date,
            Lot.no_expiry,
            lot_load_voided().label("load_voided"),
            *columns,
        )
        .join(Product, Product.id == Lot.product_id)
        .outerjoin(Supplier, Supplier.id == Lot.supplier_id)
    )


def _preparations(*columns, first=()):
    """Preparazioni dalla produzione più recente, con il totale (`total`) senza contare il limite."""
    return select(
        RecipePreparation.id,
        RecipePreparation.recipe_id,
        RecipePreparation.snapshot["foodNameSnapshot"].astext.label("recipe_name"),
        RecipePreparation.lot_code,
        RecipePreparation.produced_at,
        RecipePreparation.expires_at,
        RecipePreparation.produced_quantity,
        RecipePreparation.produced_unit,
        RecipePreparation.operator_name,
        RecipePreparation.voided_at,
        RecipePreparation.legacy_id.isnot(None).label("imported"),
        func.count().over().label("total"),
        *columns,
    ).order_by(*first, RecipePreparation.produced_at.desc(), RecipePreparation.id.desc())


def _whole_number_first(term: str, *numbers):
    """Prima chi ha proprio quel numero: con venti più nuovi che lo contengono non si troverebbe mai."""
    return case((or_(*(func.lower(number) == func.lower(term) for number in numbers)), 0), else_=1)


@router.get("/search", response_model=TraceabilitySearch)
async def search_lot_number(
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    q: str = Query(..., description="Parte di un numero di lotto, del fornitore o di un'etichetta"),
) -> TraceabilitySearch:
    """Lotti di magazzino e preparazioni il cui numero contiene il testo, senza badare alle maiuscole.

    Un lotto si trova anche con il numero che aveva quando è stato indicato in una preparazione.
    """
    term = q.strip()
    if not SEARCH_MIN <= len(term) <= SEARCH_MAX:
        raise HTTPException(
            status_code=422,
            detail={"code": "search_length", "message": f"Scrivi da {SEARCH_MIN} a {SEARCH_MAX} caratteri."},
        )
    recorded = (
        select(PreparationLot.lot_number)
        .where(
            PreparationLot.lot_id == Lot.id,
            PreparationLot.removed_at.is_(None),
            PreparationLot.lot_number != Lot.lot_number,
            PreparationLot.lot_number.icontains(term, autoescape=True),
        )
        .order_by(_whole_number_first(term, PreparationLot.lot_number), PreparationLot.lot_number)
        .limit(1)
        .correlate(Lot)
        .scalar_subquery()
    )
    lots = (
        await db.execute(
            _lots(recorded.label("recorded_lot_number"))
            .where(or_(Lot.lot_number.icontains(term, autoescape=True), recorded.isnot(None)))
            .order_by(_whole_number_first(term, Lot.lot_number, recorded), Lot.id.desc())
            .limit(SEARCH_RESULTS + 1)
        )
    ).all()
    preparations = (
        await db.execute(
            _preparations(first=[_whole_number_first(term, RecipePreparation.lot_code)])
            .where(RecipePreparation.lot_code.icontains(term, autoescape=True))
            .limit(SEARCH_RESULTS + 1)
        )
    ).all()
    return TraceabilitySearch(
        lots=[FoundLot.model_validate(r) for r in lots[:SEARCH_RESULTS]],
        more_lots=len(lots) > SEARCH_RESULTS,
        preparations=[TracedPreparation.model_validate(r) for r in preparations[:SEARCH_RESULTS]],
        more_preparations=len(preparations) > SEARCH_RESULTS,
    )


@router.get("/lots/{lot_id}", response_model=LotTrace)
async def trace_lot(
    lot_id: int,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
) -> LotTrace:
    """Da dove è arrivato un lotto, in quali preparazioni è indicato e quali potrebbero averlo usato."""
    lot = (
        await db.execute(_lots(Product.default_unit.label("unit"), Lot.created_at).where(Lot.id == lot_id))
    ).one_or_none()
    if lot is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lotto non trovato")

    author, voider = aliased(User), aliased(User)
    loads = (
        await db.execute(
            select(
                Movement.id.label("movement_id"),
                Movement.created_at,
                Movement.quantity,
                Movement.document_id,
                Document.file_name.label("document_name"),
                author.username.label("created_by_name"),
                Movement.voided_at,
                voider.username.label("voided_by_name"),
                Movement.void_reason,
            )
            .outerjoin(Document, Document.id == Movement.document_id)
            .outerjoin(author, author.id == Movement.created_by)
            .outerjoin(voider, voider.id == Movement.voided_by)
            .where(Movement.lot_id == lot_id, Movement.type == "IN")
            .order_by(Movement.id.desc())
        )
    ).all()

    used = (
        await db.execute(
            _preparations(PreparationLot.lot_number.label("recorded_lot_number"))
            .join(PreparationLot, PreparationLot.preparation_id == RecipePreparation.id)
            .where(PreparationLot.lot_id == lot_id, PreparationLot.removed_at.is_(None))
            .limit(TRACE_RESULTS)
        )
    ).all()

    # Anche un carico poi annullato: in un richiamo è meglio elencare una preparazione in più.
    since = lab_date(min([load.created_at for load in loads], default=lot.created_at))
    lot_of_product = exists().where(
        PreparationLot.preparation_id == RecipePreparation.id,
        PreparationLot.product_id == lot.product_id,
        PreparationLot.removed_at.is_(None),
        PreparationLot.lot_id == Lot.id,
    )
    # Un lotto con il carico annullato non è mai arrivato: di solito il numero era sbagliato e la merce è
    # stata ricaricata con quello giusto, forse questo e forse giorni dopo la preparazione.
    arrived_or_this = lot_of_product.where(or_(Lot.id == lot_id, ~lot_load_voided()))
    possible = (
        await db.execute(
            _preparations()
            .where(
                RecipePreparation.voided_at.is_(None),
                RecipePreparation.legacy_id.is_(None),
                or_(RecipePreparation.produced_at >= since, lot_of_product),
                RecipePreparation.snapshot.contains({"ingredientSnapshot": [{"itemId": str(lot.product_id)}]}),
                ~arrived_or_this,
            )
            .limit(TRACE_RESULTS)
        )
    ).all()

    def total(rows) -> int:
        return rows[0].total if rows else 0

    return LotTrace(
        lot=LotDetail(
            **lot._mapping,
            expired=lot.expiry_date is not None and lot.expiry_date < lab_day_start(lab_today()),
            stock=round(await _bucket_stock(db, lot.product_id, lot_id), 3),
        ),
        loads=[LotLoad.model_validate(r) for r in loads],
        preparations=[PreparationWithLot.model_validate(r) for r in used],
        preparations_total=total(used),
        possible_since=since,
        possible_preparations=[TracedPreparation.model_validate(r) for r in possible],
        possible_preparations_total=total(possible),
    )
