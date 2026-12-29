"""Ricette, preparazioni ed etichette (PR-12a, docs/design/recipes-labels-backend.md).

Le ricette usano i prodotti del magazzino come ingredienti. Una preparazione salva lo snapshot
immutabile dell'etichetta (forma di RecipePreparation del frontend) con un codice lotto generato
dal server, univoco per installazione. Le preparazioni non scaricano il magazzino (Q-R1).
Ricette con preparazioni si archiviano invece di cancellarsi; le preparazioni si annullano.
Una preparazione richiede che gli allergeni di ogni ingrediente siano stati confermati (D49).
Può indicare i lotti usati per ogni ingrediente (D69, app/preparation_lots.py): fuori dall'etichetta.
"""
from datetime import date, datetime, timedelta, timezone
from typing import Dict, Iterable, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import and_, case, delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.v1.inventory import _rounded, _stock_buckets
from app.auth.dependencies import require_capability
from app.config import settings
from app.database import get_db
from app.lab_time import lab_day_start, lab_today
from app.models import (
    ALLERGEN_CODES,
    CapabilityEnum,
    Lot,
    Movement,
    PreparationLot,
    Product,
    Recipe,
    RecipeIngredient,
    RecipePreparation,
    Supplier,
    User,
)
from app.preparation_lots import PreparationLots, add_lots, lock_lots, lot_choices, read_lots
from app.schemas.recipe import (
    ImportIn,
    ImportReport,
    PreparationIn,
    PreparationLotsIn,
    PreparationOut,
    PreparationVoidIn,
    RecipeIn,
    RecipeIngredientOut,
    RecipeListItem,
    RecipeOut,
    RecipeUpdateIn,
    UsableLotOut,
    UsableLotsOut,
)

router = APIRouter(prefix="/recipes", tags=["recipes"])
preparations_router = APIRouter(prefix="/preparations", tags=["preparations"])

# Tentativi massimi per trovare un codice lotto libero (collisioni solo con codici importati).
MAX_LOT_CODE_ATTEMPTS = 1000
# Data di produzione più vecchia ammessa: oltre è quasi sempre un errore nell'anno (D43).
MAX_PRODUCTION_AGE_DAYS = 366


def conflict(code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"code": code, "message": message})


def not_found(what: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"{what} non trovata")


# --- Funzioni di supporto -----------------------------------------------------------------------
async def _stock_by_product(db: AsyncSession, product_ids: Iterable[int]) -> Dict[int, float]:
    """Giacenza (IN - OUT del ledger, senza gli annullati) per prodotto, nella sua unità."""
    ids = list(set(product_ids))
    if not ids:
        return {}
    signed = case((Movement.type == "IN", Movement.quantity), else_=-Movement.quantity)
    rows = await db.execute(
        select(Movement.product_id, func.coalesce(func.sum(signed), 0.0))
        .where(Movement.product_id.in_(ids), Movement.voided_at.is_(None))
        .group_by(Movement.product_id)
    )
    stock = {pid: 0.0 for pid in ids}
    stock.update({pid: round(float(q), 3) for pid, q in rows.all()})
    return stock


async def _load_recipe(db: AsyncSession, recipe_id: int, for_update: bool = False) -> Recipe:
    stmt = (
        select(Recipe)
        .where(Recipe.id == recipe_id)
        .options(selectinload(Recipe.ingredients).selectinload(RecipeIngredient.product))
    )
    if for_update:
        stmt = stmt.with_for_update(of=Recipe)
    recipe = (await db.execute(stmt)).scalar_one_or_none()
    if recipe is None:
        raise not_found("Ricetta")
    return recipe


async def _check_products(db: AsyncSession, product_ids: List[int]) -> None:
    if not product_ids:
        return
    found = set((await db.execute(select(Product.id).where(Product.id.in_(product_ids)))).scalars().all())
    missing = sorted(set(product_ids) - found)
    if missing:
        raise HTTPException(
            status_code=422,
            detail={"code": "product_not_found", "message": "Prodotti inesistenti negli ingredienti", "product_ids": missing},
        )


