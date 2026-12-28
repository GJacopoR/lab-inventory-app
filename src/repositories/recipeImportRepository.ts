/**
 * Import una tantum di ricette e preparazioni salvate nel browser (Dexie) nel backend
 * (PR-12c, pagina Migrazione, solo admin).
 *
 * Legge le tabelle locali `recipes`, `recipeIngredients`, `inventoryItems` e
 * `recipePreparations` in sola lettura: nulla viene modificato o cancellato in Dexie.
 * L'endpoint `POST /recipes/import` è idempotente sull'id locale, quindi l'import si può
 * ripetere senza duplicati. Gli ingredienti si abbinano ai prodotti del backend per nome esatto
 * (lato server); lo snapshot dell'etichetta si conserva così com'era stampato.
 */
import apiClient from '../api/client';
import { db } from './db';
import type { Recipe, RecipeIngredient, RecipePreparation } from '../domain/recipeTypes';
import type { InventoryItem } from '../domain/inventoryTypes';

/** Elementi per richiesta: i limiti del backend sono 1000 ricette e 500 preparazioni. */
export const IMPORT_CHUNK = 200;

export interface LocalRecipeData {
  recipes: Recipe[];
  ingredients: RecipeIngredient[];
  items: InventoryItem[];
  preparations: RecipePreparation[];
}

export interface RecipeImportReport {
  localRecipes: number;
  localPreparations: number;
  recipesCreated: number;
  recipesExisting: number;
  recipesRenamed: { from: string; to: string }[];
  ingredientsUnmatched: { recipe: string; productName: string; reason: string }[];
  /** Ricette importate senza alcuna riga: il server non le prepara finché non si completano (D60). */
  recipesWithoutIngredients: string[];
  preparationsCreated: number;
  preparationsExisting: number;
  preparationsWithoutRecipe: string[];
  lotCodesRenamed: { from: string; to: string }[];
  /** Elementi locali non inviati perché incompleti (es. quantità non valida). */
  skipped: { kind: 'ricetta' | 'preparazione'; name: string; reason: string }[];
}

/** Lettura delle tabelle locali (sola lettura). */
export async function readLocalRecipeData(): Promise<LocalRecipeData> {
  const [recipes, ingredients, items, preparations] = await Promise.all([
    db.recipes.toArray(),
    db.recipeIngredients.toArray(),
    db.inventoryItems.toArray(),
    db.recipePreparations.toArray(),
  ]);
  return { recipes, ingredients, items, preparations };
}

/** Data locale AAAA-MM-GG di un istante ISO (il giorno stampato in etichetta). */
export function localDay(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** Corpo delle richieste di import e righe scartate in locale. */
export function buildImportPayload(local: LocalRecipeData) {
  const itemName = new Map(local.items.map((i) => [i.id, i.name]));
  const skipped: RecipeImportReport['skipped'] = [];
  const unmatchedLocal: RecipeImportReport['ingredientsUnmatched'] = [];

  const recipes = local.recipes.flatMap((r) => {
    if (!r.name?.trim() || !positive(r.expectedYield) || !r.yieldUnit) {
      skipped.push({ kind: 'ricetta', name: r.name || r.id, reason: 'nome, resa o unità di resa mancanti' });
      return [];
    }
    const ingredients = local.ingredients
      .filter((i) => i.recipeId === r.id)
      .flatMap((i) => {
        const name = itemName.get(i.inventoryItemId);
        if (!name || !positive(i.quantity) || !i.unit) {
          unmatchedLocal.push({ recipe: r.name, productName: name ?? i.inventoryItemId,
            reason: name ? 'quantità o unità non valide' : 'articolo locale mancante' });
          return [];
        }
        return [{ product_name: name, quantity: i.quantity, unit: i.unit }];
      });
    return [{ legacy_id: r.id, name: r.name.trim(), description: r.description || null,
      expected_yield: r.expectedYield, yield_unit: r.yieldUnit, ingredients }];
  });

  const preparations = local.preparations.flatMap((p) => {
    const produced = localDay(p.producedAt);
    const expires = localDay(p.expiresAt);
    if (!produced || !expires || !positive(p.producedQuantity) || !p.lotCode || p.lotCode.length > 30) {
      skipped.push({ kind: 'preparazione', name: p.lotCode || p.id, reason: 'date, quantità o codice lotto non validi' });
      return [];
    }
    return [{
      legacy_id: p.id,
      recipe_legacy_id: p.recipeId,
      lot_code: p.lotCode,
      produced_at: produced,
      expires_at: expires,
      produced_quantity: p.producedQuantity,
      produced_unit: p.producedUnit,
      net_quantity_label: p.netQuantityLabel || null,
      shelf_life_preset: p.shelfLifePreset,
      date_type: p.dateType,
      storage_condition: p.storageCondition,
      operator_name: p.operatorName ?? '',
      plant_code: p.plantCode ?? '',
      created_at: p.createdAt || null,
      snapshot: p,
    }];
  });

  return { recipes, preparations, skipped, unmatchedLocal };
}

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Esegue l'import: prima le ricette, poi le preparazioni (che le riferiscono), a blocchi. */
export async function importLocalRecipes(): Promise<RecipeImportReport> {
  const local = await readLocalRecipeData();
  const payload = buildImportPayload(local);
  const report: RecipeImportReport = {
    localRecipes: local.recipes.length,
    localPreparations: local.preparations.length,
    recipesCreated: 0,
    recipesExisting: 0,
    recipesRenamed: [],
    ingredientsUnmatched: [...payload.unmatchedLocal],
    recipesWithoutIngredients: [],
    preparationsCreated: 0,
    preparationsExisting: 0,
    preparationsWithoutRecipe: [],
    lotCodesRenamed: [],
    skipped: payload.skipped,
  };
  const send = async (body: object) => {
    const r = (await apiClient.post('/recipes/import', body)).data;
    report.recipesCreated += r.recipes_created;
    report.recipesExisting += r.recipes_existing;
    report.recipesRenamed.push(...r.recipes_renamed.map((x: any) => ({ from: x.from, to: x.to })));
    report.ingredientsUnmatched.push(...r.ingredients_unmatched.map((x: any) => ({
      recipe: x.recipe, productName: x.product_name, reason: x.reason })));
    report.recipesWithoutIngredients.push(...(r.recipes_without_ingredients ?? []));
    report.preparationsCreated += r.preparations_created;
    report.preparationsExisting += r.preparations_existing;
    report.preparationsWithoutRecipe.push(...r.preparations_without_recipe);
    report.lotCodesRenamed.push(...r.lot_codes_renamed);
  };
  for (const recipes of chunks(payload.recipes, IMPORT_CHUNK)) await send({ recipes });
  for (const preparations of chunks(payload.preparations, IMPORT_CHUNK)) await send({ preparations });
  return report;
}
