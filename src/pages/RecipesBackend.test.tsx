// PR-12b: stati di errore e di caricamento di Ricette, dettaglio ed Etichette (nessuna schermata bianca).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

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
import Recipes, { validateRecipeForm } from './Recipes';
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
    await openCreateModal('Pane');
    await addPickedIngredient(1, '2');
    fireEvent.submit(screen.getByRole('button', { name: 'Crea' }).closest('form')!);
    expect(await screen.findByTestId('recipe-save-error')).toHaveTextContent('Esiste già una ricetta attiva chiamata "Pane".');
    expect(screen.getByRole('button', { name: 'Crea' })).toBeInTheDocument();
  });

  it('ingrediente digitato e non scelto: errore con riga e testo, nessun salvataggio, modale aperta', async () => {
    vi.mocked(repo.listRecipesBackend).mockResolvedValue([]);
    await openCreateModal('Pasta alle cozze');
    await addPickedIngredient(1, '3');
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi' }));
    fireEvent.change(screen.getByLabelText('Prodotto ingrediente 2'), { target: { value: 'Cozze' } });
    fireEvent.change(screen.getAllByLabelText('Value')[2], { target: { value: '2' } });
    fireEvent.change(screen.getAllByDisplayValue('Unità').at(-1)!, { target: { value: 'kg' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Crea' }).closest('form')!);
    const errors = await screen.findByTestId('recipe-form-errors');
    expect(errors).toHaveTextContent('Riga 2: «Cozze» non è un prodotto dell\'elenco');
    expect(screen.getByLabelText('Prodotto ingrediente 2')).toHaveAttribute('aria-invalid', 'true');
    expect(repo.createRecipeBackend).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Crea' })).toBeInTheDocument();
  });

  it('quantità 0 e nessun ingrediente bloccano il salvataggio con un messaggio', async () => {
    vi.mocked(repo.listRecipesBackend).mockResolvedValue([]);
    await openCreateModal('Pane');
    fireEvent.submit(screen.getByRole('button', { name: 'Crea' }).closest('form')!);
    expect(await screen.findByTestId('recipe-form-errors')).toHaveTextContent('Aggiungi almeno un ingrediente.');
    await addPickedIngredient(1, '0');
    fireEvent.submit(screen.getByRole('button', { name: 'Crea' }).closest('form')!);
    await waitFor(() => expect(screen.getByTestId('recipe-form-errors')).toHaveTextContent('Riga 1: la quantità deve essere maggiore di 0.'));
    expect(repo.createRecipeBackend).not.toHaveBeenCalled();
  });

  it('righe complete: tutte inviate al backend, nessuna scartata', async () => {
    vi.mocked(repo.listRecipesBackend).mockResolvedValue([]);
    vi.mocked(repo.createRecipeBackend).mockResolvedValue({} as any);
    await openCreateModal('Pane');
    await addPickedIngredient(1, '3');
    fireEvent.submit(screen.getByRole('button', { name: 'Crea' }).closest('form')!);
    await waitFor(() => expect(repo.createRecipeBackend).toHaveBeenCalledTimes(1));
    expect(vi.mocked(repo.createRecipeBackend).mock.calls[0][0].ingredients).toEqual([{ productId: 11, quantity: 3, unit: 'kg' }]);
  });
});

describe('validateRecipeForm', () => {
  const ok = { productId: '11', query: '', quantity: 1, unit: 'kg' };
  it('nessun errore per righe complete e resa > 0', () => {
    expect(validateRecipeForm(5, [ok, { ...ok, productId: '12' }])).toEqual([]);
  });
  it('indica riga e campo, senza scartare righe', () => {
    const errors = validateRecipeForm(0, [ok, { productId: '', query: '  Cozze ', quantity: 0, unit: '' }]);
    expect(errors.map((e) => [e.row, e.field])).toEqual([
      [undefined, 'yield'], [2, 'product'], [2, 'quantity'], [2, 'unit'],
    ]);
    expect(errors[1].message).toContain('«Cozze»');
    expect(validateRecipeForm(1, [{ ...ok, productId: '', query: '' }])[0].message).toBe(
      'Riga 1: scegli un prodotto dall\'elenco o rimuovi la riga.',
    );
    expect(validateRecipeForm(1, [])).toEqual([{ field: 'ingredients', message: 'Aggiungi almeno un ingrediente.' }]);
  });
});

/** Apre "Nuova ricetta" con nome, resa 5 e unità di resa kg. */
async function openCreateModal(name: string) {
  render(<MemoryRouter><Recipes /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Nuova ricetta' }));
  const dialog = await screen.findByText('Nome');
  fireEvent.change(dialog.parentElement!.querySelector('input')!, { target: { value: name } });
  fireEvent.change(screen.getAllByLabelText('Value')[0], { target: { value: '5' } });
  fireEvent.change(screen.getByDisplayValue('Unità'), { target: { value: 'kg' } });
}

/** Aggiunge la riga `row` scegliendo "Farina 00" dai risultati e imposta la quantità. */
async function addPickedIngredient(row: number, quantity: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi' }));
  fireEvent.change(screen.getByLabelText(`Prodotto ingrediente ${row}`), { target: { value: 'Far' } });
  fireEvent.click(await screen.findByRole('button', { name: /Farina 00/ }));
  await screen.findByTestId(`ingredient-product-${row}-selected`);
  fireEvent.change(screen.getAllByLabelText('Value')[row], { target: { value: quantity } });
}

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

  it('D39: da ?prep= la modale si apre e stampa una volta; Chiudi toglie ?prep= e non la riapre', async () => {
    const fixture = (await import('../test/fixtures/backendPreparation.json')).default;
    vi.mocked(repo.listPreparationsBackend).mockResolvedValue([repo.mapPreparation(fixture)]);
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    let search = '';
    const Spy = () => {
      search = useLocation().search;
      return null;
    };
    render(
      <MemoryRouter initialEntries={['/labels?prep=42']}>
        <Routes><Route path="/labels" element={<><Labels /><Spy /></>} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Anteprima etichetta' })).toBeInTheDocument();
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1), { timeout: 2000 });

    fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Anteprima etichetta' })).toBeNull());
    expect(search).toBe('');
    await new Promise((r) => setTimeout(r, 800));
    expect(screen.queryByRole('heading', { name: 'Anteprima etichetta' })).toBeNull();
    expect(print).toHaveBeenCalledTimes(1);

    // Riaperta dall'archivio: nessuna stampa automatica, e Chiudi funziona.
    fireEvent.click(screen.getByText('Lotto L20260310-01'));
    expect(await screen.findByRole('heading', { name: 'Anteprima etichetta' })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 800));
    expect(print).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Anteprima etichetta' })).toBeNull());
    print.mockRestore();
  });
});