async def _check_name_free(db: AsyncSession, name: str, exclude_id: Optional[int] = None) -> None:
    stmt = select(Recipe.id).where(func.lower(Recipe.name) == name.lower(), Recipe.archived_at.is_(None))
    if exclude_id is not None:
        stmt = stmt.where(Recipe.id != exclude_id)
    if (await db.execute(stmt.limit(1))).first():
        raise conflict("recipe_name_exists", f"Esiste già una ricetta attiva chiamata \"{name}\".")


def _replace_ingredients(recipe: Recipe, data: RecipeIn) -> None:
    recipe.ingredients.clear()
    for position, ing in enumerate(data.ingredients):
        recipe.ingredients.append(
            RecipeIngredient(product_id=ing.product_id, quantity=ing.quantity, unit=ing.unit, position=position)
        )


async def _recipe_out(db: AsyncSession, recipe: Recipe) -> RecipeOut:
    stock = await _stock_by_product(db, [i.product_id for i in recipe.ingredients])
    prep_count = (
        await db.execute(select(func.count(RecipePreparation.id)).where(RecipePreparation.recipe_id == recipe.id))
    ).scalar_one()
    return RecipeOut(
        id=recipe.id,
        name=recipe.name,
        description=recipe.description,
        expected_yield=recipe.expected_yield,
        yield_unit=recipe.yield_unit,
        ingredient_count=len(recipe.ingredients),
        archived_at=recipe.archived_at,
        created_at=recipe.created_at,
        updated_at=recipe.updated_at,
        preparation_count=prep_count,
        ingredients=[
            RecipeIngredientOut(
                id=i.id,
                product_id=i.product_id,
                product_name=i.product.name,
                quantity=i.quantity,
                unit=i.unit,
                position=i.position,
                available_quantity=stock.get(i.product_id),
                product_unit=i.product.default_unit,
                allergens=_ordered(i.product.allergens or []),
                may_contain=_ordered(i.product.may_contain or []),
                allergens_verified=i.product.allergens_verified_at is not None,
            )
            for i in recipe.ingredients
        ],
    )


def expiry_date(produced_at: date, preset: str) -> date:
    """Scadenza dal preset: +3 giorni, +7 giorni o +2 anni (29/2 → 28/2).

    Stesse regole in src/util/labelDates.ts, che la mostra prima della conferma."""
    if preset == "3_days":
        return produced_at + timedelta(days=3)
    if preset == "7_days":
        return produced_at + timedelta(days=7)
    try:
        return produced_at.replace(year=produced_at.year + 2)
    except ValueError:
        return produced_at.replace(year=produced_at.year + 2, day=28)


def _label_expiry(produced_at: date, preset: str) -> date:
    """Scadenza dell'etichetta; 422 se la data di produzione non è plausibile (D43)."""
    def refuse(code: str, message: str) -> HTTPException:
        return HTTPException(status_code=422, detail={"code": code, "message": message})

    today = lab_today()
    if produced_at > today:
        raise refuse("production_date_in_future",
                     f"La data di produzione ({produced_at:%d/%m/%Y}) è nel futuro: oggi è il {today:%d/%m/%Y}.")
    if produced_at < today - timedelta(days=MAX_PRODUCTION_AGE_DAYS):
        raise refuse("production_date_too_old",
                     f"La data di produzione ({produced_at:%d/%m/%Y}) è di oltre un anno fa: controlla l'anno.")
    expires_at = expiry_date(produced_at, preset)
    if expires_at < today:
        raise refuse("label_already_expired",
                     f"L'etichetta sarebbe già scaduta il {expires_at:%d/%m/%Y}: "
                     "controlla la data di produzione e la durata.")
    return expires_at


