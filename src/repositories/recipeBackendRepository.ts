/**
 * Ricette, preparazioni ed etichette dal backend (PR-12b, API di PR-12a).
 *
 * Solo chiamate REST: nessuna scrittura in Dexie (nessuna cache nuova, decisione del perimetro
 * di PR-12b). Lo snapshot dell'etichetta arriva dal server già nella forma di
 * `RecipePreparation` (src/domain/recipeTypes.ts) e va passato a `LabelPreviewModal` così com'è.
 */
import apiClient from '../api/client';
import { fetchAllPages } from './cacheSync';
import type { RecipePreparation, LabelDateType, ShelfLifePreset, StorageCondition } from '../domain/recipeTypes';
import type { AllergenTag } from '../domain/inventoryTypes';

/** I 14 allergeni UE nell'ordine del backend (ALLERGEN_CODES). */
export const ALLERGEN_CODES: AllergenTag[] = [
  'cereals_containing_gluten', 'crustaceans', 'eggs', 'fish', 'peanuts', 'soybeans', 'milk',
  'nuts', 'celery', 'mustard', 'sesame', 'sulphites', 'lupin', 'molluscs',
];

export interface RecipeSummary {
  id: number;
  name: string;
  description?: string;
  expectedYield: number;
  yieldUnit: string;
  ingredientCount: number;
}

export interface RecipeIngredientView {
  id: number;
  productId: number;
  productName: string;
  quantity: number;
  unit: string;
  /** Giacenza del prodotto (IN - OUT), nella sua unità: solo informativa. */
  availableQuantity: number | null;
  productUnit: string | null;
}

export interface RecipeDetailView extends RecipeSummary {
  ingredients: RecipeIngredientView[];
  preparationCount: number;
}

export interface NewRecipeInput {
  name: string;
  description?: string;
  expectedYield: number;
  yieldUnit: string;
  ingredients: { productId: number; quantity: number; unit: string }[];
}

export interface NewPreparationInput {
  producedQuantity: number;
  producedUnit?: string;
  shelfLifePreset: ShelfLifePreset;
  dateType: LabelDateType;
  storageCondition: StorageCondition;
}

export interface PreparationView {
  id: number;
  recipeId: number;
  lotCode: string;
  voidedAt: string | null;
  /** Dati dell'etichetta, immutabili, nella forma attesa da LabelPreviewModal. */
  label: RecipePreparation;
}

export interface ProductLabelData {
  id: number;
  name: string;
  labelName: string;
  allergens: AllergenTag[];
  mayContain: AllergenTag[];
}

function mapSummary(d: any): RecipeSummary {
  return {
    id: d.id,
    name: d.name,
    description: d.description ?? undefined,
    expectedYield: d.expected_yield,
    yieldUnit: d.yield_unit,
    ingredientCount: d.ingredient_count,
  };
}

function mapDetail(d: any): RecipeDetailView {
  return {
    ...mapSummary(d),
    preparationCount: d.preparation_count,
    ingredients: (d.ingredients ?? []).map((i: any) => ({
      id: i.id,
      productId: i.product_id,
      productName: i.product_name,
      quantity: i.quantity,
      unit: i.unit,
      availableQuantity: i.available_quantity ?? null,
      productUnit: i.product_unit ?? null,
    })),
  };
}

/**
 * Data senza ora (AAAA-MM-GG, come la salva il backend) → mezzogiorno locale. `new Date('2026-03-13')`
 * è la mezzanotte UTC: a ovest di Greenwich LabelPreviewModal stamperebbe il giorno prima.
 * Lo snapshot nel DB non cambia; cambia solo il valore passato al componente.
 */
export function toLocalDisplayDate(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value;
}

export function mapPreparation(d: any): PreparationView {
  const label: RecipePreparation = {
    ...d.label,
    producedAt: toLocalDisplayDate(d.label.producedAt),
    expiresAt: toLocalDisplayDate(d.label.expiresAt),
  };
  return { id: d.id, recipeId: d.recipe_id, lotCode: d.lot_code, voidedAt: d.voided_at ?? null, label };
}

