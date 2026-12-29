// D69: lotti usati nel modulo "Prepara etichetta". Pagina e repository sono quelli veri: si simulano il
// client HTTP e Dexie.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

vi.mock('../auth/AuthContext', () => ({
  useCapabilities: () => ({ canRead: true, canCreate: true, canEdit: true, canDelete: false, canAccessSettings: false, canPrintLabels: true }),
}));
vi.mock('../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn() } }));
vi.mock('../repositories/db', async () => {
  const { createFakeDb } = await import('../test/fakeDexie');
  return { db: createFakeDb(['cache_products', 'cache_suppliers', 'cache_lots']) };
});
vi.mock('../components/ProductLabelModal', () => ({
  ProductLabelModal: ({ onSaved }: { onSaved: () => void }) => <button onClick={onSaved}>Conferma allergeni</button>,
}));

import apiClient from '../api/client';
import preparation from '../test/fixtures/backendPreparation.json';
import { settled } from '../test/settled';
import RecipeDetail from './RecipeDetail';

const http = { get: vi.mocked(apiClient.get), post: vi.mocked(apiClient.post) };
const httpError = (status: number, detail?: unknown) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { detail } } });

const ingredient = (product_id: number, product_name: string) => ({
  id: product_id, product_id, product_name, quantity: 1, unit: 'kg', available_quantity: 5, product_unit: 'kg',
  allergens: [], may_contain: [], allergens_verified: true,
});
const lot = (lot_id: number, lot_number: string, extra: object = {}) => ({
  lot_id, lot_number, supplier_name: null, expiry_date: null, no_expiry: true, expired: false, stock: 5, unit: 'kg', ...extra,
});

/** Dati sul "server". */
let ingredients: ReturnType<typeof ingredient>[];
let usable: Record<number, ReturnType<typeof lot>[]>;
let allLots: any[];
let preparations: any[];
let lotsDown: boolean;

async function serverGet(url: string, config?: any): Promise<any> {
  if (/^\/recipes\/\d+$/.test(url)) {
    const id = Number(url.split('/')[2]);
    return { data: { id, name: `Pane ${id}`, expected_yield: 5, yield_unit: 'kg', ingredient_count: ingredients.length,
      preparation_count: 0, updated_at: 'x', ingredients: structuredClone(ingredients) } };
  }
  if (url.endsWith('/usable-lots')) {
    if (lotsDown) throw new Error('Network Error');
    return { data: ingredients.map((i) => ({ product_id: i.product_id, lots: structuredClone(usable[i.product_id] ?? []) })) };
  }
  if (url === '/lots') {
    const { search = '', product_id } = config.params;
    return { data: allLots.filter((l) => l.product_id === product_id && l.lot_number.includes(search)) };
  }
  if (url === '/preparations') return { data: preparations };
  return { data: [] };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 29, 12));
  ingredients = [ingredient(11, 'Farina 00'), ingredient(12, 'Sale')];
  usable = { 11: [lot(1, 'F1', { expiry_date: '2027-06-30T00:00:00Z', no_expiry: false, stock: 3.875 })], 12: [lot(3, 'S1')] };
  allLots = [];
  preparations = [];
  lotsDown = false;
  http.get.mockReset().mockImplementation(serverGet);
  http.post.mockReset().mockResolvedValue({ data: { ...preparation, ingredient_lots: [] } } as never);
});
afterEach(() => {
  vi.useRealTimers();
});

