// PR-12c: import una tantum di ricette e preparazioni locali nel backend.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const local = vi.hoisted(() => {
  const rows: Record<string, any[]> = { recipes: [], recipeIngredients: [], inventoryItems: [], recipePreparations: [] };
  const writes = vi.fn();
  // Tabelle in sola lettura: ogni metodo di scrittura registra la chiamata (non deve accadere).
  const table = (name: string) => ({
    toArray: async () => rows[name],
    add: writes, put: writes, bulkAdd: writes, bulkPut: writes, delete: writes, clear: writes, update: writes,
  });
  return {
    rows, writes,
    db: {
      recipes: table('recipes'), recipeIngredients: table('recipeIngredients'),
      inventoryItems: table('inventoryItems'), recipePreparations: table('recipePreparations'),
    },
  };
});
vi.mock('./db', () => ({ db: local.db }));
vi.mock('../api/client', () => ({ default: { post: vi.fn() } }));

import apiClient from '../api/client';
import { IMPORT_CHUNK, buildImportPayload, importLocalRecipes, localDay } from './recipeImportRepository';

const post = vi.mocked(apiClient.post);
const emptyResponse = {
  recipes_created: 0, recipes_existing: 0, recipes_renamed: [], ingredients_unmatched: [],
  preparations_created: 0, preparations_existing: 0, preparations_without_recipe: [], lot_codes_renamed: [],
};

const recipe = (id: string, name = `Ricetta ${id}`) => ({ id, name, expectedYield: 5, yieldUnit: 'kg', createdAt: '', updatedAt: '' });
const prep = (id: string, recipeId: string, extra: Record<string, unknown> = {}) => ({
  id, recipeId, recipeNameSnapshot: 'R', foodNameSnapshot: 'R', producedAt: '2026-03-10T09:00:00.000Z',
  producedQuantity: 5, producedUnit: 'kg', lotCode: `L20260310-${id}`, shelfLifePreset: '3_days', dateType: 'use_by',
  expiresAt: '2026-03-13T09:00:00.000Z', storageCondition: 'refrigerated', operatorName: 'Produttore', plantCode: 'IT 0000',
  ingredientSnapshot: [], allergenSnapshot: [], createdAt: '2026-03-10T09:00:00.000Z', updatedAt: '', ...extra,
});

beforeEach(() => {
  post.mockReset();
  local.writes.mockReset();
  local.rows.recipes = [];
  local.rows.recipeIngredients = [];
  local.rows.inventoryItems = [];
  local.rows.recipePreparations = [];
});

describe('buildImportPayload', () => {
  it('ingredienti con il nome dell\'articolo locale; scarti e righe non abbinabili nel rapporto', () => {
    const payload = buildImportPayload({
      recipes: [recipe('r1', ' Pane '), { ...recipe('r2'), expectedYield: 0 }] as any,
      ingredients: [
        { id: 'i1', recipeId: 'r1', inventoryItemId: 'it-1', quantity: 3, unit: 'kg' },
        { id: 'i2', recipeId: 'r1', inventoryItemId: 'it-sparito', quantity: 1, unit: 'kg' },
      ],
      items: [{ id: 'it-1', name: 'Farina 00', defaultUnit: 'kg', createdAt: '', updatedAt: '' }],
      preparations: [prep('01', 'r1'), prep('02', 'r1', { producedAt: 'non una data' }), prep('03', 'r1', { lotCode: 'X'.repeat(31) })] as any,
    });
    expect(payload.recipes).toEqual([{ legacy_id: 'r1', name: 'Pane', description: null, expected_yield: 5, yield_unit: 'kg',
      ingredients: [{ product_name: 'Farina 00', quantity: 3, unit: 'kg' }] }]);
    expect(payload.unmatchedLocal).toEqual([{ recipe: ' Pane ', productName: 'it-sparito', reason: 'articolo locale mancante' }]);
    expect(payload.skipped.map((s) => s.kind)).toEqual(['ricetta', 'preparazione', 'preparazione']);
    expect(payload.preparations).toHaveLength(1);
    const p = payload.preparations[0];
    expect(p.legacy_id).toBe('01');
    expect(p.recipe_legacy_id).toBe('r1');
    expect(p.produced_at).toBe(localDay('2026-03-10T09:00:00.000Z'));
    expect(p.expires_at).toBe(localDay('2026-03-13T09:00:00.000Z'));
    expect(p.snapshot.lotCode).toBe('L20260310-01');
  });

  it('localDay: giorno locale o null', () => {
    const d = new Date(2026, 2, 13, 23, 30);
    expect(localDay(d.toISOString())).toBe('2026-03-13');
    expect(localDay('boh')).toBeNull();
  });
});

describe('importLocalRecipes', () => {
  it('ricette prima delle preparazioni, a blocchi, rapporto unito, nessuna scrittura in Dexie', async () => {
    local.rows.recipes = Array.from({ length: IMPORT_CHUNK + 50 }, (_, i) => recipe(`r${i}`));
    local.rows.recipePreparations = [prep('01', 'r0'), prep('02', 'r-cancellata')];
    post
      .mockResolvedValueOnce({ data: { ...emptyResponse, recipes_created: IMPORT_CHUNK, recipes_without_ingredients: ['Ricetta r1'] } } as never)
      .mockResolvedValueOnce({ data: { ...emptyResponse, recipes_created: 49, recipes_existing: 1,
        recipes_renamed: [{ legacy_id: 'r3', from: 'Ricetta r3', to: 'Ricetta r3 (importata)' }] } } as never)
      .mockResolvedValueOnce({ data: { ...emptyResponse, preparations_created: 1, preparations_without_recipe: ['02'],
        lot_codes_renamed: [{ from: 'L20260310-01', to: 'L20260310-01-dev1' }] } } as never);

    const report = await importLocalRecipes();

    expect(post).toHaveBeenCalledTimes(3);
    expect(post.mock.calls.map((c) => Object.keys(c[1] as object)[0])).toEqual(['recipes', 'recipes', 'preparations']);
    expect((post.mock.calls[0][1] as any).recipes).toHaveLength(IMPORT_CHUNK);
    expect(post.mock.calls.every((c) => c[0] === '/recipes/import')).toBe(true);
    expect(report).toMatchObject({
      localRecipes: IMPORT_CHUNK + 50, localPreparations: 2, recipesCreated: IMPORT_CHUNK + 49, recipesExisting: 1,
      preparationsCreated: 1, preparationsWithoutRecipe: ['02'],
      recipesRenamed: [{ from: 'Ricetta r3', to: 'Ricetta r3 (importata)' }],
      lotCodesRenamed: [{ from: 'L20260310-01', to: 'L20260310-01-dev1' }],
      // Assente nelle altre risposte (server di una versione precedente): nessun errore.
      recipesWithoutIngredients: ['Ricetta r1'],
    });
    expect(local.writes).not.toHaveBeenCalled();
  });

  it('senza dati locali non chiama il backend', async () => {
    const report = await importLocalRecipes();
    expect(post).not.toHaveBeenCalled();
    expect(report.recipesCreated).toBe(0);
  });

  it('un errore del backend arriva al chiamante', async () => {
    local.rows.recipes = [recipe('r1')];
    post.mockRejectedValue(Object.assign(new Error('HTTP 403'), { response: { status: 403, data: {} } }));
    await expect(importLocalRecipes()).rejects.toThrow('HTTP 403');
  });
});
