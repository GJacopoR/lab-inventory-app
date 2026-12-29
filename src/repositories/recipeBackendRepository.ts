/**
 * Ricette, preparazioni ed etichette dal backend (PR-12b, API di PR-12a).
 *
 * Solo chiamate REST: nessuna scrittura in Dexie (nessuna cache nuova, decisione del perimetro
 * di PR-12b). Lo snapshot dell'etichetta arriva dal server già nella forma di
 * `RecipePreparation` (src/domain/recipeTypes.ts) e va passato a `LabelPreviewModal` così com'è.
 */
import apiClient from '../api/client';
import { fetchAllPages } from './cacheSync';
import { TOO_MANY_REQUESTS_MESSAGE } from '../util/online';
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
  /** Data di archiviazione; assente = ricetta attiva. */
  archivedAt?: string;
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
  allergens: AllergenTag[];
  mayContain: AllergenTag[];
  /** false = allergeni da verificare: il server rifiuta le preparazioni (D49). */
  allergensVerified: boolean;
}

export interface RecipeDetailView extends RecipeSummary {
  ingredients: RecipeIngredientView[];
  preparationCount: number;
  /** Ultima modifica, com'è scritta dal server: si rimanda uguale per accorgersi dei conflitti (D53). */
  updatedAt?: string;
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
  /** Data di produzione mostrata nel modulo, AAAA-MM-GG (D43). */
  producedAt: string;
  /** Lotti usati (D69): un ingrediente assente resta senza lotto indicato. */
  ingredientLots?: UsedLot[];
}

/** Lotto di magazzino indicato per un ingrediente. */
export interface UsedLot {
  id: number;
  productId: number;
}

/** Lotto registrato in una preparazione (D69). */
export interface IngredientLotView extends UsedLot {
  /** Numero di oggi e numero che aveva quando è stato indicato: dal Catalogo si può correggere. */
  number: string;
  recordedNumber: string;
  /** Più di uno se la merce con questo numero è arrivata da fornitori diversi. */
  supplierNames: string[];
  expiryDate: string | null;
  noExpiry: boolean;
  expiredWhenUsed: boolean;
  /** Carico annullato (D67): il giorno della produzione il lotto non risultava arrivato. */
  loadVoided: boolean;
  addedByName: string | null;
  addedAt: string;
}

/** Lotto tolto da una preparazione con una correzione, e non più indicato (D69). */
export interface RemovedLotView extends UsedLot {
  number: string;
  recordedNumber: string;
  removedByName: string | null;
  removedAt: string;
}

export interface PreparationView {
  id: number;
  recipeId: number;
  lotCode: string;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  /** Lotti degli ingredienti (D69); null = il server non li manda, cioè non si sa. */
  ingredientLots: IngredientLotView[] | null;
  removedLots: RemovedLotView[];
  lotsEditable: boolean;
  /** Importata dal vecchio archivio, senza lotti. */
  imported: boolean;
  /** Dati dell'etichetta, immutabili, nella forma attesa da LabelPreviewModal. */
  label: RecipePreparation;
}

export interface ProductLabelData {
  id: number;
  name: string;
  labelName: string;
  allergens: AllergenTag[];
  mayContain: AllergenTag[];
  /** Conferma degli allergeni (D49); null = da verificare. */
  verifiedAt: string | null;
  verifiedByName: string | null;
}

function mapProductLabel(d: any): ProductLabelData {
  return {
    id: d.id,
    name: d.name,
    labelName: d.label_name ?? '',
    allergens: d.allergens ?? [],
    mayContain: d.may_contain ?? [],
    verifiedAt: d.allergens_verified_at ?? null,
    verifiedByName: d.allergens_verified_by_name ?? null,
  };
}

function mapSummary(d: any): RecipeSummary {
  return {
    id: d.id,
    name: d.name,
    description: d.description ?? undefined,
    expectedYield: d.expected_yield,
    yieldUnit: d.yield_unit,
    ingredientCount: d.ingredient_count,
    archivedAt: d.archived_at ?? undefined,
  };
}