let goTo: (path: string) => void = () => undefined;
const Nav = () => {
  goTo = useNavigate();
  return <span data-testid="url">{useLocation().pathname + useLocation().search}</span>;
};
const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/recipes/7']}>
      <Nav />
      <Routes>
        <Route path="/recipes/:id" element={<RecipeDetail />} />
        <Route path="/labels" element={<p>Pagina etichette</p>} />
        <Route path="/traceability" element={<p>Pagina tracciabilità</p>} />
      </Routes>
    </MemoryRouter>,
  );
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const reopen = () => click('Prepara e stampa etichetta');
/** Apre il modulo e aspetta i lotti. */
const openForm = async () => {
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Prepara e stampa etichetta' }));
  if (!lotsDown) await waitFor(() => expect(screen.queryByText('Caricamento lotti…')).toBeNull());
};
const group = (name: string) => within(screen.getByRole('group', { name: `Lotti di ${name}` }));
/** Il secondo tocco di un doppio tocco: come nel browser, non arriva a ciò che non riceve tocchi. */
const secondTap = (element: Element) => {
  if (!element.closest('.pointer-events-none')) fireEvent.click(element);
};
/** Tocco fuori dalla finestra. */
const backdrop = () => document.querySelector('.backdrop-blur-sm')!;
/** Risponde alla domanda appena comparsa. */
const answer = async (name: string) => {
  await settled();
  click(name);
};
const lotsOf = (name: string) => group(name).queryAllByTestId('ingredient-lot').map((l) => l.textContent!);
const box = (name: RegExp) => screen.getByRole('checkbox', { name });
const submit = () => fireEvent.submit(screen.getByTestId('ingredient-lots').closest('form')!);
const sent = () => http.post.mock.calls.map((c) => (c[1] as any).ingredient_lots);
const usableReads = () => http.get.mock.calls.filter((c) => c[0] === '/recipes/7/usable-lots').length;