async def next_lot_code(db: AsyncSession, day: date) -> str:
    """Codice lotto <prefisso>AAAAMMGG-NN, numerazione giornaliera per installazione (Q-R4).

    L'upsert sul contatore blocca la riga del giorno fino alla fine della transazione: due
    preparazioni contemporanee ottengono numeri diversi. I codici già presenti (es. importati
    dai browser in PR-12c) vengono saltati.
    """
    prefix = settings.lot_code_prefix
    for _ in range(MAX_LOT_CODE_ATTEMPTS):
        value = (
            await db.execute(
                text(
                    "INSERT INTO lot_code_counters (day, last_value) VALUES (:day, 1) "
                    "ON CONFLICT (day) DO UPDATE SET last_value = lot_code_counters.last_value + 1 "
                    "RETURNING last_value"
                ),
                {"day": day},
            )
        ).scalar_one()
        code = f"{prefix}{day:%Y%m%d}-{value:02d}"
        taken = await db.execute(select(RecipePreparation.id).where(RecipePreparation.lot_code == code).limit(1))
        if not taken.first():
            return code
    raise conflict("lot_code_exhausted", "Nessun codice lotto libero per questa data.")


def _ordered(codes: Iterable[str]) -> List[str]:
    present = set(codes)
    return [c for c in ALLERGEN_CODES if c in present]


# Peso in grammi di un'unità, per l'ordine degli ingredienti in etichetta (peso decrescente).
# I volumi valgono come l'acqua (1 l = 1 kg): approssimazione usata SOLO per ordinare, mai per
# convertire quantità di magazzino. Le unità senza un peso noto (pz) non sono confrontabili.
LABEL_WEIGHT_G = {"kg": 1000.0, "g": 1.0, "mg": 0.001, "l": 1000.0, "cl": 10.0, "ml": 1.0}


def _label_order(ingredient: dict) -> tuple:
    """Prima i pesi noti, dal maggiore; poi gli altri, nell'ordine della ricetta."""
    factor = LABEL_WEIGHT_G.get(ingredient["unit"].strip().lower())
    return (1, 0.0) if factor is None else (0, -ingredient["quantity"] * factor)


def build_label_snapshot(
    prep: RecipePreparation, recipe: Recipe, nutrition: Optional[Dict[str, float]], now: datetime
) -> dict:
    """Dati dell'etichetta nella forma di RecipePreparation (src/domain/recipeTypes.ts)."""
    ingredients = sorted(
        (
            {
                "itemId": str(i.product_id),
                "itemName": i.product.name,
                "labelName": i.product.label_name or i.product.name,
                "quantity": i.quantity,
                "unit": i.unit,
                "allergenTags": _ordered(i.product.allergens or []),
                "mayContain": _ordered(i.product.may_contain or []),
                # Quando sono stati confermati gli allergeni stampati (D49). Assente nelle etichette
                # create prima della migrazione 014: il frontend lo segnala alla ristampa.
                "allergensVerifiedAt": (
                    i.product.allergens_verified_at.isoformat() if i.product.allergens_verified_at else None
                ),
            }
            for i in recipe.ingredients
        ),
        key=_label_order,
    )
    allergens = _ordered(tag for ing in ingredients for tag in ing["allergenTags"])
    may_contain = [c for c in _ordered(tag for ing in ingredients for tag in ing["mayContain"]) if c not in allergens]
    snapshot = {
        "id": str(prep.id),
        "recipeId": str(recipe.id),
        "recipeNameSnapshot": recipe.name,
        "foodNameSnapshot": recipe.name,
        "producedAt": prep.produced_at.isoformat(),
        "producedQuantity": prep.produced_quantity,
        "producedUnit": prep.produced_unit,
        "lotCode": prep.lot_code,
        "shelfLifePreset": prep.shelf_life_preset,
        "dateType": prep.date_type,
        "expiresAt": prep.expires_at.isoformat(),
        "storageCondition": prep.storage_condition,
        "operatorName": prep.operator_name,
        "plantCode": prep.plant_code,
        "ingredientSnapshot": ingredients,
        "allergenSnapshot": allergens,
        "mayContainSnapshot": may_contain,
        "createdAt": now.isoformat(),
        "updatedAt": now.isoformat(),
    }
    if prep.net_quantity_label:
        snapshot["netQuantityLabel"] = prep.net_quantity_label
    if nutrition:
        snapshot["nutritionSnapshot"] = nutrition
    return snapshot