/** Ricette attive (tutte le pagine). */
export async function listRecipesBackend(): Promise<RecipeSummary[]> {
  return (await fetchAllPages<any>('/recipes')).map(mapSummary);
}

export async function getRecipeBackend(id: number): Promise<RecipeDetailView> {
  return mapDetail((await apiClient.get(`/recipes/${id}`)).data);
}

export async function createRecipeBackend(input: NewRecipeInput): Promise<RecipeDetailView> {
  const response = await apiClient.post('/recipes', {
    name: input.name,
    description: input.description || null,
    expected_yield: input.expectedYield,
    yield_unit: input.yieldUnit,
    ingredients: input.ingredients.map((i) => ({ product_id: i.productId, quantity: i.quantity, unit: i.unit })),
  });
  return mapDetail(response.data);
}

/** Preparazione: scadenza, codice lotto, operatore, stabilimento e snapshot li calcola il server. */
export async function createPreparationBackend(recipeId: number, input: NewPreparationInput): Promise<PreparationView> {
  const response = await apiClient.post(`/recipes/${recipeId}/preparations`, {
    produced_quantity: input.producedQuantity,
    produced_unit: input.producedUnit,
    shelf_life_preset: input.shelfLifePreset,
    date_type: input.dateType,
    storage_condition: input.storageCondition,
  });
  return mapPreparation(response.data);
}

/** Preparazioni dalla più recente (tutte le pagine), facoltativamente di una sola ricetta. */
export async function listPreparationsBackend(recipeId?: number): Promise<PreparationView[]> {
  const params: Record<string, number> = {};
  if (recipeId !== undefined) params.recipe_id = recipeId;
  return (await fetchAllPages<any>('/preparations', params)).map(mapPreparation);
}

export async function getPreparationBackend(id: number): Promise<PreparationView> {
  return mapPreparation((await apiClient.get(`/preparations/${id}`)).data);
}

export async function getProductLabelBackend(productId: number): Promise<ProductLabelData> {
  const d = (await apiClient.get(`/products/${productId}`)).data;
  return { id: d.id, name: d.name, labelName: d.label_name ?? '', allergens: d.allergens ?? [], mayContain: d.may_contain ?? [] };
}

/** Nome in etichetta e allergeni del prodotto (canEdit). Stringa vuota = nessun nome in etichetta. */
export async function updateProductLabelBackend(
  productId: number,
  data: { labelName: string; allergens: AllergenTag[]; mayContain: AllergenTag[] },
): Promise<ProductLabelData> {
  const d = (
    await apiClient.patch(`/products/${productId}`, {
      label_name: data.labelName.trim() || null,
      allergens: data.allergens,
      may_contain: data.mayContain,
    })
  ).data;
  return { id: d.id, name: d.name, labelName: d.label_name ?? '', allergens: d.allergens ?? [], mayContain: d.may_contain ?? [] };
}

/**
 * Messaggio comprensibile per un errore delle API di ricette ed etichette:
 * 401 sessione, 403 permessi, 404, 409 e 422 con il dettaglio del server, backend irraggiungibile.
 */
export function describeApiError(err: any, fallback: string): string {
  const status: number | undefined = err?.response?.status;
  const detail = err?.response?.data?.detail;
  const serverMessage =
    typeof detail === 'string'
      ? detail
      : typeof detail?.message === 'string'
        ? detail.message
        : Array.isArray(detail) && typeof detail[0]?.msg === 'string'
          ? detail.map((d: any) => String(d.msg).replace(/^Value error, /, '')).join('; ')
          : undefined;
  if (status === 401) return 'Sessione scaduta: accedi di nuovo.';
  if (status === 403) return 'Non hai i permessi per questa operazione.';
  if (status === 404) return serverMessage ?? 'Elemento non trovato.';
  if (status === 409) return serverMessage ?? 'Operazione in conflitto con i dati esistenti.';
  if (status === 422) return `Dati non validi: ${serverMessage ?? 'controlla i campi.'}`;
  if (status !== undefined && status >= 500) return `${fallback} (errore del server ${status}).`;
  if (!err?.response) return `${fallback}: backend non raggiungibile.`;
  return serverMessage ?? fallback;
}
