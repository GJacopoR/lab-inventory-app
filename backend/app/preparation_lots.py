"""Lotti degli ingredienti usati nelle preparazioni (migrazione 017, D69).

Si registra quale lotto è entrato in una preparazione, per ritrovare le etichette quando un fornitore
richiama la merce. Non è uno scarico: nessun movimento, nessuna giacenza cambia.
"""
from datetime import datetime
from typing import Dict, Iterable, List, Set, Tuple

from fastapi import HTTPException, status
from sqlalchemy import and_, exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.lab_time import lab_day_start
from app.models import Lot, Movement, PreparationLot, Product, RecipePreparation, Supplier, User
from app.schemas.recipe import IngredientLotOut, IngredientLotsIn

# (lot_id, product_id)
LotChoice = Tuple[int, int]


def lot_load_voided():
    """Condizione su Lot: ha movimenti e sono tutti annullati, la merce non è mai arrivata (D67)."""
    movement = exists().where(Movement.lot_id == Lot.id)
    return and_(movement, ~movement.where(Movement.voided_at.is_(None)))


def _refused(status_code: int, code: str, message: str, lot_ids: Iterable[int] = ()) -> HTTPException:
    return HTTPException(
        status_code=status_code, detail={"code": code, "message": message, "lot_ids": sorted(lot_ids)}
    )


def lot_choices(ingredient_lots: Iterable[IngredientLotsIn], product_ids: Set[int]) -> Set[LotChoice]:
    """Lotti indicati, senza doppioni; 422 se un prodotto non è tra gli ingredienti (`product_ids`)."""
    choices: Set[LotChoice] = set()
    for item in ingredient_lots:
        if item.product_id not in product_ids:
            raise _refused(
                422, "lot_not_of_ingredient",
                "Un lotto è indicato per un prodotto che non è tra gli ingredienti: scegli di nuovo i lotti.",
                item.lot_ids,
            )
        choices.update((lot_id, item.product_id) for lot_id in item.lot_ids)
    return choices


async def lock_lots(db: AsyncSession, choices: Set[LotChoice]) -> List[Lot]:
    """Lotti da aggiungere a una preparazione, bloccati (FOR KEY SHARE) fino alla fine della transazione.

    Una cancellazione o un annullamento contemporaneo del carico aspetta, oppure è già finito e si vede
    qui. Stesso ordine di app.api.v1.movements, prodotti e poi lotti: la riga nuova blocca comunque il
    prodotto (chiave esterna) e nell'ordine inverso ci sarebbe uno stallo con un annullamento.
    """
    if not choices:
        return []
    lot_ids = {lot_id for lot_id, _ in choices}
    await db.execute(
        select(Product.id).where(Product.id.in_({product_id for _, product_id in choices}))
        .order_by(Product.id).with_for_update(read=True, key_share=True)
    )
    lots = (
        await db.execute(
            select(Lot).where(Lot.id.in_(lot_ids)).order_by(Lot.id)
            .with_for_update(read=True, key_share=True)
            .execution_options(populate_existing=True)
        )
    ).scalars().all()
    missing = lot_ids - {lot.id for lot in lots}
    if missing:
        raise _refused(
            422, "lot_not_found", "Un lotto scelto non esiste più: scegli di nuovo i lotti.", missing,
        )
    products = {lot.id: lot.product_id for lot in lots}
    wrong = {lot_id for lot_id, product_id in choices if products[lot_id] != product_id}
    if wrong:
        numbers = ", ".join(lot.lot_number for lot in lots if lot.id in wrong)
        raise _refused(
            422, "lot_not_of_ingredient",
            f"Lotto di un altro prodotto: {numbers}. Scegli di nuovo i lotti.", wrong,
        )
    voided = (
        await db.execute(
            select(Lot.id, Lot.lot_number).where(Lot.id.in_(lot_ids), lot_load_voided()).order_by(Lot.id)
        )
    ).all()
    if voided:
        raise _refused(
            status.HTTP_409_CONFLICT, "lot_load_voided",
            "Carico annullato, la merce non risulta arrivata: lotto "
            + ", ".join(number for _, number in voided) + ". Scegli un altro lotto o ripeti il carico.",
            [lot_id for lot_id, _ in voided],
        )
    return list(lots)


def add_lots(db: AsyncSession, preparation_id: int, lots: Iterable[Lot], user: User, now: datetime) -> None:
    db.add_all([
        PreparationLot(
            preparation_id=preparation_id, product_id=lot.product_id, lot_id=lot.id, lot_number=lot.lot_number,
            added_by=user.id, added_at=now,
        )
        for lot in lots
    ])


async def read_lots(
    db: AsyncSession, preparations: Iterable[RecipePreparation]
) -> Dict[int, List[IngredientLotOut]]:
    """Lotti attivi per preparazione, con una sola query per tutta la pagina."""
    produced = {p.id: p.produced_at for p in preparations}
    lots: Dict[int, List[IngredientLotOut]] = {preparation_id: [] for preparation_id in produced}
    if not produced:
        return lots
    rows = await db.execute(
        select(
            PreparationLot.preparation_id,
            PreparationLot.product_id,
            Product.name.label("product_name"),
            PreparationLot.lot_id,
            Lot.lot_number,
            PreparationLot.lot_number.label("recorded_lot_number"),
            Supplier.name.label("supplier_name"),
            Lot.expiry_date,
            Lot.no_expiry,
            lot_load_voided().label("load_voided"),
            User.username.label("added_by_name"),
            PreparationLot.added_at,
        )
        .join(Product, Product.id == PreparationLot.product_id)
        .join(Lot, Lot.id == PreparationLot.lot_id)
        .outerjoin(Supplier, Supplier.id == Lot.supplier_id)
        .outerjoin(User, User.id == PreparationLot.added_by)
        .where(PreparationLot.preparation_id.in_(produced), PreparationLot.removed_at.is_(None))
        .order_by(PreparationLot.id)
    )
    for row in rows.mappings():
        values = dict(row)
        preparation_id = values.pop("preparation_id")
        # Scaduto dal giorno dopo la scadenza, nel giorno di produzione del laboratorio (D43).
        expired = row["expiry_date"] is not None and row["expiry_date"] < lab_day_start(produced[preparation_id])
        lots[preparation_id].append(IngredientLotOut(**values, expired_when_used=expired))
    return lots