def _preparation_out(
    prep: RecipePreparation, lots: PreparationLots, voided_by_name: Optional[str] = None
) -> PreparationOut:
    ingredient_lots, removed_lots = lots
    return PreparationOut(
        id=prep.id,
        recipe_id=prep.recipe_id,
        lot_code=prep.lot_code,
        produced_at=prep.produced_at,
        expires_at=prep.expires_at,
        produced_quantity=prep.produced_quantity,
        produced_unit=prep.produced_unit,
        operator_name=prep.operator_name,
        plant_code=prep.plant_code,
        voided_at=prep.voided_at,
        voided_by_name=voided_by_name,
        void_reason=prep.void_reason,
        created_at=prep.created_at,
        label=prep.snapshot,
        ingredient_lots=ingredient_lots,
        removed_lots=removed_lots,
        lots_editable=prep.voided_at is None and prep.legacy_id is None,
        imported=prep.legacy_id is not None,
    )


async def _one_preparation_out(
    db: AsyncSession, prep: RecipePreparation, voided_by_name: Optional[str] = None
) -> PreparationOut:
    return _preparation_out(prep, (await read_lots(db, [prep]))[prep.id], voided_by_name)


# --- Ricette ------------------------------------------------------------------------------------
@router.get("", response_model=List[RecipeListItem])
async def list_recipes(
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    search: Optional[str] = Query(None, max_length=200),
    include_archived: bool = Query(False),
) -> List[RecipeListItem]:
    count = (
        select(func.count(RecipeIngredient.id))
        .where(RecipeIngredient.recipe_id == Recipe.id)
        .correlate(Recipe)
        .scalar_subquery()
    )
    stmt = select(Recipe, count.label("n"))
    if not include_archived:
        stmt = stmt.where(Recipe.archived_at.is_(None))
    if search:
        stmt = stmt.where(Recipe.name.ilike(f"%{search}%"))
    rows = (await db.execute(stmt.order_by(Recipe.id).offset(skip).limit(limit))).all()
    return [
        RecipeListItem(
            id=r.id,
            name=r.name,
            description=r.description,
            expected_yield=r.expected_yield,
            yield_unit=r.yield_unit,
            ingredient_count=n,
            archived_at=r.archived_at,
            created_at=r.created_at,
            updated_at=r.updated_at,
        )
        for r, n in rows
    ]


@router.get("/{recipe_id}", response_model=RecipeOut)
async def get_recipe(
    recipe_id: int,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
) -> RecipeOut:
    return await _recipe_out(db, await _load_recipe(db, recipe_id))


