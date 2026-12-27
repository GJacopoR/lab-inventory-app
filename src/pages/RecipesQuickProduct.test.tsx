// D53: un ingrediente che non è in catalogo si crea dalla ricetta, senza perdere ciò che si è scritto.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../auth/AuthContext', () => ({ useCapabilities: vi.fn() }));
vi.mock('../repositories/recipeBackendRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../repositories/recipeBackendRepository')>()),
  listRecipesBackend: vi.fn(async () => []),
  createRecipeBackend: vi.fn(),
  getProductLabelBackend: vi.fn(),
  confirmProductAllergensBackend: vi.fn(),
}));
vi.mock('../repositories/productRepository', () => ({
  listProductsFromBackend: vi.fn(),
  createProductBackend: vi.fn(),
}));

import { useCapabilities } from '../auth/AuthContext';
import * as products from '../repositories/productRepository';
import * as repo from '../repositories/recipeBackendRepository';
import Recipes from './Recipes';

const caps = (over: Partial<ReturnType<typeof useCapabilities>> = {}) => ({
  canRead: true, canCreate: true, canEdit: true, canDelete: false, canAccessSettings: false, canPrintLabels: true, ...over,
});
const catalog = [
  { id: 11, name: 'Sale grosso', defaultUnit: 'kg' },
  { id: 12, name: 'Sale Rosa', defaultUnit: 'g' },
];
const salt = { id: 77, name: 'Sale fino', labelName: '', allergens: [], mayContain: [], verifiedAt: null, verifiedByName: null };

beforeEach(() => {
  vi.mocked(useCapabilities).mockReturnValue(caps());
  // Come il backend: contiene il testo, senza badare alle maiuscole.
  vi.mocked(products.listProductsFromBackend).mockReset().mockImplementation(async (f) =>
    catalog.filter((p) => p.name.toLowerCase().includes((f?.search ?? '').toLowerCase())));
  vi.mocked(products.createProductBackend).mockReset().mockImplementation(async (d) => ({ id: 77, ...d }) as any);
  vi.mocked(repo.createRecipeBackend).mockReset().mockResolvedValue({} as any);
  vi.mocked(repo.getProductLabelBackend).mockReset().mockResolvedValue(salt);
  vi.mocked(repo.confirmProductAllergensBackend).mockReset().mockResolvedValue({ ...salt, verifiedAt: '2026-12-27T10:00:00Z' });
});

const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
const recipeName = () => screen.getByText('Nome').parentElement!.querySelector('input')!;

