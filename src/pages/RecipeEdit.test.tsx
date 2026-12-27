// D53: modifica, archiviazione e ripristino di una ricetta; finestra della ricetta chiusa per sbaglio.
// Le pagine e recipeBackendRepository sono quelli veri: si simula solo il client HTTP.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const caps = vi.hoisted(() => ({
  current: { canRead: true, canCreate: true, canEdit: true, canDelete: true, canAccessSettings: true, canPrintLabels: true },
}));
vi.mock('../auth/AuthContext', () => ({ useCapabilities: () => caps.current }));
vi.mock('../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn() } }));
vi.mock('../repositories/productRepository', () => ({
  listProductsFromBackend: vi.fn(async () => [{ id: 11, name: 'Farina 00', defaultUnit: 'kg' }]),
}));

import apiClient from '../api/client';
import Recipes from './Recipes';
import RecipeDetail from './RecipeDetail';

const http = {
  get: vi.mocked(apiClient.get),
  post: vi.mocked(apiClient.post),
  put: vi.mocked(apiClient.put),
};
const httpError = (status: number, detail?: unknown) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { detail } } });

const baseRecipe = {
  id: 7, name: 'Pane al latte', description: 'Impasto morbido', expected_yield: 5, yield_unit: 'kg', ingredient_count: 2,
  archived_at: null as string | null, created_at: '2026-03-01T08:00:00.000001Z', updated_at: '2026-03-01T08:00:00.000001Z',
  preparation_count: 0,
  ingredients: [
    { id: 1, product_id: 11, product_name: 'Farina 00', quantity: 3, unit: 'kg', position: 0, available_quantity: 7,
      product_unit: 'kg', allergens: [], may_contain: [], allergens_verified: true },
    { id: 2, product_id: 12, product_name: 'Rum', quantity: 2, unit: 'cl', position: 1, available_quantity: 1,
      product_unit: 'l', allergens: [], may_contain: [], allergens_verified: true },
  ],
};
/** Ricetta sul "server". */
let stored: typeof baseRecipe;

beforeEach(() => {
  vi.resetAllMocks();
  caps.current = { canRead: true, canCreate: true, canEdit: true, canDelete: true, canAccessSettings: true, canPrintLabels: true };
  stored = structuredClone(baseRecipe);
  http.get.mockImplementation(async (url: string, config?: any) => {
    if (url === '/recipes') return { data: stored.archived_at && !config?.params?.include_archived ? [] : [stored] } as never;
    if (url === '/recipes/7') return { data: structuredClone(stored) } as never;
    return { data: [] } as never;
  });
  http.put.mockImplementation(async (_url: string, body: any) => {
    if (body.expected_updated_at && body.expected_updated_at !== stored.updated_at) {
      throw httpError(409, { code: 'recipe_changed', message: 'La ricetta è cambiata dopo che l\'hai aperta.' });
    }
    stored = { ...stored, name: body.name, description: body.description, expected_yield: body.expected_yield,
      updated_at: '2026-03-02T09:00:00.000002Z' };
    return { data: structuredClone(stored) } as never;
  });
  http.post.mockImplementation(async (url: string) => {
    stored = { ...stored, archived_at: url.endsWith('/archive') ? '2026-03-03T10:00:00Z' : null };
    return { data: structuredClone(stored) } as never;
  });
});

const renderDetail = () =>
  render(
    <MemoryRouter initialEntries={['/recipes/7']}>
      <Routes><Route path="/recipes/:id" element={<RecipeDetail />} /></Routes>
    </MemoryRouter>,
  );
const renderList = () => render(<MemoryRouter><Recipes /></MemoryRouter>);

/** Campo "Nome" della finestra della ricetta (il primo del modulo). */
const nameField = () => screen.getByText('Nome').parentElement!.querySelector('input')!;
/** Campi delle quantità (resa, poi le righe), con il tipo numerico o con la tastiera decimale. */
const quantities = () => Array.from(document.querySelectorAll<HTMLInputElement>('form input[type="number"], form input[inputmode="decimal"]'));
const openEdit = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Modifica ricetta' }));
  await screen.findByRole('heading', { name: 'Modifica ricetta' });
};
const save = () => fireEvent.submit(screen.getByRole('button', { name: 'Salva modifiche' }).closest('form')!);

