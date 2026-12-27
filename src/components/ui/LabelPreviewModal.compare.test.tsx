/**
 * PR-12b: a parità di dati, l'etichetta dai dati del backend è identica a quella del flusso
 * locale precedente (stesso LabelPreviewModal, invariante 2 di AGENTS.md).
 *
 * - Etichetta "prima": prodotta dalla funzione legacy reale `createRecipePreparation`
 *   (recipeRepository, Dexie simulato in memoria).
 * - Etichetta "dopo": risposta di POST /recipes/{id}/preparations generata dalla funzione reale
 *   del backend `build_label_snapshot` (fixture src/test/fixtures/backendPreparation.json),
 *   con gli stessi dati: ricetta, prodotti, allergeni, quantità, data, operatore e stabilimento.
 * Si confronta il markup completo: anteprima nel modale e blocco di stampa `.print-label`.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import React from 'react';
import backendResponse from '../../test/fixtures/backendPreparation.json';

// --- Dexie simulato per la funzione legacy --------------------------------------------------
const legacy = vi.hoisted(() => {
  const recipe = { id: 'r1', name: 'Pane al latte', expectedYield: 5, yieldUnit: 'kg', createdAt: '', updatedAt: '' };
  const ingredients = [
    { id: 'i1', recipeId: 'r1', inventoryItemId: 'it-sale', quantity: 0.05, unit: 'kg' },
    { id: 'i2', recipeId: 'r1', inventoryItemId: 'it-farina', quantity: 3, unit: 'kg' },
    { id: 'i3', recipeId: 'r1', inventoryItemId: 'it-latte', quantity: 1.5, unit: 'l' },
  ];
  const items = [
    { id: 'it-farina', name: 'Farina 00', defaultUnit: 'kg', createdAt: '', updatedAt: '',
      labelMetadata: { labelName: 'farina di grano tenero tipo 00', allergenTags: ['cereals_containing_gluten'] } },
    { id: 'it-latte', name: 'Latte intero', defaultUnit: 'l', createdAt: '', updatedAt: '',
      labelMetadata: { allergenTags: ['milk'], mayContain: ['nuts'] } },
    { id: 'it-sale', name: 'Sale fino', defaultUnit: 'kg', createdAt: '', updatedAt: '' },
  ];
  const table = (rows: any[]) => ({
    get: async (id: string) => rows.find((r) => r.id === id),
    add: async () => undefined,
    where: () => ({
      equals: () => ({ toArray: async () => rows }),
      anyOf: () => ({ toArray: async () => rows }),
      startsWith: () => ({ toArray: async () => [] }),
    }),
  });
  return {
    db: {
      recipes: table([recipe]),
      recipeIngredients: table(ingredients),
      inventoryItems: table(items),
      recipePreparations: table([]),
    },
  };
});
vi.mock('../../repositories/db', () => ({ db: legacy.db }));

import { createRecipePreparation } from '../../repositories/recipeRepository';
import { mapPreparation } from '../../repositories/recipeBackendRepository';
import { LabelPreviewModal } from './LabelPreviewModal';
import type { RecipePreparation } from '../../domain/recipeTypes';

function renderLabel(preparation: RecipePreparation): string {
  render(<LabelPreviewModal isOpen onClose={() => undefined} preparation={preparation} />);
  const html = document.body.innerHTML;
  cleanup();
  return html;
}

afterEach(() => cleanup());

describe('LabelPreviewModal: etichetta dal backend identica a quella del flusso locale', () => {
  it('stesso markup (anteprima e blocco di stampa) per gli stessi dati', async () => {
    const before = await createRecipePreparation({
      recipeId: 'r1',
      producedAt: '2026-03-10T09:00:00.000Z',
      producedQuantity: 5,
      producedUnit: 'kg',
      shelfLifePreset: '3_days',
      dateType: 'use_by',
      storageCondition: 'refrigerated',
      operatorName: 'operatore@example.it',
      plantCode: 'IT 1234 CE',
    });
    const after = mapPreparation(backendResponse).label;

    // Stessi dati di etichetta (gli id e le date tecniche non sono stampati).
    expect(after.lotCode).toBe(before.lotCode);
    expect(after.ingredientSnapshot.map((i) => [i.labelName, i.quantity, i.unit, i.allergenTags])).toEqual(
      before.ingredientSnapshot.map((i) => [i.labelName, i.quantity, i.unit, i.allergenTags]),
    );
    expect([...after.allergenSnapshot].sort()).toEqual([...before.allergenSnapshot].sort());

    // Il flusso locale non salvava le tracce né la verifica degli allergeni: si aggiungono per
    // confrontare lo stesso contenuto.
    const htmlBefore = renderLabel({
      ...before,
      mayContainSnapshot: after.mayContainSnapshot,
      ingredientSnapshot: before.ingredientSnapshot.map((i) => ({ ...i, allergensVerifiedAt: '2026-03-09T08:00:00Z' })),
    });
    const htmlAfter = renderLabel(after);
    expect(htmlAfter).toBe(htmlBefore);

    // Il markup contiene davvero i dati dell'etichetta (non un confronto tra due vuoti).
    for (const text of ['Pane al latte', 'L20260310-01', 'Da consumarsi entro il 13/03/2026', 'Quantità netta: 5 kg', 'farina di grano tenero tipo 00',
      'Cereali contenenti glutine', 'Latte', 'Può contenere:', 'Frutta a guscio', 'IT 1234 CE', 'Conservare refrigerato']) {
      expect(htmlAfter).toContain(text);
    }
    expect(htmlAfter).toContain('print-label');
  });
});
