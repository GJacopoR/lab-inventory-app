// PR-12b: chiamate alle API di ricette, preparazioni ed etichette e messaggi d'errore.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

import apiClient from '../api/client';
import backendPreparation from '../test/fixtures/backendPreparation.json';
import {
  createPreparationBackend,
  createRecipeBackend,
  describeApiError,
  getPreparationBackend,
  getProductLabelBackend,
  getRecipeBackend,
  listPreparationsBackend,
  listRecipesBackend,
  toLocalDisplayDate,
  updateProductLabelBackend,
  confirmProductAllergensBackend,
  unverifiedProductsOf,
  voidPreparationBackend,
} from './recipeBackendRepository';

const get = vi.mocked(apiClient.get);
const post = vi.mocked(apiClient.post);
const patch = vi.mocked(apiClient.patch);

const recipeDetail = {
  id: 7, name: 'Pane al latte', description: null, expected_yield: 5, yield_unit: 'kg', ingredient_count: 1,
  archived_at: null, created_at: 'x', updated_at: 'x', preparation_count: 2,
  ingredients: [{ id: 1, product_id: 11, product_name: 'Farina 00', quantity: 3, unit: 'kg', position: 0,
    available_quantity: 7, product_unit: 'kg' }],
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe('ricette', () => {
  it('lista: tutte le pagine di /recipes, campi mappati', async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({ ...recipeDetail, id: i + 1 }));
    get.mockResolvedValueOnce({ data: page } as never).mockResolvedValueOnce({ data: [recipeDetail] } as never);
    const list = await listRecipesBackend();
    expect(list).toHaveLength(101);
    expect(list[100]).toEqual({ id: 7, name: 'Pane al latte', description: undefined, expectedYield: 5, yieldUnit: 'kg', ingredientCount: 1 });
    expect(get).toHaveBeenNthCalledWith(2, '/recipes', { params: { skip: 100, limit: 100 } });
  });

  it('dettaglio: righe con prodotto e giacenza', async () => {
    get.mockResolvedValue({ data: recipeDetail } as never);
    const detail = await getRecipeBackend(7);
    expect(get).toHaveBeenCalledWith('/recipes/7');
    expect(detail.preparationCount).toBe(2);
    expect(detail.ingredients[0]).toEqual({ id: 1, productId: 11, productName: 'Farina 00', quantity: 3, unit: 'kg',
      availableQuantity: 7, productUnit: 'kg',
      // Campo assente nella risposta = da verificare, mai "verificato" per errore (D49).
      allergens: [], mayContain: [], allergensVerified: false });
  });

  it('creazione: corpo nel formato del backend, ingredienti come prodotti', async () => {
    post.mockResolvedValue({ data: recipeDetail } as never);
    await createRecipeBackend({ name: 'Pane al latte', expectedYield: 5, yieldUnit: 'kg',
      ingredients: [{ productId: 11, quantity: 3, unit: 'kg' }] });
    expect(post).toHaveBeenCalledWith('/recipes', {
      name: 'Pane al latte', description: null, expected_yield: 5, yield_unit: 'kg',
      ingredients: [{ product_id: 11, quantity: 3, unit: 'kg' }],
    });
  });
});

describe('preparazioni', () => {
  it('creazione: nessun campo calcolato dal server nel corpo; etichetta pronta per il modale', async () => {
    post.mockResolvedValue({ data: backendPreparation } as never);
    const prep = await createPreparationBackend(7, {
      producedQuantity: 5, producedUnit: 'kg', shelfLifePreset: '3_days', dateType: 'use_by', storageCondition: 'refrigerated',
      producedAt: '2026-03-10',
    });
    expect(post).toHaveBeenCalledWith('/recipes/7/preparations', {
      produced_quantity: 5, produced_unit: 'kg', shelf_life_preset: '3_days', date_type: 'use_by', storage_condition: 'refrigerated',
      produced_at: '2026-03-10',
    });
    expect(prep.id).toBe(42);
    expect(prep.label.lotCode).toBe('L20260310-01');
    expect(prep.label.expiresAt).toBe('2026-03-13T12:00:00');
    expect(prep.label.operatorName).toBe('operatore@example.it');
  });

  it('annullamento: motivo inviato, autore e motivo mappati (D67)', async () => {
    post.mockResolvedValue({
      data: { ...backendPreparation, voided_at: '2026-03-11T08:00:00Z', voided_by_name: 'anna', void_reason: 'etichetta errata' },
    } as never);
    expect(await voidPreparationBackend(42, 'etichetta errata')).toMatchObject({
      id: 42, voidedAt: '2026-03-11T08:00:00Z', voidedByName: 'anna', voidReason: 'etichetta errata',
    });
    expect(post).toHaveBeenCalledWith('/preparations/42/void', { reason: 'etichetta errata' });
  });

  it('lista per ricetta e dettaglio', async () => {
    get.mockResolvedValueOnce({ data: [backendPreparation] } as never);
    const list = await listPreparationsBackend(7);
    expect(get).toHaveBeenCalledWith('/preparations', { params: { recipe_id: 7, skip: 0, limit: 100 } });
    expect(list[0].voidedAt).toBeNull();
    get.mockResolvedValueOnce({ data: { ...backendPreparation, voided_at: '2026-03-11T08:00:00Z' } } as never);
    expect((await getPreparationBackend(42)).voidedAt).toBe('2026-03-11T08:00:00Z');
    expect(get).toHaveBeenLastCalledWith('/preparations/42');
  });

  it('date senza ora → mezzogiorno locale (giorno giusto in ogni fuso); le altre restano', () => {
    expect(toLocalDisplayDate('2026-03-13')).toBe('2026-03-13T12:00:00');
    expect(new Date(toLocalDisplayDate('2026-03-13')).getDate()).toBe(13);
    expect(toLocalDisplayDate('2026-03-13T09:00:00.000Z')).toBe('2026-03-13T09:00:00.000Z');
  });
});