function mapDetail(d: any): RecipeDetailView {
  return {
    ...mapSummary(d),
    preparationCount: d.preparation_count,
    updatedAt: d.updated_at,
    ingredients: (d.ingredients ?? []).map((i: any) => ({
      id: i.id,
      productId: i.product_id,
      productName: i.product_name,
      quantity: i.quantity,
      unit: i.unit,
      availableQuantity: i.available_quantity ?? null,
      productUnit: i.product_unit ?? null,
      allergens: i.allergens ?? [],
      mayContain: i.may_contain ?? [],
      allergensVerified: i.allergens_verified === true,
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

const mapIngredientLot = (d: any): IngredientLotView => ({
  id: d.lot_id,
  productId: d.product_id,
  number: d.lot_number,
  recordedNumber: d.recorded_lot_number,
  supplierNames: d.supplier_names,
  expiryDate: d.expiry_date ?? null,
  noExpiry: d.no_expiry === true,
  expiredWhenUsed: d.expired_when_used === true,
  loadVoided: d.load_voided === true,
  addedByName: d.added_by_name ?? null,
  addedAt: d.added_at,
});

const mapRemovedLot = (d: any): RemovedLotView => ({
  id: d.lot_id,
  productId: d.product_id,
  number: d.lot_number,
  recordedNumber: d.recorded_lot_number,
  removedByName: d.removed_by_name ?? null,
  removedAt: d.removed_at,
});

export function mapPreparation(d: any): PreparationView {
  const label: RecipePreparation = {
    ...d.label,
    producedAt: toLocalDisplayDate(d.label.producedAt),
    expiresAt: toLocalDisplayDate(d.label.expiresAt),
  };
  return {
    id: d.id,
    recipeId: d.recipe_id,
    lotCode: d.lot_code,
    voidedAt: d.voided_at ?? null,
    voidedByName: d.voided_by_name ?? null,
    voidReason: d.void_reason ?? null,
    ingredientLots: d.ingredient_lots?.map(mapIngredientLot) ?? null,
    removedLots: d.removed_lots?.map(mapRemovedLot) ?? [],
    lotsEditable: d.lots_editable === true,
    imported: d.imported === true,
    label,
  };
}

/** Ricette attive (tutte le pagine), con `includeArchived` anche quelle archiviate. */
export async function listRecipesBackend(includeArchived = false): Promise<RecipeSummary[]> {
  const params: Record<string, string> = includeArchived ? { include_archived: 'true' } : {};
  return (await fetchAllPages<any>('/recipes', params)).map(mapSummary);
}

export async function getRecipeBackend(id: number): Promise<RecipeDetailView> {
  return mapDetail((await apiClient.get(`/recipes/${id}`)).data);
}

const recipeBody = (input: NewRecipeInput) => ({
  name: input.name,
  description: input.description || null,
  expected_yield: input.expectedYield,
  yield_unit: input.yieldUnit,
  ingredients: input.ingredients.map((i) => ({ product_id: i.productId, quantity: i.quantity, unit: i.unit })),
});

export async function createRecipeBackend(input: NewRecipeInput): Promise<RecipeDetailView> {
  return mapDetail((await apiClient.post('/recipes', recipeBody(input))).data);
}

/**
 * Sostituisce campi e righe della ricetta (canEdit). Con `expectedUpdatedAt` il server risponde 409
 * `recipe_changed`, senza salvare, se qualcuno l'ha modificata dopo quella lettura (D53).
 */
export async function updateRecipeBackend(id: number, input: NewRecipeInput, expectedUpdatedAt?: string): Promise<RecipeDetailView> {
  const response = await apiClient.put(`/recipes/${id}`, { ...recipeBody(input), expected_updated_at: expectedUpdatedAt });
  return mapDetail(response.data);
}

/** Modifica rifiutata perché nel frattempo la ricetta è cambiata o è stata archiviata: va riletta. */
export function isRecipeChanged(err: any): boolean {
  return ['recipe_changed', 'recipe_archived'].includes(err?.response?.data?.detail?.code);
}

/** Archivia o ripristina una ricetta (canDelete). Le preparazioni e le loro etichette non cambiano. */
export async function setRecipeArchivedBackend(id: number, archived: boolean): Promise<RecipeDetailView> {
  return mapDetail((await apiClient.post(`/recipes/${id}/${archived ? 'archive' : 'restore'}`)).data);
}

/** Lotti raggruppati per ingrediente, come li vuole il server; un ingrediente senza lotti non c'è. */
export function ingredientLotsBody(lots: UsedLot[]) {
  return [...new Set(lots.map((l) => l.productId))].map((productId) => ({
    product_id: productId,
    lot_ids: lots.filter((l) => l.productId === productId).map((l) => l.id),
  }));
}

/** Preparazione: scadenza, codice lotto, operatore, stabilimento e snapshot li calcola il server. */
export async function createPreparationBackend(recipeId: number, input: NewPreparationInput): Promise<PreparationView> {
  const response = await apiClient.post(`/recipes/${recipeId}/preparations`, {
    produced_quantity: input.producedQuantity,
    produced_unit: input.producedUnit,
    shelf_life_preset: input.shelfLifePreset,
    date_type: input.dateType,
    storage_condition: input.storageCondition,
    produced_at: input.producedAt,
    ingredient_lots: input.ingredientLots && ingredientLotsBody(input.ingredientLots),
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

/** Annulla una preparazione (canDelete): resta in archivio con autore, data e motivo. */
export async function voidPreparationBackend(id: number, reason: string): Promise<PreparationView> {
  return mapPreparation((await apiClient.post(`/preparations/${id}/void`, { reason })).data);
}

export async function getProductLabelBackend(productId: number): Promise<ProductLabelData> {
  return mapProductLabel((await apiClient.get(`/products/${productId}`)).data);
}

/**
 * Nome in etichetta e allergeni del prodotto (canEdit). Stringa vuota = nessun nome in etichetta.
 * Si passano solo i campi cambiati: quelli assenti restano come sono sul server. Con gli elenchi
 * vanno anche quelli visti all'apertura (`seen…`): 409 `allergens_changed`, senza salvare nulla, se
 * nel frattempo un altro dispositivo li ha cambiati (D58).
 */
export async function updateProductLabelBackend(
  productId: number,
  data: {
    labelName?: string;
    allergens?: AllergenTag[];
    mayContain?: AllergenTag[];
    seenAllergens?: AllergenTag[];
    seenMayContain?: AllergenTag[];
  },
): Promise<ProductLabelData> {
  // I campi undefined non finiscono nel JSON.
  const response = await apiClient.patch(`/products/${productId}`, {
    label_name: data.labelName === undefined ? undefined : data.labelName.trim() || null,
    allergens: data.allergens,
    may_contain: data.mayContain,
    seen_allergens: data.seenAllergens,
    seen_may_contain: data.seenMayContain,
  });
  return mapProductLabel(response.data);
}

/**
 * Conferma l'elenco visto a schermo (canEdit, D49). 409 `allergens_changed` se sul server è cambiato;
 * senza allergeni serve `noAllergens`, la scelta esplicita.
 */
export async function confirmProductAllergensBackend(
  productId: number,
  data: { allergens: AllergenTag[]; mayContain: AllergenTag[]; noAllergens: boolean },
): Promise<ProductLabelData> {
  const response = await apiClient.post(`/products/${productId}/allergens/confirm`, {
    allergens: data.allergens,
    may_contain: data.mayContain,
    no_allergens: data.noAllergens,
  });
  return mapProductLabel(response.data);
}

/** Salvataggio o conferma rifiutati: un altro dispositivo ha cambiato gli allergeni (409 `allergens_changed`). */
export function isAllergensChanged(err: any): boolean {
  return err?.response?.data?.detail?.code === 'allergens_changed';
}

/** Prodotti da verificare indicati dal rifiuto di una preparazione (409 `allergens_unverified`), altrimenti null. */
export function unverifiedProductsOf(err: any): { id: number; name: string }[] | null {
  const detail = err?.response?.data?.detail;
  return detail?.code === 'allergens_unverified' && Array.isArray(detail.products) ? detail.products : null;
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
  if (status === 429) return serverMessage ?? TOO_MANY_REQUESTS_MESSAGE;
  if (status !== undefined && status >= 500) return `${fallback} (errore del server ${status}).`;
  if (!err?.response) return `${fallback}: backend non raggiungibile.`;
  return serverMessage ?? fallback;
}