@router.get("/{recipe_id}/usable-lots", response_model=List[UsableLotsOut])
async def list_usable_lots(
    recipe_id: int,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> List[UsableLotsOut]:
    """Lotti con giacenza di ogni ingrediente, da indicare in una preparazione (D69).

    Prima quelli non scaduti, dalla scadenza più vicina; poi senza scadenza o non indicata; in fondo gli
    scaduti, dall'ultimo. A parità, per id. Un ingrediente senza lotti ha l'elenco vuoto.
    """
    recipe = await _load_recipe(db, recipe_id)
    units = {i.product_id: i.product.default_unit for i in recipe.ingredients}
    b = _stock_buckets()
    rows = await db.execute(
        select(
            Lot.id, Lot.product_id, Lot.lot_number, Lot.expiry_date, Lot.no_expiry,
            Supplier.name.label("supplier_name"), b.c.qty,
        )
        .join(b, and_(b.c.lot_id == Lot.id, b.c.product_id == Lot.product_id))
        .outerjoin(Supplier, Supplier.id == Lot.supplier_id)
        .where(b.c.product_id.in_(units), _rounded(b.c.qty) > 0)
        .order_by(Lot.id)
    )
    # Scaduto dal giorno dopo la scadenza, nel fuso del laboratorio (D43), come in Inventario.
    today = lab_day_start(lab_today())
    lots: Dict[int, List[UsableLotOut]] = {product_id: [] for product_id in units}
    for r in rows.all():
        lots[r.product_id].append(UsableLotOut(
            lot_id=r.id,
            lot_number=r.lot_number,
            supplier_name=r.supplier_name,
            expiry_date=r.expiry_date,
            no_expiry=r.no_expiry,
            expired=r.expiry_date is not None and r.expiry_date < today,
            stock=round(float(r.qty), 3),
            unit=units[r.product_id],
        ))

    def order(lot: UsableLotOut) -> tuple:
        if lot.expiry_date is None:
            return (1, 0.0)
        when = lot.expiry_date.timestamp()
        return (2, -when) if lot.expired else (0, when)

    return [UsableLotsOut(product_id=pid, lots=sorted(found, key=order)) for pid, found in lots.items()]


@router.post("", response_model=RecipeOut, status_code=status.HTTP_201_CREATED)
async def create_recipe(
    data: RecipeIn,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> RecipeOut:
    await _check_products(db, [i.product_id for i in data.ingredients])
    await _check_name_free(db, data.name)
    recipe = Recipe(
        name=data.name,
        description=data.description,
        expected_yield=data.expected_yield,
        yield_unit=data.yield_unit,
        created_by=current_user.id,
        ingredients=[],
    )
    _replace_ingredients(recipe, data)
    db.add(recipe)
    await db.commit()
    return await _recipe_out(db, await _load_recipe(db, recipe.id))


@router.post("/import", response_model=ImportReport)
async def import_local_recipes(
    data: ImportIn,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_ACCESS_SETTINGS)),
    db: AsyncSession = Depends(get_db),
) -> ImportReport:
    """Import una tantum di ricette e preparazioni salvate nei browser (PR-12c, solo admin).

    Idempotente sull'id locale (`legacy_id`): una seconda esecuzione non crea nulla. In una sola
    transazione per richiesta. Gli ingredienti si abbinano ai prodotti per nome esatto: i nomi
    senza corrispondenza unica restano nel rapporto e la riga non si importa; una ricetta rimasta
    senza righe si importa ed è indicata nel rapporto: non si può preparare (D60). Un nome già usato
    da una ricetta attiva diventa "<nome> (importata)". Un codice lotto già presente riceve il
    suffisso -dev<n>, anche nello snapshot. Lo snapshot dell'etichetta si conserva com'è
    stampato. Nessun dato esistente viene modificato.
    """
    report = ImportReport()

    for item in data.recipes:
        if (await db.execute(select(Recipe.id).where(Recipe.legacy_id == item.legacy_id))).first():
            report.recipes_existing += 1
            continue
        name, n = item.name.strip(), 1
        while (await db.execute(
            select(Recipe.id).where(func.lower(Recipe.name) == name.lower(), Recipe.archived_at.is_(None)).limit(1)
        )).first():
            name = f"{item.name.strip()} (importata{'' if n == 1 else f' {n}'})"
            n += 1
        if name != item.name.strip():
            report.recipes_renamed.append({"legacy_id": item.legacy_id, "from": item.name, "to": name})
        recipe = Recipe(
            name=name,
            description=item.description,
            expected_yield=item.expected_yield,
            yield_unit=item.yield_unit,
            created_by=current_user.id,
            legacy_id=item.legacy_id,
            ingredients=[],
        )
        used = set()
        for ing in item.ingredients:
            ids = (await db.execute(select(Product.id).where(Product.name == ing.product_name))).scalars().all()
            reason = None
            if not ids:
                reason = "nessun prodotto con questo nome"
            elif len(ids) > 1:
                reason = "più prodotti con questo nome"
            elif ids[0] in used:
                reason = "prodotto già presente nella ricetta"
            if reason:
                report.ingredients_unmatched.append({"recipe": name, "product_name": ing.product_name, "reason": reason})
                continue
            used.add(ids[0])
            recipe.ingredients.append(RecipeIngredient(
                product_id=ids[0], quantity=ing.quantity, unit=ing.unit, position=len(recipe.ingredients),
            ))
        if not recipe.ingredients:
            report.recipes_without_ingredients.append(name)
        db.add(recipe)
        await db.flush()
        report.recipes_created += 1

    for item in data.preparations:
        if (await db.execute(select(RecipePreparation.id).where(RecipePreparation.legacy_id == item.legacy_id))).first():
            report.preparations_existing += 1
            continue
        recipe_id = (await db.execute(select(Recipe.id).where(Recipe.legacy_id == item.recipe_legacy_id))).scalar_one_or_none()
        if recipe_id is None:
            report.preparations_without_recipe.append(item.legacy_id)
            continue
        lot_code, n = item.lot_code, 1
        while (await db.execute(select(RecipePreparation.id).where(RecipePreparation.lot_code == lot_code).limit(1))).first():
            lot_code = f"{item.lot_code}-dev{n}"
            n += 1
        snapshot = dict(item.snapshot)
        if lot_code != item.lot_code:
            report.lot_codes_renamed.append({"from": item.lot_code, "to": lot_code})
            snapshot["lotCode"] = lot_code
        db.add(RecipePreparation(
            recipe_id=recipe_id,
            lot_code=lot_code,
            produced_at=item.produced_at,
            produced_quantity=item.produced_quantity,
            produced_unit=item.produced_unit,
            net_quantity_label=item.net_quantity_label,
            shelf_life_preset=item.shelf_life_preset,
            date_type=item.date_type,
            storage_condition=item.storage_condition,
            expires_at=item.expires_at,
            operator_user_id=None,
            operator_name=item.operator_name,
            plant_code=item.plant_code,
            snapshot=snapshot,
            legacy_id=item.legacy_id,
            created_at=item.created_at or datetime.now(timezone.utc),
        ))
        await db.flush()
        report.preparations_created += 1

    await db.commit()
    return report