describe('Lotti usati nella preparazione (D69)', () => {
  it('nessun lotto preselezionato, nemmeno se è l\'unico; numero, scadenza e giacenza di ognuno', async () => {
    usable[11] = [
      lot(1, 'F1', { expiry_date: '2027-06-30T00:00:00Z', no_expiry: false, stock: 3.875 }),
      lot(2, 'F2', { no_expiry: false }),
      lot(4, 'F4', { expiry_date: '2026-12-20T00:00:00Z', no_expiry: false, expired: true }),
    ];
    await openForm();
    expect(screen.getByText('Tocca i lotti che stai usando. Le giacenze non cambiano.')).toBeInTheDocument();
    expect(lotsOf('Farina 00')).toEqual([
      'F1 Scade il 30/06/2027 · Giacenza 3,875 kg',
      'F2 Scadenza non indicata · Giacenza 5 kg',
      'F4 Scaduto il 20/12/2026 · Giacenza 5 kg',
    ]);
    expect(lotsOf('Sale')).toEqual(['S1 Senza scadenza · Giacenza 5 kg']);
    expect(screen.getByText('Scaduto il 20/12/2026')).toHaveClass('text-amber-700');
    for (const checkbox of screen.getAllByRole('checkbox')) expect(checkbox).not.toBeChecked();
  });

  it('un lotto per ogni ingrediente: nessuna domanda; più lotti per ingrediente, raggruppati per il server', async () => {
    usable[11].push(lot(2, 'F2'));
    await openForm();
    fireEvent.click(box(/^F1/));
    fireEvent.click(box(/^S1/));
    fireEvent.click(box(/^F2/));
    submit();
    expect(await screen.findByText('Pagina etichette')).toBeInTheDocument();
    expect(sent()).toEqual([[{ product_id: 11, lot_ids: [1, 2] }, { product_id: 12, lot_ids: [3] }]]);
  });

  it('lotti mancanti o scaduti: domanda con i nomi; «Torna ai lotti» conserva tutto, «Prepara lo stesso» prepara', async () => {
    ingredients.push(ingredient(13, 'Acqua'));
    usable[11] = [lot(4, 'F4', { expiry_date: '2026-12-20T00:00:00Z', no_expiry: false, expired: true })];
    await openForm();
    fireEvent.click(box(/^F4/));
    fireEvent.change(screen.getByLabelText('Quantità preparata'), { target: { value: '2,5' } });
    submit();
    const question = await screen.findByTestId('lots-confirm');
    expect(question).toHaveTextContent('Senza lotto: Sale, Acqua');
    expect(question).toHaveTextContent('Scaduti: F4 (Farina 00)');
    expect(http.post).not.toHaveBeenCalled();

    // Esc risponde alla domanda, non butta via il modulo.
    await settled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('lots-confirm')).toBeNull();
    submit();
    await answer('Torna ai lotti');
    expect(box(/^F4/)).toBeChecked();
    expect(screen.getByLabelText('Quantità preparata')).toHaveValue('2,5');
    submit();
    await answer('Prepara lo stesso');
    expect(await screen.findByText('Pagina etichette')).toBeInTheDocument();
    expect(sent()).toEqual([[{ product_id: 11, lot_ids: [4] }]]);
  });

  it('lotto scaduto dopo il giorno della produzione: nessun avviso', async () => {
    usable[11] = [lot(4, 'F4', { expiry_date: '2026-12-28T00:00:00Z', no_expiry: false, expired: true })];
    await openForm();
    fireEvent.click(box(/^F4/));
    fireEvent.click(box(/^S1/));
    submit();
    expect(screen.getByTestId('lots-confirm')).toHaveTextContent('Scaduti: F4');
    await answer('Torna ai lotti');
    fireEvent.change(screen.getByLabelText('Data di produzione'), { target: { value: '2026-12-28' } });
    submit();
    expect(await screen.findByText('Pagina etichette')).toBeInTheDocument();
  });

  it('più di 5 lotti: i primi 5 e «Mostra altri»', async () => {
    usable[11] = Array.from({ length: 8 }, (_, n) => lot(20 + n, `F-${n + 1}`));
    usable[12] = Array.from({ length: 6 }, (_, n) => lot(40 + n, `S-${n + 1}`));
    await openForm();
    expect(lotsOf('Farina 00')).toHaveLength(5);
    // Uno più in basso scelto da "Altri lotti" si vede subito, con la sua giacenza.
    allLots = [{ id: 26, product_id: 11, supplier_id: null, quantity: 5, expiry_date: null, no_expiry: true, lot_number: 'F-7' }];
    click('Altri lotti di Farina 00');
    fireEvent.focus(group('Farina 00').getByLabelText('Cerca un lotto di Farina 00'));
    fireEvent.click(await group('Farina 00').findByRole('button', { name: /^F-7/ }));
    expect(lotsOf('Farina 00')).toHaveLength(6);
    expect(lotsOf('Farina 00').at(-1)).toBe('F-7 Senza scadenza · Giacenza 5 kg');
    expect(box(/^F-7/)).toBeChecked();
    fireEvent.click(box(/^F-7/));
    expect(group('Sale').getByRole('button', { name: 'Mostra un altro lotto di Sale' })).toHaveTextContent('Mostra un altro');
    const more = group('Farina 00').getByRole('button', { name: 'Mostra altri 3 lotti di Farina 00' });
    expect(more).toHaveTextContent('Mostra altri 3');
    fireEvent.click(more);
    expect(lotsOf('Farina 00').at(-1)).toContain('F-8');
    expect(lotsOf('Farina 00')).toHaveLength(8);
    expect(lotsOf('Sale')).toHaveLength(5);
  });

  it('«Altri lotti»: cerca tra tutti quelli del prodotto; il lotto scelto si aggiunge e resta anche senza spunta', async () => {
    usable[12] = [];
    allLots = [
      { id: 9, product_id: 12, supplier_id: null, quantity: 5, expiry_date: '2026-11-30T00:00:00Z', no_expiry: false, lot_number: 'S-FINITO' },
      { id: 10, product_id: 11, supplier_id: null, quantity: 5, expiry_date: null, no_expiry: true, lot_number: 'S-DI-FARINA' },
    ];
    await openForm();
    expect(group('Sale').getByText('Nessun lotto con giacenza.')).toBeInTheDocument();
    click('Altri lotti di Sale');
    const search = group('Sale').getByLabelText('Cerca un lotto di Sale');
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: 'S-' } });
    fireEvent.click(await group('Sale').findByRole('button', { name: /S-FINITO/ }));
    expect(group('Sale').queryByText(/S-DI-FARINA/)).toBeNull();
    expect(http.get).toHaveBeenLastCalledWith('/lots', {
      params: { product_id: 12, usable: 'true', order: 'newest', search: 'S-', limit: 20 },
    });
    // Nessuna giacenza nota: non se ne scrive una.
    expect(lotsOf('Sale')).toEqual(['S-FINITO Scaduto il 30/11/2026']);
    expect(box(/^S-FINITO/)).toBeChecked();
    fireEvent.click(box(/^S-FINITO/));
    expect(box(/^S-FINITO/)).not.toBeChecked();
    fireEvent.click(box(/^S-FINITO/));
    fireEvent.click(box(/^F1/));
    submit();
    await answer('Prepara lo stesso');
    await waitFor(() => expect(sent()).toEqual([[{ product_id: 12, lot_ids: [9] }, { product_id: 11, lot_ids: [1] }]]));
  });

  it('lotti non leggibili: si dice, «Riprova» li rilegge, e intanto si può preparare', async () => {
    lotsDown = true;
    await openForm();
    expect(await screen.findByTestId('lots-unreadable')).toHaveTextContent("preparare l'etichetta adesso e indicare i lotti dopo");
    submit();
    expect(screen.getByTestId('lots-confirm')).toHaveTextContent('Senza lotto: Farina 00, Sale');
    await answer('Torna ai lotti');
    await settled();
    lotsDown = false;
    click('Riprova');
    // Secondo tocco di un doppio tocco: al posto di «Riprova» adesso c'è un lotto.
    secondTap(await screen.findByRole('checkbox', { name: /^F1/ }));
    expect(box(/^F1/)).not.toBeChecked();
    expect(screen.queryByTestId('lots-unreadable')).toBeNull();
    await settled();
    secondTap(box(/^F1/));
    expect(box(/^F1/)).toBeChecked();
    fireEvent.click(box(/^F1/));
    submit();
    await answer('Prepara lo stesso');
    expect(await screen.findByText('Pagina etichette')).toBeInTheDocument();
    expect(sent()).toEqual([[]]);
  });

  it('lotto rifiutato dal server: messaggio nella finestra, tutto resta scritto, lotti riletti e lotto segnato', async () => {
    http.post.mockRejectedValueOnce(httpError(409, { code: 'lot_load_voided', message: 'Carico annullato: lotto F1.', lot_ids: [1] }));
    await openForm();
    fireEvent.click(box(/^F1/));
    fireEvent.change(screen.getByLabelText('Quantità preparata'), { target: { value: '2,5' } });
    usable[11] = [lot(2, 'F2')]; // intanto il carico di F1 è stato annullato
    submit();
    await answer('Prepara lo stesso');
    expect(await screen.findByRole('alert')).toHaveTextContent('Carico annullato: lotto F1.');
    expect(screen.queryByTestId('lots-confirm')).toBeNull();
    expect(screen.getByLabelText('Quantità preparata')).toHaveValue('2,5');
    await screen.findByRole('checkbox', { name: /^F2/ });
    expect(usableReads()).toBe(2);
    expect(box(/^F1/)).toBeChecked();
    expect(lotsOf('Farina 00').at(-1)).toContain('Questo lotto non si può usare: togli la spunta.');

    await settled();
    fireEvent.click(box(/^F1/));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(box(/^F2/));
    submit();
    await answer('Prepara lo stesso');
    await waitFor(() => expect(sent().at(-1)).toEqual([{ product_id: 11, lot_ids: [2] }]));
  });

  it('server tornato alla versione precedente, che ignora i lotti: si dice quali, poi si va all\'etichetta', async () => {
    http.post.mockResolvedValue({ data: preparation } as never);
    await openForm();
    fireEvent.click(box(/^F1/));
    submit();
    await answer('Prepara lo stesso');
    const notice = await screen.findByTestId('lots-ignored');
    // Invio tenuto premuto su «Prepara lo stesso»: l'avviso, che è l'unico a dire quali lotti, resta.
    click('Vai all\'etichetta');
    expect(notice).toBeInTheDocument();
    expect(notice).toHaveTextContent('Etichetta creata, ma i lotti non sono stati registrati');
    expect(notice).toHaveTextContent('Segnali a parte: F1 (Farina 00).');
    expect(screen.queryByTestId('lots-confirm')).toBeNull();
    await answer('Vai all\'etichetta');
    expect(screen.getByTestId('url')).toHaveTextContent('/labels?prep=42');
    expect(http.post).toHaveBeenCalledTimes(1);
  });

  it('server precedente e nessun lotto scelto: niente da dire, subito l\'etichetta', async () => {
    http.post.mockResolvedValue({ data: preparation } as never);
    await openForm();
    submit();
    await answer('Prepara lo stesso');
    expect(await screen.findByText('Pagina etichette')).toBeInTheDocument();
  });

  it('ricetta cambiata da un altro telefono: riletta, i lotti dell\'ingrediente tolto non si inviano più', async () => {
    http.post.mockRejectedValueOnce(httpError(422, { code: 'lot_not_of_ingredient', message: 'Scegli di nuovo i lotti.', lot_ids: [3] }));
    await openForm();
    fireEvent.click(box(/^F1/));
    fireEvent.click(box(/^S1/));
    ingredients = [ingredients[0]];
    submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Dati non validi: Scegli di nuovo i lotti.');
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Lotti di Sale' })).toBeNull());
    submit();
    await waitFor(() => expect(sent().at(-1)).toEqual([{ product_id: 11, lot_ids: [1] }]));
  });

  it('rifiuto per gli allergeni: i lotti scelti restano; dopo «Annulla» il modulo riparte vuoto', async () => {
    http.post.mockRejectedValueOnce(httpError(409, { code: 'allergens_unverified', message: 'x', products: [{ id: 11, name: 'Farina 00' }] }));
    await openForm();
    fireEvent.click(box(/^F1/));
    fireEvent.click(box(/^S1/));
    submit();
    fireEvent.click(await screen.findByRole('button', { name: 'Verifica Farina 00' }));
    click('Conferma allergeni');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Prepara e stampa etichetta' })).toBeEnabled());
    reopen();
    expect(await screen.findByRole('checkbox', { name: /^F1/ })).toBeChecked();
    expect(box(/^S1/)).toBeChecked();
    click('Annulla');
    await answer('Chiudi senza preparare');
    reopen();
    expect(await screen.findByRole('checkbox', { name: /^F1/ })).not.toBeChecked();
    expect(box(/^S1/)).not.toBeChecked();
  });

  const waysToClose: [string, () => void][] = [
    ['tocco fuori dalla finestra', () => fireEvent.click(backdrop())],
    ['✕', () => click('Chiudi')],
    ['«Annulla»', () => click('Annulla')],
  ];

  it.each(waysToClose)('chiudere con dei lotti scelti (%s): prima chiede', async (_, close) => {
    await openForm();
    fireEvent.click(box(/^F1/));
    close();
    expect(screen.getByTestId('lots-unsaved')).toHaveTextContent('Hai scelto dei lotti. Se chiudi adesso vanno persi.');
    await answer('Torna ai lotti');
    expect(box(/^F1/)).toBeChecked();
  });

  it('chiudere senza preparare: i lotti scelti si perdono; un doppio tocco non risponde', async () => {
    await openForm();
    fireEvent.click(box(/^F1/));
    // Il doppio tocco fuori dalla finestra non risponde alla domanda che ha appena aperto.
    fireEvent.click(backdrop());
    fireEvent.click(backdrop());
    expect(screen.getByTestId('lots-unsaved')).toBeInTheDocument();
    await answer('Chiudi senza preparare');
    expect(screen.queryByTestId('ingredient-lots')).toBeNull();
    reopen();
    expect(await screen.findByRole('checkbox', { name: /^F1/ })).not.toBeChecked();
    expect(http.post).not.toHaveBeenCalled();
  });

  it('chiudere senza lotti scelti: subito, senza domande', async () => {
    await openForm();
    for (const [, close] of waysToClose) {
      close();
      expect(screen.queryByTestId('ingredient-lots')).toBeNull();
      reopen();
    }
  });

  it('durante l\'invio la finestra non si chiude: l\'esito deve vedersi', async () => {
    let refuse: (error: unknown) => void = () => undefined;
    http.post.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }) as never);
    await openForm();
    fireEvent.click(box(/^F1/));
    fireEvent.click(box(/^S1/));
    submit();
    expect(screen.getByRole('button', { name: 'Annulla' })).toBeDisabled();
    fireEvent.click(backdrop());
    expect(screen.queryByTestId('lots-unsaved')).toBeNull();
    refuse(new Error('Network Error'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(box(/^F1/)).toBeChecked();
  });

  it('doppio tocco su «Prepara etichetta»: la domanda resta, né chiusa né risposta', async () => {
    await openForm();
    submit();
    fireEvent.click(backdrop());
    secondTap(screen.getByRole('button', { name: 'Prepara lo stesso' }));
    expect(screen.getByTestId('lots-confirm')).toBeInTheDocument();
    // Neanche Invio premuto due volte: il pulsante già scelto riceve un clic senza che nessuno tocchi.
    click('Torna ai lotti');
    expect(screen.getByTestId('lots-confirm')).toBeInTheDocument();
    expect(http.post).not.toHaveBeenCalled();
    await settled();
    secondTap(screen.getByRole('button', { name: 'Prepara lo stesso' }));
    expect(await screen.findByText('Pagina etichette')).toBeInTheDocument();
  });

  it('doppio tocco su «Torna ai lotti», «Mostra altri» o su un lotto cercato: non ne sceglie un altro', async () => {
    usable[11] = Array.from({ length: 7 }, (_, n) => lot(20 + n, `F-${n + 1}`));
    allLots = [{ id: 9, product_id: 11, supplier_id: null, quantity: 5, expiry_date: null, no_expiry: true, lot_number: 'F-FINITO' }];
    await openForm();
    submit();
    await settled();
    await answer('Torna ai lotti');
    secondTap(box(/^F-1/));
    expect(box(/^F-1/)).not.toBeChecked();
    await settled();

    click('Mostra altri 2 lotti di Farina 00');
    secondTap(box(/^F-6/));
    expect(box(/^F-6/)).not.toBeChecked();
    await settled();

    click('Altri lotti di Farina 00');
    fireEvent.focus(group('Farina 00').getByLabelText('Cerca un lotto di Farina 00'));
    fireEvent.click(await group('Farina 00').findByRole('button', { name: /^F-FINITO/ }));
    // Chiuso l'elenco, sotto il dito c'è l'ingrediente dopo.
    secondTap(box(/^S1/));
    expect(box(/^S1/)).not.toBeChecked();
    expect(box(/^F-FINITO/)).toBeChecked();
    await settled();
    secondTap(box(/^S1/));
    expect(box(/^S1/)).toBeChecked();
  });

  it('quantità vuota: si torna al campo, che è fuori dallo schermo quando si tocca «Prepara etichetta»', async () => {
    const shown: Element[] = [];
    Element.prototype.scrollIntoView = function () { shown.push(this); };
    try {
      await openForm();
      const quantity = screen.getByLabelText('Quantità preparata');
      fireEvent.change(quantity, { target: { value: '' } });
      submit();
      expect(quantity).toHaveFocus();
      expect(shown).toEqual([screen.getByTestId('prep-quantity-error').parentElement]);
      expect(screen.queryByTestId('lots-confirm')).toBeNull();
    } finally {
      delete (Element.prototype as any).scrollIntoView;
    }
  });

  it('un\'altra ricetta con lo stesso ingrediente non eredita i lotti scelti', async () => {
    await openForm();
    fireEvent.click(box(/^F1/));
    goTo('/recipes/8');
    await waitFor(() => expect(http.get).toHaveBeenCalledWith('/recipes/8/usable-lots'));
    expect(await screen.findByRole('checkbox', { name: /^F1/ })).not.toBeChecked();
  });

  it('«Lotti usati» su una preparazione apre la tracciabilità, non l\'anteprima', async () => {
    preparations = [preparation];
    renderPage();
    fireEvent.click(await screen.findByRole('link', { name: 'Lotti usati: L20260310-01' }));
    expect(screen.getByTestId('url')).toHaveTextContent('/traceability?preparation=42');
    expect(http.get).not.toHaveBeenCalledWith('/preparations/42');
  });
});