describe('etichetta del prodotto', () => {
  it('lettura e salvataggio di nome in etichetta e allergeni', async () => {
    const product = { id: 11, name: 'Farina 00', label_name: null, allergens: ['cereals_containing_gluten'], may_contain: [] };
    get.mockResolvedValue({ data: product } as never);
    expect(await getProductLabelBackend(11)).toEqual({ id: 11, name: 'Farina 00', labelName: '',
      allergens: ['cereals_containing_gluten'], mayContain: [], verifiedAt: null, verifiedByName: null });
    patch.mockResolvedValue({ data: { ...product, label_name: 'farina 00', allergens: ['eggs'] } } as never);
    const saved = await updateProductLabelBackend(11, { labelName: '  ', allergens: ['eggs'], mayContain: ['nuts'] });
    expect(patch).toHaveBeenCalledWith('/products/11', { label_name: null, allergens: ['eggs'], may_contain: ['nuts'] });
    expect(saved.labelName).toBe('farina 00');
  });

  it('D58: si inviano solo i campi cambiati; con gli elenchi anche quelli visti', async () => {
    patch.mockResolvedValue({ data: { id: 11, name: 'Farina 00' } } as never);
    const sent = () => JSON.parse(JSON.stringify(patch.mock.calls.at(-1)![1]));
    await updateProductLabelBackend(11, { labelName: ' farina ' });
    expect(sent()).toEqual({ label_name: 'farina' });
    await updateProductLabelBackend(11, { allergens: ['eggs'], mayContain: [], seenAllergens: [], seenMayContain: ['nuts'] });
    expect(sent()).toEqual({ allergens: ['eggs'], may_contain: [], seen_allergens: [], seen_may_contain: ['nuts'] });
  });

  it('conferma: invia l\'elenco visto e la scelta esplicita; legge chi e quando', async () => {
    post.mockResolvedValue({ data: { id: 11, name: 'Sale', allergens: [], may_contain: ['nuts'],
      allergens_verified_at: '2026-12-27T10:00:00Z', allergens_verified_by: 3, allergens_verified_by_name: 'anna' } } as never);
    const saved = await confirmProductAllergensBackend(11, { allergens: [], mayContain: ['nuts'], noAllergens: true });
    expect(post).toHaveBeenCalledWith('/products/11/allergens/confirm', { allergens: [], may_contain: ['nuts'], no_allergens: true });
    expect([saved.verifiedAt, saved.verifiedByName]).toEqual(['2026-12-27T10:00:00Z', 'anna']);
  });

  it('prodotti da verificare: solo dal rifiuto allergens_unverified', () => {
    const products = [{ id: 11, name: 'Farina 00' }];
    expect(unverifiedProductsOf({ response: { status: 409, data: { detail: { code: 'allergens_unverified', products } } } })).toEqual(products);
    expect(unverifiedProductsOf({ response: { status: 409, data: { detail: { code: 'recipe_archived' } } } })).toBeNull();
    expect(unverifiedProductsOf(new Error('Network Error'))).toBeNull();
  });
});

describe('describeApiError', () => {
  const err = (status: number, detail?: unknown) => ({ response: { status, data: { detail } } });

  it('401, 403 e 404', () => {
    expect(describeApiError(err(401, 'Token mancante'), 'x')).toBe('Sessione scaduta: accedi di nuovo.');
    expect(describeApiError(err(403, 'Permesso richiesto: canCreate'), 'x')).toBe('Non hai i permessi per questa operazione.');
    expect(describeApiError(err(404, 'Ricetta non trovata'), 'x')).toBe('Ricetta non trovata');
  });

  it('409 con il messaggio del server (dettaglio strutturato)', () => {
    expect(describeApiError(err(409, { code: 'recipe_name_exists', message: 'Esiste già una ricetta attiva chiamata "Pane".' }), 'x'))
      .toBe('Esiste già una ricetta attiva chiamata "Pane".');
    expect(describeApiError(err(409), 'x')).toBe('Operazione in conflitto con i dati esistenti.');
  });

  it('422: errori di validazione di FastAPI e dettaglio strutturato', () => {
    expect(describeApiError(err(422, [{ msg: 'Value error, Lo stesso prodotto compare più volte tra gli ingredienti' }]), 'x'))
      .toBe('Dati non validi: Lo stesso prodotto compare più volte tra gli ingredienti');
    expect(describeApiError(err(422, { code: 'product_not_found', message: 'Prodotti inesistenti negli ingredienti' }), 'x'))
      .toBe('Dati non validi: Prodotti inesistenti negli ingredienti');
  });

  it('429: messaggio del server, oppure "troppe richieste" se risponde nginx (D57)', () => {
    expect(describeApiError(err(429), 'x')).toBe('Troppe richieste in poco tempo: attendi qualche secondo e riprova.');
    expect(describeApiError(err(429, 'Riprova tra 11 minuti'), 'x')).toBe('Riprova tra 11 minuti');
  });

  it('500 e backend irraggiungibile', () => {
    expect(describeApiError(err(500), 'Impossibile caricare le ricette')).toBe('Impossibile caricare le ricette (errore del server 500).');
    expect(describeApiError(new Error('Network Error'), 'Impossibile caricare le ricette'))
      .toBe('Impossibile caricare le ricette: backend non raggiungibile.');
  });
});