@router.put("/{recipe_id}", response_model=RecipeOut)
async def update_recipe(
    recipe_id: int,
    data: RecipeUpdateIn,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_EDIT)),
    db: AsyncSession = Depends(get_db),
) -> RecipeOut:
    """Sostituisce campi e righe della ricetta in una transazione. Le preparazioni già
    create non cambiano: hanno il loro snapshot."""
    recipe = await _load_recipe(db, recipe_id, for_update=True)
    if recipe.archived_at is not None:
        raise conflict("recipe_archived", "La ricetta è archiviata: ripristinala prima di modificarla.")
    # Riga già bloccata (FOR UPDATE): tra due salvataggi contemporanei il secondo vede la data nuova (D53).
    if data.expected_updated_at is not None and data.expected_updated_at != recipe.updated_at:
        raise conflict(
            "recipe_changed",
            "La ricetta è cambiata dopo che l'hai aperta, forse da un altro dispositivo: "
            "questo salvataggio non è stato applicato.",
        )
    await _check_products(db, [i.product_id for i in data.ingredients])
    await _check_name_free(db, data.name, exclude_id=recipe_id)
    recipe.name = data.name
    recipe.description = data.description
    recipe.expected_yield = data.expected_yield
    recipe.yield_unit = data.yield_unit
    recipe.updated_at = datetime.now(timezone.utc)
    # Prima si cancellano le righe vecchie, poi si inseriscono le nuove: nel flush SQLAlchemy
    # farebbe gli INSERT prima dei DELETE e reinserire lo stesso prodotto violerebbe
    # uq_recipe_ingredients_recipe_product.
    await db.execute(delete(RecipeIngredient).where(RecipeIngredient.recipe_id == recipe_id))
    for position, ing in enumerate(data.ingredients):
        db.add(RecipeIngredient(recipe_id=recipe_id, product_id=ing.product_id, quantity=ing.quantity,
                                unit=ing.unit, position=position))
    await db.commit()
    db.expire_all()
    return await _recipe_out(db, await _load_recipe(db, recipe_id))


@router.post("/{recipe_id}/archive", response_model=RecipeOut)
async def archive_recipe(
    recipe_id: int,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_DELETE)),
    db: AsyncSession = Depends(get_db),
) -> RecipeOut:
    recipe = await _load_recipe(db, recipe_id, for_update=True)
    if recipe.archived_at is None:
        recipe.archived_at = datetime.now(timezone.utc)
        await db.commit()
    return await _recipe_out(db, await _load_recipe(db, recipe_id))


@router.post("/{recipe_id}/restore", response_model=RecipeOut)
async def restore_recipe(
    recipe_id: int,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_DELETE)),
    db: AsyncSession = Depends(get_db),
) -> RecipeOut:
    recipe = await _load_recipe(db, recipe_id, for_update=True)
    if recipe.archived_at is not None:
        await _check_name_free(db, recipe.name, exclude_id=recipe_id)
        recipe.archived_at = None
        await db.commit()
    return await _recipe_out(db, await _load_recipe(db, recipe_id))


