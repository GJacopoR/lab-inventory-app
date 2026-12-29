// PR-12b: stati di errore e di caricamento di Ricette, dettaglio ed Etichette (nessuna schermata bianca).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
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
    createPreparationBackend: vi.fn(),
    voidPreparationBackend: vi.fn(),
    getProductLabelBackend: vi.fn(),
    confirmProductAllergensBackend: vi.fn(),
  };
});
vi.mock('../repositories/traceabilityRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../repositories/traceabilityRepository')>()),
  usableLotsBackend: vi.fn(async () => new Map()),
}));
vi.mock('../repositories/productRepository', () => ({
  listProductsFromBackend: vi.fn(async () => [{ id: 11, name: 'Farina 00', defaultUnit: 'kg' }]),
}));

import backendResponse from '../test/fixtures/backendPreparation.json';
import { useCapabilities } from '../auth/AuthContext';
import * as repo from '../repositories/recipeBackendRepository';
import Recipes, { validateRecipeForm } from './Recipes';
import RecipeDetail from './RecipeDetail';
import { settled } from '../test/settled';
import Labels from './Labels';

const httpError = (status: number, detail?: unknown) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { detail } } });

beforeEach(() => {
  vi.mocked(repo.listRecipesBackend).mockReset();
  vi.mocked(repo.getRecipeBackend).mockReset();
  vi.mocked(repo.createRecipeBackend).mockReset();
  vi.mocked(repo.listPreparationsBackend).mockReset().mockResolvedValue([]);
  // Rilettura all'apertura dell'anteprima (D67): la preparazione è ancora valida.
  vi.mocked(repo.getPreparationBackend).mockReset().mockResolvedValue(repo.mapPreparation(backendResponse));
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
    fireEvent.change(screen.getByLabelText('Quantità ingrediente 2'), { target: { value: '2' } });
    fireEvent.change(screen.getAllByDisplayValue('Unità').at(-1)!, { target: { value: 'kg' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Crea' }).closest('form')!);
    const errors = await screen.findByTestId('recipe-form-errors');
    expect(errors).toHaveTextContent('Riga 2: «Cozze» non è un prodotto dell\'elenco');
    // Solo il campo: anche l'elenco dei risultati, se già arrivato, ha la stessa etichetta.
    expect(screen.getByLabelText('Prodotto ingrediente 2', { selector: 'input' })).toHaveAttribute('aria-invalid', 'true');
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
  fireEvent.change(screen.getByLabelText('Resa prevista'), { target: { value: '5' } });
  fireEvent.change(screen.getByDisplayValue('Unità'), { target: { value: 'kg' } });
}

/** Aggiunge la riga `row` scegliendo "Farina 00" dai risultati e imposta la quantità. */
async function addPickedIngredient(row: number, quantity: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi' }));
  fireEvent.change(screen.getByLabelText(`Prodotto ingrediente ${row}`), { target: { value: 'Far' } });
  fireEvent.click(await screen.findByRole('button', { name: /Farina 00/ }));
  await screen.findByTestId(`ingredient-product-${row}-selected`);
  fireEvent.change(screen.getByLabelText(`Quantità ingrediente ${row}`), { target: { value: quantity } });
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
        { id: 1, productId: 11, productName: 'Farina 00', quantity: 3, unit: 'kg', availableQuantity: 7, productUnit: 'kg', allergens: ['cereals_containing_gluten'], mayContain: ['soybeans'], allergensVerified: true },
        { id: 2, productId: 12, productName: 'Latte intero', quantity: 500, unit: 'ml', availableQuantity: 2, productUnit: 'l', allergens: [], mayContain: [], allergensVerified: true },
      ],
    });
    renderDetail();
    expect((await screen.findAllByText('Farina 00')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('7 kg').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Unità diversa: confronto non disponibile').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Allergeni' }).length).toBeGreaterThan(0);
    // Allergeni confermati: visibili nella pagina, preparazione possibile.
    expect(screen.getAllByText(/Cereali contenenti glutine \(può contenere: Soia\)/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Nessun allergene').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('allergens-to-verify')).toBeNull();
    expect(screen.queryByTestId('recipe-without-ingredients')).toBeNull();
    expect(screen.getByRole('button', { name: 'Prepara e stampa etichetta' })).toBeEnabled();
  });

  const flour = (allergensVerified: boolean) => ({
    id: 7, name: 'Pane', expectedYield: 5, yieldUnit: 'kg', ingredientCount: 1, preparationCount: 0,
    ingredients: [{ id: 1, productId: 11, productName: 'Farina 00', quantity: 3, unit: 'kg', availableQuantity: 7, productUnit: 'kg',
      allergens: [], mayContain: [], allergensVerified }],
  });
  const flourLabel = { id: 11, name: 'Farina 00', labelName: '', allergens: [], mayContain: [], verifiedAt: null, verifiedByName: null };

  it('D49: allergeni da verificare → preparazione bloccata, collegamento alla finestra, sblocco dopo la conferma', async () => {
    vi.mocked(repo.getRecipeBackend).mockResolvedValueOnce(flour(false)).mockResolvedValue(flour(true));
    vi.mocked(repo.getProductLabelBackend).mockResolvedValue(flourLabel);
    vi.mocked(repo.confirmProductAllergensBackend).mockResolvedValue({ ...flourLabel, verifiedAt: '2026-12-27T10:00:00Z' });
    renderDetail();
    expect(await screen.findByTestId('allergens-to-verify')).toHaveTextContent('conferma gli allergeni di:');
    expect(screen.getAllByText('Da verificare').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Prepara e stampa etichetta' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Verifica Farina 00' }));
    fireEvent.click(await screen.findByLabelText('Non contiene nessuno dei 14 allergeni'));
    fireEvent.click(screen.getByRole('button', { name: 'Confermo gli allergeni' }));
    await waitFor(() => expect(screen.queryByTestId('allergens-to-verify')).toBeNull());
    expect(screen.getByRole('button', { name: 'Prepara e stampa etichetta' })).toBeEnabled();
  });

  it('D60: ricetta senza ingredienti → preparazione disabilitata, con il motivo accanto', async () => {
    vi.mocked(repo.getRecipeBackend).mockResolvedValue({
      id: 7, name: 'Ricetta vuota', expectedYield: 5, yieldUnit: 'kg', ingredientCount: 0, preparationCount: 0, ingredients: [],
    });
    renderDetail();
    expect(await screen.findByTestId('recipe-without-ingredients')).toHaveTextContent('Questa ricetta non ha ingredienti');
    const prepare = screen.getByRole('button', { name: 'Prepara e stampa etichetta' });
    expect(prepare).toBeDisabled();
    expect(prepare).toHaveAccessibleDescription(/non ha ingredienti/);
    expect(screen.queryByTestId('allergens-to-verify')).toBeNull();
  });

  it('D49: rifiuto del server (pagina vecchia) → prodotti indicati con il collegamento, nessuna navigazione', async () => {
    vi.mocked(repo.getRecipeBackend).mockResolvedValueOnce(flour(true)).mockResolvedValue(flour(false));
    vi.mocked(repo.createPreparationBackend).mockRejectedValue(Object.assign(httpError(409), {
      response: { status: 409, data: { detail: { code: 'allergens_unverified', message: 'Allergeni da verificare: Farina 00.', products: [{ id: 11, name: 'Farina 00' }] } } },
    }));
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Prepara e stampa etichetta' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Prepara etichetta' }));
    await settled();
    fireEvent.click(screen.getByRole('button', { name: 'Prepara lo stesso' }));
    const panel = await screen.findByTestId('allergens-to-verify');
    expect(panel).toHaveTextContent('Preparazione non creata.');
    expect(screen.getByRole('button', { name: 'Verifica Farina 00' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Prepara etichetta' })).toBeNull();
  });

  it('D58: confermati da un altro dispositivo → chiudere la finestra senza salvare sblocca la pagina', async () => {
    vi.mocked(repo.getRecipeBackend).mockResolvedValueOnce(flour(true)).mockResolvedValueOnce(flour(false)).mockResolvedValue(flour(true));
    vi.mocked(repo.createPreparationBackend).mockRejectedValue(httpError(409, {
      code: 'allergens_unverified', message: 'Allergeni da verificare: Farina 00.', products: [{ id: 11, name: 'Farina 00' }],
    }));
    vi.mocked(repo.getProductLabelBackend).mockResolvedValue({ ...flourLabel, verifiedAt: '2026-12-27T10:00:00Z', verifiedByName: 'anna' });
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Prepara e stampa etichetta' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Prepara etichetta' }));
    await settled();
    fireEvent.click(screen.getByRole('button', { name: 'Prepara lo stesso' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Verifica Farina 00' }));
    expect(await screen.findByTestId('allergens-state')).toHaveTextContent('Allergeni confermati il');
    fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
    await waitFor(() => expect(screen.queryByTestId('allergens-to-verify')).toBeNull());
    expect(screen.queryByText('Da verificare')).toBeNull();
    expect(screen.getByRole('button', { name: 'Prepara e stampa etichetta' })).toBeEnabled();
  });

  it('D58: finestra chiusa senza rete → la ricetta resta a schermo, senza ricaricarla', async () => {
    vi.mocked(repo.getRecipeBackend).mockResolvedValueOnce(flour(false)).mockRejectedValue(new Error('Network Error'));
    vi.mocked(repo.getProductLabelBackend).mockRejectedValue(new Error('Network Error'));
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Verifica Farina 00' }));
    await screen.findByTestId('product-label-load-error');
    fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
    await waitFor(() => expect(screen.queryByTestId('product-label-load-error')).toBeNull());
    expect(screen.queryByTestId('recipe-error')).toBeNull();
    expect(screen.getByTestId('allergens-to-verify')).toBeInTheDocument();
    expect(repo.getRecipeBackend).toHaveBeenCalledTimes(1);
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

    // "Lotti usati" (D69): mai da /labels?prep=, che stampa, e il tocco non apre l'anteprima.
    const link = screen.getByRole('link', { name: 'Lotti usati: L20260310-01' });
    expect(link).toHaveAttribute('href', '/traceability?preparation=42');
    fireEvent.click(link);
    expect(screen.queryByRole('heading', { name: 'Anteprima etichetta' })).toBeNull();
  });

  it('D69: si trova anche per lotto degli ingredienti, e la scheda dice perché; per un richiamo manda in Tracciabilità', async () => {
    const fixture = (await import('../test/fixtures/backendPreparation.json')).default;
    const lot = (product_id: number, lot_number: string, recorded_lot_number = lot_number) => ({
      product_id, lot_id: product_id, lot_number, recorded_lot_number, supplier_names: [], no_expiry: true, added_at: '2026-03-10T09:00:00Z',
    });
    vi.mocked(repo.listPreparationsBackend).mockResolvedValue([
      repo.mapPreparation({ ...fixture, ingredient_lots: [lot(11, 'L-2411/B'), lot(12, 'M-NUOVO', 'M 77')] }),
      repo.mapPreparation({ ...fixture, id: 43, lot_code: 'L20260311-01', ingredient_lots: [] }),
    ]);
    render(<MemoryRouter initialEntries={['/labels']}><Labels /></MemoryRouter>);
    expect(await screen.findAllByTestId('preparation-card')).toHaveLength(2);
    const search = (value: string) => fireEvent.change(screen.getByPlaceholderText('Nome prodotto o numero lotto...'), { target: { value } });
    const why = () => screen.queryAllByTestId('card-lot').map((l) => l.textContent);
    const toTrace = () => screen.queryByRole('link', { name: 'Cerca questo numero in Tracciabilità' });
    expect(why()).toEqual([]);

    search('l2411');
    expect(screen.getAllByTestId('preparation-card')).toHaveLength(1);
    expect(why()).toEqual(['Contiene il lotto L-2411/B di Farina 00']);
    expect(screen.getByTestId('labels-trace')).toHaveTextContent('controlla anche quelle che potrebbero averlo usato');
    expect(toTrace()).toHaveAttribute('href', '/traceability?q=l2411');
    search('M77 ');
    expect(why()).toEqual(['Contiene il lotto M-NUOVO (registrato come M 77) di Latte intero']);
    search('nuovo');
    expect(why()).toHaveLength(1);

    // Nome e numero dell'etichetta come prima, senza badare ai trattini: nessun lotto da spiegare.
    for (const value of ['pane al', 'L20260311 01']) {
      search(value);
      expect(screen.getAllByTestId('preparation-card')).toHaveLength(value === 'pane al' ? 2 : 1);
      expect(why()).toEqual([]);
      expect(toTrace()).toBeNull();
    }
    search('X-999');
    expect(screen.getByText('🔍 Nessuna preparazione trovata.')).toBeInTheDocument();
    expect(toTrace()).toHaveAttribute('href', '/traceability?q=X-999');
    // Solo trattini: non trova tutto, e non c'è un numero da cercare.
    search('--');
    expect(screen.queryByTestId('preparation-card')).toBeNull();
    expect(toTrace()).toBeNull();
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

describe('Preparazioni annullate (D67)', () => {
  const caps = { canRead: true, canCreate: true, canEdit: true, canDelete: false, canAccessSettings: false, canPrintLabels: true };
  const voidFields = { voidedAt: '2026-03-11T08:00:00Z', voidedByName: 'anna', voidReason: 'etichetta errata' };
  const views = async () => {
    const valid = repo.mapPreparation((await import('../test/fixtures/backendPreparation.json')).default);
    return { valid, voided: { ...valid, ...voidFields } };
  };
  const renderLabels = (url = '/labels') => render(<MemoryRouter initialEntries={[url]}><Labels /></MemoryRouter>);
  const byAnna = /da anna il 11\/03\/2026 alle \d{2}:\d{2}: etichetta errata/;

  beforeEach(() => {
    vi.mocked(useCapabilities).mockReturnValue(caps);
  });

  it('un amministratore annulla dalla lista: stessa finestra, poi la scheda dice chi, quando e perché', async () => {
    const { valid, voided } = await views();
    vi.mocked(useCapabilities).mockReturnValue({ ...caps, canDelete: true });
    vi.mocked(repo.listPreparationsBackend).mockResolvedValue([valid]);
    vi.mocked(repo.voidPreparationBackend).mockReset().mockResolvedValue(voided);
    renderLabels();
    fireEvent.click(await screen.findByRole('button', { name: 'Annulla preparazione' }));
    expect(screen.queryByRole('heading', { name: 'Anteprima etichetta' }), 'il tocco non apre anche l\'anteprima').toBeNull();
    for (const text of [/Pane al latte/, /L20260310-01/, /5 kg/, /10\/0?3\/2026/]) {
      expect(screen.getByTestId('void-dialog')).toHaveTextContent(text);
    }
    fireEvent.change(screen.getByLabelText('Motivo *'), { target: { value: 'etichetta errata' } });
    fireEvent.submit(screen.getByTestId('void-dialog'));
    await waitFor(() => expect(screen.queryByTestId('void-dialog')).toBeNull());
    expect(repo.voidPreparationBackend).toHaveBeenCalledWith(42, 'etichetta errata');
    expect(screen.getByTestId('preparation-card')).toHaveTextContent(byAnna);
    expect(screen.queryByRole('button', { name: 'Annulla preparazione' })).toBeNull();
  });

  it('chi non può eliminare non vede il pulsante', async () => {
    vi.mocked(repo.listPreparationsBackend).mockResolvedValue([(await views()).valid]);
    renderLabels();
    await screen.findByTestId('preparation-card');
    expect(screen.queryByRole('button', { name: 'Annulla preparazione' })).toBeNull();
  });

  it('?prep= di una preparazione annullata: avviso, nessuna stampa automatica, pulsante disattivato', async () => {
    vi.mocked(repo.listPreparationsBackend).mockResolvedValue([(await views()).voided]);
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    renderLabels('/labels?prep=42');
    const notice = await screen.findByTestId('label-voided');
    expect(notice).toHaveTextContent('non usare questa etichetta');
    expect(notice).toHaveTextContent(byAnna);
    expect(screen.getByRole('button', { name: 'Stampa etichetta' })).toBeDisabled();
    await new Promise((r) => setTimeout(r, 900));
    expect(print).not.toHaveBeenCalled();
    print.mockRestore();
  });

  it('dal dettaglio della ricetta: riga segnalata e stesso avviso in anteprima', async () => {
    vi.mocked(repo.getRecipeBackend).mockResolvedValue({
      id: 7, name: 'Pane al latte', expectedYield: 5, yieldUnit: 'kg', ingredientCount: 0, preparationCount: 1, ingredients: [],
    });
    vi.mocked(repo.listPreparationsBackend).mockResolvedValue([(await views()).voided]);
    render(
      <MemoryRouter initialEntries={['/recipes/7']}>
        <Routes><Route path="/recipes/:id" element={<RecipeDetail />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText(byAnna)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Lotto L20260310-01'));
    expect(await screen.findByTestId('label-voided')).toHaveTextContent(byAnna);
    expect(screen.getByRole('button', { name: 'Stampa etichetta' })).toBeDisabled();
  });

  describe('annullata da un altro telefono con l\'elenco già aperto', () => {
    const print = vi.fn();
    const get = vi.mocked(repo.getPreparationBackend);
    const printButton = () => screen.getByRole('button', { name: 'Stampa etichetta' });
    const openPreview = async () => fireEvent.click(await screen.findByText('Lotto L20260310-01'));
    /** L'anteprima resta aperta più di un minuto. */
    const later = () => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);

    beforeEach(async () => {
      print.mockReset();
      vi.stubGlobal('print', print);
      vi.mocked(repo.listPreparationsBackend).mockResolvedValue([(await views()).valid]);
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    it.each(['Etichette', 'ricetta'])('%s: l\'apertura la rilegge, avvisa, spegne la stampa e aggiorna l\'elenco', async (page) => {
      get.mockResolvedValue((await views()).voided);
      if (page === 'Etichette') renderLabels();
      else {
        vi.mocked(repo.getRecipeBackend).mockResolvedValue({
          id: 7, name: 'Pane al latte', expectedYield: 5, yieldUnit: 'kg', ingredientCount: 0, preparationCount: 1, ingredients: [],
        });
        render(
          <MemoryRouter initialEntries={['/recipes/7']}>
            <Routes><Route path="/recipes/:id" element={<RecipeDetail />} /></Routes>
          </MemoryRouter>,
        );
      }
      await openPreview();
      expect(printButton()).toBeDisabled();
      expect(await screen.findByTestId('label-voided')).toHaveTextContent(byAnna);
      expect(get).toHaveBeenCalledWith(42);
      fireEvent.click(printButton());
      expect(print).not.toHaveBeenCalled();
      fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
      expect(screen.getByText(byAnna)).toBeInTheDocument();
    });

    it('stampa spenta finché il server non risponde; se è valida il tocco stampa subito, senza rileggere', async () => {
      let answer: (view: repo.PreparationView) => void = () => undefined;
      get.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      renderLabels();
      await openPreview();
      expect(printButton()).toBeDisabled();
      expect(screen.getByRole('status')).toHaveTextContent('ancora valida');
      answer((await views()).valid);
      await waitFor(() => expect(printButton()).toBeEnabled());
      expect(screen.queryByRole('status')).toBeNull();
      fireEvent.click(printButton());
      expect(print).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('?prep=: la stampa automatica aspetta la rilettura e non parte se è annullata', async () => {
      let answer: (view: repo.PreparationView) => void = () => undefined;
      get.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      renderLabels('/labels?prep=42');
      expect(await screen.findByRole('heading', { name: 'Anteprima etichetta' })).toBeInTheDocument();
      await new Promise((r) => setTimeout(r, 700));
      expect(print).not.toHaveBeenCalled();
      answer((await views()).voided);
      expect(await screen.findByTestId('label-voided')).toBeInTheDocument();
      await new Promise((r) => setTimeout(r, 700));
      expect(print).not.toHaveBeenCalled();
    });

    it('?prep=: chi tocca "Stampa etichetta" appena si accende stampa una volta sola', async () => {
      let answer: (view: repo.PreparationView) => void = () => undefined;
      get.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      renderLabels('/labels?prep=42');
      await screen.findByRole('heading', { name: 'Anteprima etichetta' });
      await act(async () => answer((await views()).valid));
      await new Promise((r) => setTimeout(r, 200)); // dentro i 500 ms della stampa automatica
      fireEvent.click(printButton());
      await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
      await new Promise((r) => setTimeout(r, 900));
      expect(print).toHaveBeenCalledTimes(1);
    });

    it('risposta lenta arrivata dopo l\'annullamento fatto da qui: la scheda resta annullata', async () => {
      const { valid, voided } = await views();
      vi.mocked(useCapabilities).mockReturnValue({ ...caps, canDelete: true });
      vi.mocked(repo.voidPreparationBackend).mockReset().mockResolvedValue(voided);
      let answer: (view: repo.PreparationView) => void = () => undefined;
      get.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      renderLabels();
      await openPreview();
      fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
      fireEvent.click(screen.getByRole('button', { name: 'Annulla preparazione' }));
      fireEvent.change(screen.getByLabelText('Motivo *'), { target: { value: 'etichetta errata' } });
      fireEvent.submit(screen.getByTestId('void-dialog'));
      await waitFor(() => expect(screen.getByTestId('preparation-card')).toHaveTextContent(byAnna));
      await act(async () => answer(valid));
      expect(screen.getByTestId('preparation-card')).toHaveTextContent(byAnna);
    });

    it('anteprima rimasta aperta: il tocco la rilegge e un\'etichetta annullata intanto non si stampa', async () => {
      renderLabels();
      await openPreview();
      await waitFor(() => expect(printButton()).toBeEnabled());
      later();
      get.mockResolvedValue((await views()).voided);
      fireEvent.click(printButton());
      expect(await screen.findByTestId('label-voided')).toHaveTextContent(byAnna);
      expect(printButton()).toBeDisabled();
      expect(print).not.toHaveBeenCalled();
    });

    it('anteprima chiusa durante la rilettura: non si stampa e non si riapre', async () => {
      const { valid } = await views();
      renderLabels();
      await openPreview();
      await waitFor(() => expect(printButton()).toBeEnabled());
      later();
      let answer: (view: repo.PreparationView) => void = () => undefined;
      get.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      fireEvent.click(printButton());
      fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
      await act(async () => answer(valid));
      expect(screen.queryByRole('heading', { name: 'Anteprima etichetta' })).toBeNull();
      expect(print).not.toHaveBeenCalled();
    });

    it('server che non risponde: niente stampa, nemmeno automatica; tornata la rete il tocco stampa una volta', async () => {
      get.mockRejectedValue(new Error('Network Error'));
      renderLabels('/labels?prep=42');
      expect(await screen.findByTestId('label-check-failed')).toHaveTextContent('Il server non risponde');
      await new Promise((r) => setTimeout(r, 700));
      fireEvent.click(printButton());
      await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
      expect(await screen.findByTestId('label-check-failed')).toBeInTheDocument();
      expect(print).not.toHaveBeenCalled();

      get.mockResolvedValue((await views()).valid);
      fireEvent.click(printButton());
      await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId('label-check-failed')).toBeNull();
      await new Promise((r) => setTimeout(r, 700));
      expect(print).toHaveBeenCalledTimes(1);
    });
  });
});
