// PR-12b: stati di errore e di caricamento di Ricette, dettaglio ed Etichette (nessuna schermata bianca).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../auth/AuthContext', () => ({
  useCapabilities: vi.fn(() => ({
    canRead: true, canCreate: true, canEdit: true, canDelete: false, canAccessSettings: false, canPrintLabels: true,
  })),
}));

vi.mock('../repositories/recipeBackendRepository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../repositories/recipeBackendRepository')>();
  return {
    ...actual,
    listRecipesBackend: vi.fn(),
    getRecipeBackend: vi.fn(),
    createRecipeBackend: vi.fn(),
    listPreparationsBackend: vi.fn(),
    getPreparationBackend: vi.fn(),
  };
});
vi.mock('../repositories/productRepository', () => ({
  listProductsFromBackend: vi.fn(async () => [{ id: 11, name: 'Farina 00', defaultUnit: 'kg' }]),
}));

import * as repo from '../repositories/recipeBackendRepository';
import Recipes from './Recipes';
import RecipeDetail from './RecipeDetail';
import Labels from './Labels';

const httpError = (status: number, detail?: unknown) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { detail } } });

beforeEach(() => {
  vi.mocked(repo.listRecipesBackend).mockReset();
  vi.mocked(repo.getRecipeBackend).mockReset();
  vi.mocked(repo.createRecipeBackend).mockReset();
  vi.mocked(repo.listPreparationsBackend).mockReset().mockResolvedValue([]);
});

describe('Ricette', () => {
  it('401 dal backend: messaggio comprensibile e pulsante Riprova, non una pagina vuota', async () => {
    vi.mocked(repo.listRecipesBackend).mockRejectedValueOnce(httpError(401)).mockResolvedValueOnce([
      { id: 7, name: 'Pane al latte', expectedYield: 5, yieldUnit: 'kg', ingredientCount: 1 },
    ]);
    render(<MemoryRouter><Recipes /></MemoryRouter>);
    expect(await screen.findByTestId('recipes-error')).toHaveTextContent('Sessione scaduta: accedi di nuovo.');
    fireEvent.click(screen.getByRole('button', { name: 'Riprova' }));
    expect(await screen.findByText('Pane al latte')).toBeInTheDocument();
  });

  it('409 alla creazione: errore nella modale, che resta aperta', async () => {
    vi.mocked(repo.listRecipesBackend).mockResolvedValue([]);
    vi.mocked(repo.createRecipeBackend).mockRejectedValue(
      httpError(409, { code: 'recipe_name_exists', message: 'Esiste già una ricetta attiva chiamata "Pane".' }),
    );
    render(<MemoryRouter><Recipes /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Nuova ricetta' }));
    const dialog = await screen.findByText('Nome');
    fireEvent.change(dialog.parentElement!.querySelector('input')!, { target: { value: 'Pane' } });
    fireEvent.change(screen.getByDisplayValue('Unità'), { target: { value: 'kg' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Crea' }).closest('form')!);
    expect(await screen.findByTestId('recipe-save-error')).toHaveTextContent('Esiste già una ricetta attiva chiamata "Pane".');
    expect(screen.getByRole('button', { name: 'Crea' })).toBeInTheDocument();
  });
});

describe('Dettaglio ricetta', () => {
  const renderDetail = () =>
    render(
      <MemoryRouter initialEntries={['/recipes/7']}>
        <Routes><Route path="/recipes/:id" element={<RecipeDetail />} /></Routes>
      </MemoryRouter>,
    );

  it('404: messaggio e ritorno alla lista invece di "Caricamento…" infinito', async () => {
    vi.mocked(repo.getRecipeBackend).mockRejectedValue(httpError(404, 'Ricetta non trovata'));
    renderDetail();
    expect(await screen.findByTestId('recipe-error')).toHaveTextContent('Ricetta non trovata');
    expect(screen.getByRole('button', { name: 'Torna alle ricette' })).toBeInTheDocument();
  });

  it('giacenza nell\'unità del prodotto; unità diversa senza confronto; pulsante Allergeni con canEdit', async () => {
    vi.mocked(repo.getRecipeBackend).mockResolvedValue({
      id: 7, name: 'Pane al latte', expectedYield: 5, yieldUnit: 'kg', ingredientCount: 2, preparationCount: 0,
      ingredients: [
        { id: 1, productId: 11, productName: 'Farina 00', quantity: 3, unit: 'kg', availableQuantity: 7, productUnit: 'kg' },
        { id: 2, productId: 12, productName: 'Latte intero', quantity: 500, unit: 'ml', availableQuantity: 2, productUnit: 'l' },
      ],
    });
    renderDetail();
    expect((await screen.findAllByText('Farina 00')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('7 kg').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Unità diversa: confronto non disponibile').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Allergeni' }).length).toBeGreaterThan(0);
  });
});

describe('Etichette', () => {
  it('errore del backend: messaggio visibile con Riprova', async () => {
    vi.mocked(repo.listPreparationsBackend).mockRejectedValue(new Error('Network Error'));
    render(<MemoryRouter initialEntries={['/labels']}><Labels /></MemoryRouter>);
    expect(await screen.findByTestId('labels-error')).toHaveTextContent('Impossibile caricare le etichette: backend non raggiungibile.');
  });

  it('archivio dal backend con la preparazione annullata segnalata', async () => {
    const fixture = (await import('../test/fixtures/backendPreparation.json')).default;
    vi.mocked(repo.listPreparationsBackend).mockResolvedValue([
      { ...repo.mapPreparation(fixture), voidedAt: '2026-03-11T08:00:00Z' },
    ]);
    render(<MemoryRouter initialEntries={['/labels']}><Labels /></MemoryRouter>);
    expect(await screen.findByText('Lotto L20260310-01')).toBeInTheDocument();
    expect(screen.getByText('Annullata')).toBeInTheDocument();
    await waitFor(() => expect(repo.listPreparationsBackend).toHaveBeenCalledTimes(1));
  });
});