/** Apre "Nuova ricetta" chiamata "Pane" e cerca `text` nella prima riga di ingredienti. */
async function searchIngredient(text: string) {
  render(<MemoryRouter><Recipes /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Nuova ricetta' }));
  fireEvent.change(recipeName(), { target: { value: 'Pane' } });
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi' }));
  const input = screen.getByLabelText('Prodotto ingrediente 1');
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  await waitFor(() => expect(screen.queryByText('Ricerca…')).toBeNull());
  return input;
}
const createEntry = () => screen.queryByTestId('ingredient-product-1-create');
/** Apre la finestra del prodotto nuovo dalla voce in fondo ai risultati. */
async function openDialog(text = 'Sale fino') {
  await searchIngredient(text);
  fireEvent.click(createEntry()!);
  return within(await screen.findByTestId('quick-product-form'));
}

describe('voce "Crea come nuovo prodotto"', () => {
  it('compare in fondo, anche senza risultati, con il testo digitato', async () => {
    await searchIngredient(' Sale f ');
    expect(screen.getByText('Nessun prodotto trovato.')).toBeInTheDocument();
    expect(createEntry()).toHaveTextContent('Crea «Sale f» come nuovo prodotto');
  });

  it('compare dopo i risultati simili', async () => {
    await searchIngredient('sale');
    const buttons = within(screen.getByTestId('ingredient-product-1')).getAllByRole('button').map((b) => b.textContent);
    expect(buttons).toEqual(['Sale grosso (kg)', 'Sale Rosa (g)', 'Crea «sale» come nuovo prodotto']);
  });

  it.each([
    ['un solo carattere', 's'],
    ['nome già tra i risultati, con altre maiuscole', ' sale ROSA '],
  ])('non compare: %s', async (_case, text) => {
    await searchIngredient(text);
    expect(createEntry()).toBeNull();
  });

  it('non compare senza canCreate', async () => {
    // Il pulsante "Nuova ricetta" chiede canCreate: lo si toglie a modulo aperto.
    const input = await searchIngredient('Sale fino');
    expect(createEntry()).not.toBeNull();
    vi.mocked(useCapabilities).mockReturnValue(caps({ canCreate: false }));
    fireEvent.change(input, { target: { value: 'Sale fine' } });
    await waitFor(() => expect(screen.queryByText('Ricerca…')).toBeNull());
    expect(createEntry()).toBeNull();
  });

  it('non compare se la ricerca non è riuscita', async () => {
    vi.mocked(products.listProductsFromBackend).mockRejectedValue(new Error('Network Error'));
    await searchIngredient('Sale fino');
    expect(screen.getByRole('alert')).toHaveTextContent('Ricerca non riuscita');
    expect(createEntry()).toBeNull();
  });
});

describe('creazione del prodotto', () => {
  it('nome già scritto, unità da scegliere; poi prodotto nella riga, allergeni da confermare e ricetta salvata', async () => {
    const dialog = await openDialog();
    expect(dialog.getByLabelText('Nome del prodotto')).toHaveValue('Sale fino');
    const unit = dialog.getByLabelText<HTMLSelectElement>('Unità di misura');
    expect(unit).toHaveValue('');
    expect(unit).toBeRequired();
    expect(unit).toHaveFocus();
    fireEvent.change(unit, { target: { value: 'g' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Crea prodotto' }));

    // Finestra degli allergeni sul prodotto nuovo, sopra il modulo della ricetta.
    expect(await screen.findByRole('heading', { name: 'Etichetta: Sale fino' })).toBeInTheDocument();
    expect(repo.getProductLabelBackend).toHaveBeenCalledWith(77);
    expect(products.createProductBackend).toHaveBeenCalledTimes(1);
    expect(products.createProductBackend).toHaveBeenCalledWith({ name: 'Sale fino', defaultUnit: 'g' });
    expect(products.listProductsFromBackend).toHaveBeenLastCalledWith({ search: 'Sale fino', fetchAll: true });
    expect(screen.getByTestId('ingredient-product-1-selected')).toHaveTextContent('Sale fino');
    fireEvent.click(screen.getByLabelText('Non contiene nessuno dei 14 allergeni'));
    fireEvent.click(screen.getByRole('button', { name: 'Confermo gli allergeni' }));
    await waitFor(() => expect(headings()).toEqual(['Nuova ricetta']));
    expect(repo.confirmProductAllergensBackend).toHaveBeenCalledWith(77, { allergens: [], mayContain: [], noAllergens: true });

    // Nessun invio della ricetta partito dalle finestre sopra.
    expect(repo.createRecipeBackend).not.toHaveBeenCalled();
    expect(screen.queryByTestId('recipe-form-errors')).toBeNull();
    expect(recipeName()).toHaveValue('Pane');
    expect(screen.getAllByDisplayValue('g')).toHaveLength(1);
  });

  it('"Cambia" toglie anche quantità e unità: il prodotto creato dopo porta la sua, la quantità va riscritta', async () => {
    const input = await searchIngredient('sale');
    fireEvent.click(screen.getByRole('button', { name: /Sale grosso/ }));
    expect(screen.getAllByDisplayValue('kg')).toHaveLength(1);
    // Il campo della quantità è l'unico con il valore iniziale 0 nella riga dell'ingrediente.
    const row = screen.getByTestId('ingredient-product-1-selected').closest('.flex-wrap') as HTMLElement;
    fireEvent.change(within(row).getByDisplayValue('0'), { target: { value: '500' } });
    expect(within(row).getByDisplayValue('500')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cambia' }));
    expect(input).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('kg')).toBeNull();
    const again = screen.getByLabelText('Prodotto ingrediente 1');
    fireEvent.focus(again);
    fireEvent.change(again, { target: { value: 'Sale fino' } });
    await waitFor(() => expect(screen.queryByText('Ricerca…')).toBeNull());
    fireEvent.click(createEntry()!);
    const dialog = within(await screen.findByTestId('quick-product-form'));
    fireEvent.change(dialog.getByLabelText('Unità di misura'), { target: { value: 'g' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Crea prodotto' }));
    expect(await screen.findByTestId('ingredient-product-1-selected')).toHaveTextContent('Sale fino');
    await waitFor(() => expect(screen.getAllByDisplayValue('g')).toHaveLength(1));
    expect(screen.queryByDisplayValue('kg')).toBeNull();
    expect(screen.queryByDisplayValue('500')).toBeNull();
  });

  it('allergeni chiusi senza conferma con Esc: resta la ricetta con il prodotto scelto', async () => {
    const dialog = await openDialog();
    fireEvent.change(dialog.getByLabelText('Unità di misura'), { target: { value: 'kg' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Crea prodotto' }));
    await screen.findByLabelText('Non contiene nessuno dei 14 allergeni');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(headings()).toEqual(['Nuova ricetta']));
    expect(repo.confirmProductAllergensBackend).not.toHaveBeenCalled();
    expect(screen.getByTestId('ingredient-product-1-selected')).toHaveTextContent('Sale fino');
    expect(recipeName()).toHaveValue('Pane');
  });

  it('annullata con Esc: resta la ricetta con il testo cercato', async () => {
    await openDialog();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(headings()).toEqual(['Nuova ricetta']);
    expect(screen.getByLabelText('Prodotto ingrediente 1')).toHaveValue('Sale fino');
    expect(products.createProductBackend).not.toHaveBeenCalled();
  });

  it('nome già in catalogo scritto in un altro modo: si propone quel prodotto, nessun doppione', async () => {
    const dialog = await openDialog();
    fireEvent.change(dialog.getByLabelText('Nome del prodotto'), { target: { value: ' SALE  rosa' } });
    fireEvent.change(dialog.getByLabelText('Unità di misura'), { target: { value: 'kg' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Crea prodotto' }));
    expect(await screen.findByTestId('quick-product-existing')).toHaveTextContent('Questo prodotto è già in catalogo');
    fireEvent.click(dialog.getByRole('button', { name: 'Usa «Sale Rosa» (g)' }));
    expect(headings()).toEqual(['Nuova ricetta']);
    expect(screen.getByTestId('ingredient-product-1-selected')).toHaveTextContent('Sale Rosa');
    expect(screen.getAllByDisplayValue('g')).toHaveLength(1);
    expect(products.createProductBackend).not.toHaveBeenCalled();
  });

  it('creazione non riuscita: errore nella finestra, nome e unità restano, si può riprovare', async () => {
    vi.mocked(products.createProductBackend).mockRejectedValueOnce(new Error('Network Error'));
    const dialog = await openDialog();
    fireEvent.change(dialog.getByLabelText('Unità di misura'), { target: { value: 'g' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Crea prodotto' }));
    expect(await screen.findByTestId('quick-product-error')).toHaveTextContent('Impossibile creare il prodotto: backend non raggiungibile.');
    expect(dialog.getByLabelText('Nome del prodotto')).toHaveValue('Sale fino');
    expect(dialog.getByLabelText('Unità di misura')).toHaveValue('g');
    fireEvent.click(dialog.getByRole('button', { name: 'Crea prodotto' }));
    expect(await screen.findByTestId('ingredient-product-1-selected')).toHaveTextContent('Sale fino');
  });

  it('senza canEdit: prodotto scelto, nessuna finestra degli allergeni', async () => {
    vi.mocked(useCapabilities).mockReturnValue(caps({ canEdit: false }));
    const dialog = await openDialog();
    fireEvent.change(dialog.getByLabelText('Unità di misura'), { target: { value: 'kg' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Crea prodotto' }));
    await waitFor(() => expect(headings()).toEqual(['Nuova ricetta']));
    expect(screen.getByTestId('ingredient-product-1-selected')).toHaveTextContent('Sale fino');
    expect(repo.getProductLabelBackend).not.toHaveBeenCalled();
  });
});

it('Esc con l\'elenco dei risultati aperto chiude l\'elenco, non il modulo della ricetta', async () => {
  const input = await searchIngredient('sale');
  expect(screen.getByRole('listbox')).toBeInTheDocument();
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(headings()).toEqual(['Nuova ricetta']);
});