@router.delete("/{recipe_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_recipe(
    recipe_id: int,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_DELETE)),
    db: AsyncSession = Depends(get_db),
) -> None:
    recipe = await _load_recipe(db, recipe_id, for_update=True)
    has_preps = (
        await db.execute(select(RecipePreparation.id).where(RecipePreparation.recipe_id == recipe_id).limit(1))
    ).first()
    if has_preps:
        raise conflict(
            "recipe_has_preparations",
            "La ricetta ha preparazioni (etichette stampate): si può solo archiviare.",
        )
    await db.delete(recipe)
    await db.commit()


@router.post("/{recipe_id}/preparations", response_model=PreparationOut, status_code=status.HTTP_201_CREATED)
async def create_preparation(
    recipe_id: int,
    data: PreparationIn,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_CREATE)),
    db: AsyncSession = Depends(get_db),
) -> PreparationOut:
    """Crea una preparazione: scadenza, codice lotto, operatore (utente autenticato),
    stabilimento (LABEL_PLANT_CODE) e snapshot dell'etichetta sono calcolati dal server."""
    recipe = await _load_recipe(db, recipe_id)
    if recipe.archived_at is not None:
        raise conflict("recipe_archived", "La ricetta è archiviata: non si possono creare preparazioni.")
    # Ricetta senza ingredienti (versioni vecchie, import senza righe abbinate): l'etichetta uscirebbe
    # senza elenco e senza allergeni, e il controllo qui sotto non avrebbe nulla da verificare (D60).
    if not recipe.ingredients:
        raise conflict(
            "recipe_without_ingredients",
            "La ricetta non ha ingredienti: aggiungili prima di preparare l'etichetta.",
        )
    # Allergeni mai confermati o modificati dopo la conferma: niente etichetta (D49). Prima di
    # next_lot_code, così un rifiuto non consuma un numero di lotto.
    unverified = [i.product for i in recipe.ingredients if i.product.allergens_verified_at is None]
    if unverified:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "allergens_unverified",
                "message": "Allergeni da verificare: " + ", ".join(p.name for p in unverified) + ".",
                "products": [{"id": p.id, "name": p.name} for p in unverified],
            },
        )
    now = datetime.now(timezone.utc)
    # Anche questi rifiuti vengono prima di next_lot_code.
    produced_at = data.produced_at or lab_today()
    expires_at = _label_expiry(produced_at, data.shelf_life_preset)
    lots = await lock_lots(db, lot_choices(data.ingredient_lots or [], {i.product_id for i in recipe.ingredients}))
    prep = RecipePreparation(
        recipe_id=recipe.id,
        lot_code=await next_lot_code(db, produced_at),
        produced_at=produced_at,
        produced_quantity=data.produced_quantity,
        produced_unit=data.produced_unit or recipe.yield_unit,
        net_quantity_label=data.net_quantity_label,
        shelf_life_preset=data.shelf_life_preset,
        date_type=data.date_type,
        storage_condition=data.storage_condition,
        expires_at=expires_at,
        operator_user_id=current_user.id,
        operator_name=current_user.username,
        plant_code=settings.label_plant_code,
        snapshot={},
        created_at=now,
    )
    db.add(prep)
    await db.flush()
    prep.snapshot = build_label_snapshot(prep, recipe, data.nutrition, now)
    add_lots(db, prep.id, lots, current_user, now)
    await db.commit()
    await db.refresh(prep)
    return await _one_preparation_out(db, prep)


# --- Preparazioni (archivio e ristampa delle etichette) -----------------------------------------
@preparations_router.get("", response_model=List[PreparationOut])
async def list_preparations(
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    recipe_id: Optional[int] = Query(None),
    include_voided: bool = Query(True),
) -> List[PreparationOut]:
    """Dalla più recente (id decrescente, ordine stabile per la paginazione)."""
    stmt = select(RecipePreparation, User.username).outerjoin(User, User.id == RecipePreparation.voided_by)
    if recipe_id is not None:
        stmt = stmt.where(RecipePreparation.recipe_id == recipe_id)
    if not include_voided:
        stmt = stmt.where(RecipePreparation.voided_at.is_(None))
    rows = (await db.execute(stmt.order_by(RecipePreparation.id.desc()).offset(skip).limit(limit))).all()
    lots = await read_lots(db, [p for p, _ in rows])
    return [_preparation_out(p, lots[p.id], voided_by_name) for p, voided_by_name in rows]