describe('Modifica di una ricetta (D53)', () => {
  it('modulo già compilato; salva tutti i campi, compresa la descrizione che il modulo non mostra; il dettaglio si aggiorna', async () => {
    renderDetail();
    await openEdit();
    expect(nameField()).toHaveValue('Pane al latte');
    expect(quantities().map((q) => q.value)).toEqual(['5', '3', '2']);
    expect(screen.getByTestId('ingredient-product-1-selected')).toHaveTextContent('Farina 00');
    expect(screen.getByTestId('ingredient-product-2-selected')).toHaveTextContent('Rum');
    // Unità non prevista dall'elenco (ricetta importata): resta quella, non diventa vuota.
    expect(screen.getByDisplayValue('cl')).toBeInTheDocument();
    expect(screen.getByTestId('recipe-edit-note')).toHaveTextContent('Le etichette già create non cambiano');

    fireEvent.change(nameField(), { target: { value: 'Pane al latte grande' } });
    fireEvent.change(quantities()[0], { target: { value: '8' } });
    save();
    expect(await screen.findByRole('heading', { level: 1, name: 'Pane al latte grande' })).toBeInTheDocument();
    expect(http.put).toHaveBeenCalledTimes(1);
    expect(http.put).toHaveBeenCalledWith('/recipes/7', {
      name: 'Pane al latte grande', description: 'Impasto morbido', expected_yield: 8, yield_unit: 'kg',
      ingredients: [{ product_id: 11, quantity: 3, unit: 'kg' }, { product_id: 12, quantity: 2, unit: 'cl' }],
      expected_updated_at: '2026-03-01T08:00:00.000001Z',
    });
    expect(screen.queryByRole('heading', { name: 'Modifica ricetta' })).toBeNull();

    // La quantità proposta per la preparazione segue la nuova resa.
    fireEvent.click(screen.getByRole('button', { name: 'Prepara e stampa etichetta' }));
    await waitFor(() => expect(quantities()[0].value).toBe('8'));
  });

  it('nessuna modifica: "Salva modifiche" chiude senza scrivere sul server', async () => {
    renderDetail();
    await openEdit();
    save();
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Modifica ricetta' })).toBeNull());
    expect(http.put).not.toHaveBeenCalled();
  });

  it('ricetta cambiata da un altro: nessuna sovrascrittura, testo ancora a schermo, "Ricarica la ricetta" mostra la versione nuova', async () => {
    renderDetail();
    await openEdit();
    stored = { ...stored, name: 'Pane di Anna', updated_at: '2026-03-02T07:30:00Z' };
    fireEvent.change(nameField(), { target: { value: 'Pane di Luca' } });
    save();
    expect(await screen.findByTestId('recipe-save-error')).toHaveTextContent('La ricetta è cambiata dopo che l\'hai aperta.');
    expect(nameField()).toHaveValue('Pane di Luca');
    expect(screen.getByRole('button', { name: 'Salva modifiche' })).toBeDisabled();
    expect(stored.name).toBe('Pane di Anna');

    fireEvent.click(screen.getByRole('button', { name: 'Ricarica la ricetta' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Pane di Anna' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Modifica ricetta' })).toBeNull();
    // Riaperta, parte dalla versione nuova e si salva.
    await openEdit();
    expect(nameField()).toHaveValue('Pane di Anna');
    fireEvent.change(nameField(), { target: { value: 'Pane di Anna e Luca' } });
    save();
    expect(await screen.findByRole('heading', { level: 1, name: 'Pane di Anna e Luca' })).toBeInTheDocument();
  });

  it('modulo riaperto mentre la ricetta si sta ancora rileggendo: ha i dati vecchi, quindi il salvataggio è rifiutato', async () => {
    renderDetail();
    await openEdit();
    stored = { ...stored, name: 'Pane di Anna', updated_at: '2026-03-02T07:30:00Z' };
    fireEvent.change(nameField(), { target: { value: 'Pane di Luca' } });
    save();
    await screen.findByTestId('recipe-save-error');

    // Rete lenta: la rilettura arriva solo dopo che il modulo è stato riaperto sui dati di prima.
    let deliver = () => {};
    http.get.mockImplementationOnce(() => new Promise((resolve) => {
      deliver = () => resolve({ data: structuredClone(stored) } as never);
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Ricarica la ricetta' }));
    await openEdit();
    expect(nameField()).toHaveValue('Pane al latte');
    fireEvent.change(nameField(), { target: { value: 'Pane di Luca' } });
    deliver();
    expect(await screen.findByRole('heading', { level: 1, name: 'Pane di Anna' })).toBeInTheDocument();

    save();
    expect(await screen.findByTestId('recipe-save-error')).toHaveTextContent('La ricetta è cambiata dopo che l\'hai aperta.');
    expect(http.put).toHaveBeenLastCalledWith('/recipes/7', expect.objectContaining({ expected_updated_at: baseRecipe.updated_at }));
    expect(stored.name).toBe('Pane di Anna');
  });

  it('resa cambiata da un altro (5 kg diventa 5000 g): dopo "Ricarica la ricetta" la preparazione propone quella nuova', async () => {
    renderDetail();
    await openEdit();
    stored = { ...stored, expected_yield: 5000, yield_unit: 'g', updated_at: '2026-03-02T07:30:00Z' };
    fireEvent.change(nameField(), { target: { value: 'Pane di Luca' } });
    save();
    fireEvent.click(await screen.findByRole('button', { name: 'Ricarica la ricetta' }));
    fireEvent.click(screen.getByRole('button', { name: 'Prepara e stampa etichetta' }));
    const proposed = () => `${quantities()[0].value} ${quantities()[0].nextElementSibling?.textContent}`;
    await waitFor(() => expect(proposed()).toBe('5000 g'));
  });

  it('resa appena cambiata da qui: finché la ricetta non è riletta la preparazione non mescola numero nuovo e unità vecchia', async () => {
    renderDetail();
    await openEdit();
    let deliver = () => {};
    http.get.mockImplementationOnce(() => new Promise((resolve) => {
      deliver = () => resolve({ data: { ...structuredClone(stored), yield_unit: 'g' } } as never);
    }));
    fireEvent.change(quantities()[0], { target: { value: '5000' } });
    fireEvent.change(screen.getAllByDisplayValue('kg')[0], { target: { value: 'g' } });
    save();
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Modifica ricetta' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Prepara e stampa etichetta' }));
    const proposed = () => `${quantities()[0].value} ${quantities()[0].nextElementSibling?.textContent}`;
    expect(proposed()).toBe('5 kg');
    deliver();
    await waitFor(() => expect(proposed()).toBe('5000 g'));
  });

  it('ricetta archiviata da un altro durante la modifica: si può ricaricare e la pagina la mostra archiviata', async () => {
    renderDetail();
    await openEdit();
    stored = { ...stored, archived_at: '2026-03-03T10:00:00Z' };
    http.put.mockRejectedValue(httpError(409, { code: 'recipe_archived', message: 'La ricetta è archiviata: ripristinala prima di modificarla.' }));
    fireEvent.change(nameField(), { target: { value: 'Pane nuovo' } });
    save();
    expect(await screen.findByTestId('recipe-save-error')).toHaveTextContent('La ricetta è archiviata');
    fireEvent.click(screen.getByRole('button', { name: 'Ricarica la ricetta' }));
    expect(await screen.findByTestId('recipe-archived')).toBeInTheDocument();
  });

  it('altri errori del server: messaggio nella finestra, che resta aperta e salvabile', async () => {
    http.put.mockRejectedValue(httpError(409, { code: 'recipe_name_exists', message: 'Esiste già una ricetta attiva chiamata "Focaccia".' }));
    renderDetail();
    await openEdit();
    fireEvent.change(nameField(), { target: { value: 'Focaccia' } });
    save();
    expect(await screen.findByTestId('recipe-save-error')).toHaveTextContent('Esiste già una ricetta attiva chiamata "Focaccia".');
    expect(screen.queryByRole('button', { name: 'Ricarica la ricetta' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Salva modifiche' })).toBeEnabled();
  });
});

describe('Finestra della ricetta: dati non salvati (D53)', () => {
  const askedToConfirm = () => screen.queryByTestId('recipe-unsaved');

  it('modifica: Esc e tocco fuori chiedono conferma; "Continua a modificare" conserva quanto scritto', async () => {
    const { container } = renderDetail();
    await openEdit();
    fireEvent.change(nameField(), { target: { value: 'Pane nuovo' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(askedToConfirm()).toBeInTheDocument();
    // Un secondo Esc non scarta nulla: serve la scelta esplicita.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(askedToConfirm()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continua a modificare' }));
    expect(askedToConfirm()).toBeNull();
    expect(nameField()).toHaveValue('Pane nuovo');

    fireEvent.click(container.querySelector('.bg-black\\/50')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Chiudi senza salvare' }));
    expect(screen.queryByRole('heading', { name: 'Modifica ricetta' })).toBeNull();
    expect(http.put).not.toHaveBeenCalled();
    // Riaperta: i dati del server, non quelli scartati.
    await openEdit();
    expect(nameField()).toHaveValue('Pane al latte');
  });

  it('senza modifiche la finestra si chiude subito, come prima', async () => {
    renderDetail();
    await openEdit();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('heading', { name: 'Modifica ricetta' })).toBeNull();
    expect(askedToConfirm()).toBeNull();
  });

  it('nuova ricetta: chiede con il nome scritto, non con una riga ancora vuota', async () => {
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: 'Nuova ricetta' }));
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi' }));
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
    expect(screen.queryByRole('heading', { name: 'Nuova ricetta' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Nuova ricetta' }));
    fireEvent.change(nameField(), { target: { value: 'Focaccia' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(askedToConfirm()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continua a modificare' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi senza salvare' }));
    expect(screen.queryByRole('heading', { name: 'Nuova ricetta' })).toBeNull();
  });
});

describe('Archiviazione e ripristino (D53)', () => {
  it('conferma esplicita con le conseguenze; ricetta archiviata: niente modifica né preparazione, poi ripristino', async () => {
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Archivia ricetta' }));
    const dialog = await screen.findByTestId('recipe-archive-confirm');
    expect(dialog).toHaveTextContent('«Pane al latte» non comparirà più nell\'elenco');
    expect(dialog).toHaveTextContent('si possono ristampare');
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
    expect(screen.queryByTestId('recipe-archive-confirm')).toBeNull();
    expect(http.post).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Archivia ricetta' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Archivia' }));
    expect(await screen.findByTestId('recipe-archived')).toHaveTextContent('Ricetta archiviata');
    expect(http.post).toHaveBeenCalledWith('/recipes/7/archive');
    for (const name of ['Modifica ricetta', 'Archivia ricetta', 'Prepara e stampa etichetta']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Ripristina ricetta' }));
    await waitFor(() => expect(screen.queryByTestId('recipe-archived')).toBeNull());
    expect(http.post).toHaveBeenLastCalledWith('/recipes/7/restore');
    expect(screen.getByRole('button', { name: 'Prepara e stampa etichetta' })).toBeEnabled();
  });

  it('ripristino rifiutato (nome già usato): messaggio, la ricetta resta archiviata', async () => {
    stored.archived_at = '2026-03-03T10:00:00Z';
    http.post.mockRejectedValue(httpError(409, { code: 'recipe_name_exists', message: 'Esiste già una ricetta attiva chiamata "Pane al latte".' }));
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Ripristina ricetta' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Esiste già una ricetta attiva');
    expect(screen.getByTestId('recipe-archived')).toBeInTheDocument();
  });

  it('operatore: modifica ma non archivia né ripristina; lettura: nessun pulsante', async () => {
    caps.current = { ...caps.current, canDelete: false, canAccessSettings: false };
    const first = renderDetail();
    expect(await screen.findByRole('button', { name: 'Modifica ricetta' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archivia ricetta' })).toBeNull();
    first.unmount();

    stored.archived_at = '2026-03-03T10:00:00Z';
    const second = renderDetail();
    expect(await screen.findByTestId('recipe-archived')).toHaveTextContent('chiedi a un amministratore');
    expect(screen.queryByRole('button', { name: 'Ripristina ricetta' })).toBeNull();
    second.unmount();

    stored.archived_at = null;
    caps.current = { ...caps.current, canCreate: false, canEdit: false };
    renderDetail();
    expect(await screen.findByRole('heading', { level: 1, name: 'Pane al latte' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Modifica ricetta' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archivia ricetta' })).toBeNull();
  });

  it('elenco: le archiviate compaiono solo con "Mostra archiviate", segnate come tali', async () => {
    stored.archived_at = '2026-03-03T10:00:00Z';
    renderList();
    expect(await screen.findByText('Nessuna ricetta presente.')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Mostra archiviate'));
    const card = await screen.findByRole('link', { name: /Pane al latte/ });
    expect(card).toHaveTextContent('Archiviata');
    expect(card).toHaveAttribute('href', '/recipes/7');
    fireEvent.click(screen.getByLabelText('Mostra archiviate'));
    await waitFor(() => expect(screen.queryByRole('link', { name: /Pane al latte/ })).toBeNull());
  });
});
