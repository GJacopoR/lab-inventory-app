// PR-12c: sezione "Ricette ed etichette" della pagina Migrazione.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ capabilities: { canAccessSettings: true } }),
}));
vi.mock('../repositories/migrationRepository', () => ({
  runMigration: vi.fn(),
  getLastMigrationReport: vi.fn(() => null),
  clearMigrationReport: vi.fn(),
}));
vi.mock('../repositories/recipeImportRepository', () => ({ importLocalRecipes: vi.fn() }));

import { importLocalRecipes } from '../repositories/recipeImportRepository';
import MigrationPage from './MigrationPage';

const report = {
  localRecipes: 3, localPreparations: 4, recipesCreated: 2, recipesExisting: 1,
  recipesRenamed: [{ from: 'Pane', to: 'Pane (importata)' }],
  ingredientsUnmatched: [{ recipe: 'Pane', productName: 'Lievito', reason: 'nessun prodotto con questo nome' }],
  preparationsCreated: 3, preparationsExisting: 0, preparationsWithoutRecipe: ['p9'],
  lotCodesRenamed: [{ from: 'L20260310-01', to: 'L20260310-01-dev1' }], skipped: [],
  recipesWithoutIngredients: ['Ragù'],
};

beforeEach(() => {
  vi.mocked(importLocalRecipes).mockReset();
});
afterEach(() => cleanup());

describe('MigrationPage: import di ricette ed etichette', () => {
  it('esegue l\'import e mostra il rapporto con le righe da controllare', async () => {
    vi.mocked(importLocalRecipes).mockResolvedValue(report);
    render(<MigrationPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Importa ricette ed etichette' }));
    const box = await screen.findByTestId('recipe-import-report');
    expect(box).toHaveTextContent('Ricette importate');
    expect(box).toHaveTextContent('Pane: «Lievito» – nessun prodotto con questo nome');
    expect(box).toHaveTextContent('«Pane» → «Pane (importata)»');
    expect(box).toHaveTextContent('L20260310-01 → L20260310-01-dev1');
    expect(box).toHaveTextContent('p9');
    // D60: importata ma non pronta, il rapporto lo dice.
    expect(box).toHaveTextContent(/Ricette importate senza ingredienti: non si possono preparare.*Ragù/);
  });

  it('errore 403: messaggio comprensibile', async () => {
    vi.mocked(importLocalRecipes).mockImplementation(async () => {
      throw Object.assign(new Error('HTTP 403'), { response: { status: 403, data: {} } });
    });
    render(<MigrationPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Importa ricette ed etichette' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Non hai i permessi per questa operazione.');
  });
});