@preparations_router.get("/{preparation_id}", response_model=PreparationOut)
async def get_preparation(
    preparation_id: int,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_READ)),
    db: AsyncSession = Depends(get_db),
) -> PreparationOut:
    prep = await db.get(RecipePreparation, preparation_id)
    if prep is None:
        raise not_found("Preparazione")
    voider = await db.get(User, prep.voided_by) if prep.voided_by is not None else None
    return await _one_preparation_out(db, prep, voider.username if voider else None)


@preparations_router.put("/{preparation_id}/lots", response_model=PreparationOut)
async def correct_preparation_lots(
    preparation_id: int,
    data: PreparationLotsIn,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_EDIT)),
    db: AsyncSession = Depends(get_db),
) -> PreparationOut:
    """Corregge i lotti indicati (D69): i lotti tolti restano registrati, con chi li ha tolti e quando.

    Gli ingredienti sono quelli dell'etichetta, non della ricetta di oggi. Un lotto già indicato può
    restare anche se il suo carico è stato annullato dopo. L'etichetta non cambia.
    """
    prep = (
        await db.execute(select(RecipePreparation).where(RecipePreparation.id == preparation_id).with_for_update())
    ).scalar_one_or_none()
    if prep is None:
        raise not_found("Preparazione")
    if prep.voided_at is not None:
        raise conflict("preparation_voided", "La preparazione è annullata: i suoi lotti non si correggono più.")
    if prep.legacy_id is not None:
        raise conflict(
            "preparation_imported",
            "La preparazione viene dal vecchio archivio: i lotti degli ingredienti non si possono indicare.",
        )
    # Riga della preparazione già bloccata: tra due correzioni contemporanee la seconda vede la prima.
    active = (
        await db.execute(
            select(PreparationLot.id, PreparationLot.lot_id, PreparationLot.product_id)
            .where(PreparationLot.preparation_id == preparation_id, PreparationLot.removed_at.is_(None))
        )
    ).all()
    if set(data.seen_lot_ids) != {row.lot_id for row in active}:
        raise conflict(
            "lots_changed",
            "I lotti di questa preparazione sono stati corretti nel frattempo, forse da un altro dispositivo: "
            "questa correzione non è stata salvata.",
        )
    ingredients = {int(i["itemId"]) for i in prep.snapshot["ingredientSnapshot"]}
    choices = lot_choices(data.ingredient_lots, ingredients)
    lots = await lock_lots(db, choices - {(row.lot_id, row.product_id) for row in active})
    now = datetime.now(timezone.utc)
    removed = [row.id for row in active if (row.lot_id, row.product_id) not in choices]
    if removed:
        await db.execute(
            update(PreparationLot).where(PreparationLot.id.in_(removed))
            .values(removed_at=now, removed_by=current_user.id)
        )
    add_lots(db, prep.id, lots, current_user, now)
    await db.commit()
    return await _one_preparation_out(db, prep)


@preparations_router.post("/{preparation_id}/void", response_model=PreparationOut)
async def void_preparation(
    preparation_id: int,
    data: PreparationVoidIn,
    current_user: User = Depends(require_capability(CapabilityEnum.CAN_DELETE)),
    db: AsyncSession = Depends(get_db),
) -> PreparationOut:
    """Annulla una preparazione (Q-R7): resta consultabile, con data, motivo e autore."""
    prep = (
        await db.execute(select(RecipePreparation).where(RecipePreparation.id == preparation_id).with_for_update())
    ).scalar_one_or_none()
    if prep is None:
        raise not_found("Preparazione")
    if prep.voided_at is not None:
        raise conflict("preparation_voided", "La preparazione è già annullata.")
    prep.voided_at = datetime.now(timezone.utc)
    prep.void_reason = data.reason
    prep.voided_by = current_user.id
    await db.commit()
    await db.refresh(prep)
    return await _one_preparation_out(db, prep, current_user.username)
