"""Lotti degli ingredienti usati nelle preparazioni (migrazione 017, D69).

Si registra quale lotto è entrato in una preparazione, per ritrovare le etichette quando un fornitore
richiama la merce. Non è uno scarico: nessun movimento, nessuna giacenza cambia.
"""
from datetime import datetime
from typing import Dict, Iterable, List, Set, Tuple

from fastapi import HTTPException, status
from sqlalchemy import Date, String, and_, cast, exists, func, or_, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.config import settings
from app.lab_time import lab_day_start
from app.models import Lot, Movement, PreparationLot, Product, RecipePreparation, Supplier, User
from app.schemas.recipe import IngredientLotOut, IngredientLotsIn, RemovedLotOut

# (lot_id, product_id)
LotChoice = Tuple[int, int]


def lot_load_voided():
    """Condizione su Lot: ha movimenti e sono tutti annullati, la merce non è mai arrivata (D67)."""
    movement = exists().where(Movement.lot_id == Lot.id)
    return and_(movement, ~movement.where(Movement.voided_at.is_(None)))


def lot_not_there_on(produced_at):
    """Condizione su PreparationLot: niente prova che quel giorno di produzione il lotto ci fosse.

    Nessun carico valido fino a quel giorno, e uno annullato dopo che il lotto è stato indicato: di solito
    il numero era sbagliato e la merce è stata ricaricata con quello giusto. Un carico valido più recente
    non basta: può essere altra merce, arrivata dopo proprio con quel numero.

    Il numero invece era giusto, ed è stata corretta per esempio la quantità, se il carico è stato rifatto
    sullo stesso lotto il giorno dell'annullamento. A meno che quel giorno la stessa quantità sia entrata
    con un altro numero: è la merce di allora, e sul lotto c'è altra merce.

    Un annullamento precedente alla scelta non conta: togliere il lotto e indicarlo di nuovo lo conferma.
    I giorni sono quelli del laboratorio.
    """
    def day(moment):
        return cast(func.timezone(settings.lab_timezone, moment), Date)

    valid, voided, again, other = [aliased(Movement) for _ in range(4)]
    there = select(valid.id).where(
        valid.lot_id == PreparationLot.lot_id, valid.type == "IN", valid.voided_at.is_(None),
        day(valid.created_at) <= produced_at,
    )
    # Anche se annullato a sua volta: decide l'ultimo della serie.
    done_again = select(again.id).where(
        again.lot_id == voided.lot_id, again.type == "IN", again.id > voided.id,
        day(again.created_at) == day(voided.voided_at),
    )
    other_number = select(other.id).where(
        other.product_id == voided.product_id, other.lot_id != voided.lot_id, other.type == "IN",
        other.quantity == voided.quantity, other.created_at > PreparationLot.added_at,
        day(other.created_at) == day(voided.voided_at),
    )
    doubtful = select(voided.id).where(
        voided.lot_id == PreparationLot.lot_id, voided.type == "IN", voided.voided_at > PreparationLot.added_at,
        or_(~done_again.exists(), other_number.exists()),
    )
    return and_(doubtful.exists(), ~there.exists())


def lot_supplier_names():
    """Fornitori di un Lot: quello del lotto, poi quelli dei suoi carichi validi.

    Lo stesso numero sullo stesso prodotto è un lotto solo, anche se la merce arriva da due fornitori.
    """
    loaded = select(Movement.supplier_id).where(
        Movement.lot_id == Lot.id, Movement.type == "IN", Movement.voided_at.is_(None)
    ).correlate_except(Movement)
    names = (
        select(Supplier.name)
        .where(or_(Supplier.id == Lot.supplier_id, Supplier.id.in_(loaded)))
        .order_by(Supplier.id != Lot.supplier_id, Supplier.name)
        .correlate_except(Supplier)
    )
    return func.array(names.scalar_subquery(), type_=ARRAY(String))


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


# Lotti indicati e lotti tolti di una preparazione
PreparationLots = Tuple[List[IngredientLotOut], List[RemovedLotOut]]


async def read_lots(db: AsyncSession, preparations: Iterable[RecipePreparation]) -> Dict[int, PreparationLots]:
    """Lotti di ogni preparazione, con una sola query per tutta la pagina.

    Un lotto tolto e poi rimesso è solo tra quelli indicati; uno tolto più volte conta l'ultima.
    """
    produced = {p.id: p.produced_at for p in preparations}
    if not produced:
        return {}
    adder, remover = aliased(User), aliased(User)
    rows = await db.execute(
        select(
            PreparationLot.preparation_id,
            PreparationLot.product_id,
            Product.name.label("product_name"),
            PreparationLot.lot_id,
            Lot.lot_number,
            PreparationLot.lot_number.label("recorded_lot_number"),
            lot_supplier_names().label("supplier_names"),
            Lot.expiry_date,
            Lot.no_expiry,
            lot_not_there_on(RecipePreparation.produced_at).label("load_voided"),
            adder.username.label("added_by_name"),
            PreparationLot.added_at,
            remover.username.label("removed_by_name"),
            PreparationLot.removed_at,
        )
        .join(RecipePreparation, RecipePreparation.id == PreparationLot.preparation_id)
        .join(Product, Product.id == PreparationLot.product_id)
        .join(Lot, Lot.id == PreparationLot.lot_id)
        .outerjoin(adder, adder.id == PreparationLot.added_by)
        .outerjoin(remover, remover.id == PreparationLot.removed_by)
        .where(PreparationLot.preparation_id.in_(produced))
        .order_by(PreparationLot.id)
    )
    active: Dict[int, List[IngredientLotOut]] = {preparation_id: [] for preparation_id in produced}
    removed: Dict[int, Dict[int, RemovedLotOut]] = {preparation_id: {} for preparation_id in produced}
    for row in rows:
        # In ordine di id: la riga più recente di un lotto è l'ultima, ed è attiva se il lotto è indicato.
        removed[row.preparation_id].pop(row.lot_id, None)
        if row.removed_at is not None:
            removed[row.preparation_id][row.lot_id] = RemovedLotOut.model_validate(row)
            continue
        # Scaduto dal giorno dopo la scadenza, nel giorno di produzione del laboratorio (D43).
        expired = row.expiry_date is not None and row.expiry_date < lab_day_start(produced[row.preparation_id])
        active[row.preparation_id].append(IngredientLotOut(**row._mapping, expired_when_used=expired))
    return {preparation_id: (active[preparation_id], list(removed[preparation_id].values())) for preparation_id in produced}
