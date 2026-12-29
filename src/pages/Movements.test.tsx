// D52: elenco dei movimenti dal più recente, schede su telefono, errori dentro la finestra,
// modulo vuoto a ogni apertura e nessun movimento doppio.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../auth/AuthContext', () => ({
  useCapabilities: vi.fn(() => ({ canRead: true, canCreate: true, canEdit: true, canDelete: false })),
}));
vi.mock('../repositories/movementRepository', () => ({
  createMovementBackend: vi.fn(),
  voidMovementBackend: vi.fn(),
  getStockFromBackend: vi.fn(),
  listMovementsFromBackend: vi.fn(),
}));
vi.mock('../repositories/productRepository', () => ({
  listProductsFromBackend: vi.fn(async () => [{ id: 7, name: 'Farina 00', defaultUnit: 'kg' }]),
  getProductFromBackend: vi.fn(async (id: number) => ({ id, name: `Prodotto ${id}`, defaultUnit: 'kg' })),
}));
vi.mock('../repositories/supplierRepository', () => ({
  listSuppliersFromBackend: vi.fn(async () => [{ id: 4, name: 'Molino Rossi' }]),
  getSupplierFromBackend: vi.fn(),
}));
vi.mock('../repositories/lotRepository', () => ({
  listLotsFromBackend: vi.fn(async () => [
    { id: 9, product_id: 7, quantity: 1, lot_number: 'L-SCADUTO', expiry_date: '2020-01-31T00:00:00Z' },
    { id: 10, product_id: 7, quantity: 1, lot_number: 'L-BUONO', expiry_date: '2999-01-31T00:00:00Z' },
  ]),
  getLotFromBackend: vi.fn(),
}));

import { useCapabilities } from '../auth/AuthContext';
import * as repo from '../repositories/movementRepository';
import * as products from '../repositories/productRepository';
import type { MovementListItem } from '../models';
import { MovementsPage } from './Movements';

const list = vi.mocked(repo.listMovementsFromBackend);
const create = vi.mocked(repo.createMovementBackend);
const voidMovement = vi.mocked(repo.voidMovementBackend);

const mov = (id: number, extra: Partial<MovementListItem> = {}): MovementListItem => ({
  id, product_id: 7, type: 'IN', quantity: 1, created_at: '2026-12-24T09:05:00Z',
  product_name: 'Farina 00', product_unit: 'kg', ...extra,
});
/** Pagina piena (50 righe) dal più recente: id da `from` in giù. */
const fullPage = (from: number) => Array.from({ length: 50 }, (_, i) => mov(from - i));
const httpError = (status: number, detail: unknown) =>
  Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data: { detail } } });

function setWidth(wide: boolean) {
  window.matchMedia = vi.fn(() => ({
    matches: wide, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) as never;
}

beforeEach(() => {
  setWidth(false);
  list.mockReset().mockResolvedValue([mov(1)]);
  create.mockReset().mockResolvedValue({ id: 99, product_id: 7, type: 'IN', quantity: 1 });
  vi.mocked(repo.getStockFromBackend).mockReset().mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'onLine'); // torna il valore di jsdom (in rete)
  delete (window as { matchMedia?: unknown }).matchMedia;
});

const setOnline = (value: boolean) =>
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });

const renderPage = (url = '/movements') =>
  render(<MemoryRouter initialEntries={[url]}><MovementsPage /></MemoryRouter>);

/** Il modulo "Nuovo movimento": quello che contiene il campo della quantità. */
const form = () => screen.getByLabelText('Quantità *').closest('form')!;

async function pick(label: string, option: RegExp) {
  fireEvent.focus(within(form()).getByLabelText(label));
  fireEvent.click(await within(form()).findByRole('button', { name: option }));
}
async function openCreate() {
  fireEvent.click(await screen.findByRole('button', { name: '+ Nuovo movimento' }));
}
async function fillOut() {
  await openCreate();
  await pick('Prodotto del movimento', /Farina 00/);
  fireEvent.change(within(form()).getByDisplayValue('Entrata (IN)'), { target: { value: 'OUT' } });
  fireEvent.change(screen.getByLabelText('Quantità *'), { target: { value: '2.125' } });
}

describe('Movimenti: elenco', () => {
  const row = mov(12, {
    type: 'OUT', quantity: 1234.125, lot_number: 'L-77', supplier_name: 'Molino Rossi', note: 'Bolla 12',
  });
  const when = new Date('2026-12-24T09:05:00Z').toLocaleString('it-IT', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });

  it.each([['telefono: schede', false], ['da md in su: tabella', true]])('%s, con tutti i dati e una sola riga per movimento', async (_, wide) => {
    setWidth(wide);
    list.mockResolvedValue([row, mov(11)]);
    renderPage();
    const rows = await screen.findAllByTestId('movement-row');
    expect(rows).toHaveLength(2);
    for (const text of ['Farina 00', '-1234,125 kg', 'Uscita', when, 'L-77', 'Molino Rossi', 'Bolla 12']) {
      expect(rows[0]).toHaveTextContent(text);
    }
    expect(rows[1]).toHaveTextContent('+1 kg');
    const table = screen.queryByRole('table');
    if (wide) expect(table!.parentElement!.className).toContain('overflow-x-auto');
    else expect(table).toBeNull();
  });

  it('"Carica altri" continua dopo l\'ultima riga, senza doppioni, finché arriva una pagina corta', async () => {
    list.mockResolvedValueOnce(fullPage(100)).mockResolvedValueOnce([mov(51), mov(50), mov(49)]);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Carica altri' }));
    await waitFor(() => expect(screen.getAllByTestId('movement-row')).toHaveLength(52));
    expect(list).toHaveBeenNthCalledWith(1, expect.objectContaining({ limit: 50, before_id: undefined }));
    expect(list).toHaveBeenNthCalledWith(2, expect.objectContaining({ limit: 50, before_id: 51 }));
    expect(screen.queryByRole('button', { name: 'Carica altri' })).toBeNull();
  });

  it('server non raggiungibile: messaggio in italiano, mai "Network Error"', async () => {
    list.mockRejectedValue(new Error('Network Error'));
    vi.mocked(repo.getStockFromBackend).mockRejectedValue(new Error('Network Error'));
    renderPage();
    expect(await screen.findByText(/Impossibile caricare i movimenti: il server non risponde/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Network Error');
  });

  it('cambio di filtro non riuscito: via le righe di prima e "Carica altri", "Riprova" legge il filtro nuovo', async () => {
    list.mockResolvedValueOnce(fullPage(100));
    renderPage();
    await screen.findByRole('button', { name: 'Carica altri' });
    list.mockRejectedValueOnce(new Error('Network Error'));
    fireEvent.change(screen.getByDisplayValue('Tutti'), { target: { value: 'OUT' } });
    expect(await screen.findByText(/Impossibile caricare i movimenti: il server non risponde/)).toBeInTheDocument();
    expect(screen.queryAllByTestId('movement-row')).toHaveLength(0);
    expect(screen.queryByText('Nessun movimento trovato.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Carica altri' })).toBeNull();

    list.mockResolvedValueOnce([mov(98, { type: 'OUT' })]);
    fireEvent.click(await screen.findByRole('button', { name: 'Riprova' }));
    await waitFor(() => expect(screen.getAllByTestId('movement-row')).toHaveLength(1));
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'OUT', before_id: undefined }));
    expect(screen.queryByText(/Impossibile caricare i movimenti/)).toBeNull();
  });

  it('la risposta di un filtro superato non sostituisce l\'elenco più recente', async () => {
    let answerOld: (rows: MovementListItem[]) => void = () => undefined;
    renderPage();
    await screen.findByTestId('movement-row');
    list.mockImplementationOnce(() => new Promise((resolve) => { answerOld = resolve; }));
    list.mockResolvedValueOnce([mov(30, { note: 'filtro nuovo' })]);
    const type = screen.getByDisplayValue('Tutti');
    fireEvent.change(type, { target: { value: 'IN' } });
    fireEvent.change(type, { target: { value: 'OUT' } });
    expect(await screen.findByText('filtro nuovo')).toBeInTheDocument();
    await act(async () => answerOld([mov(20, { note: 'filtro vecchio' })]));
    expect(screen.queryByText('filtro vecchio')).toBeNull();
  });
});

describe('Movimenti: nuovo movimento', () => {
  it('scarico rifiutato: errore dentro la finestra, che resta aperta con i dati scritti', async () => {
    create.mockRejectedValue(httpError(409, {
      code: 'insufficient_stock', message: 'Giacenza insufficiente per lo scarico: disponibili 1, richiesti 2.125.',
    }));
    renderPage();
    await fillOut();
    fireEvent.submit(form());
    expect(await within(form()).findByRole('alert')).toHaveTextContent('Giacenza insufficiente per lo scarico');
    expect(within(form()).getByTestId('create-product-selected')).toHaveTextContent('Farina 00');
    expect(screen.getByLabelText('Quantità *')).toHaveValue(2.125);
    expect(within(form()).getByRole('button', { name: 'Crea movimento' })).toBeEnabled();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('quantità con 3 decimali e unità del prodotto accanto', async () => {
    renderPage();
    await fillOut();
    expect(screen.getByLabelText('Quantità *')).toHaveAttribute('step', '0.001');
    expect(screen.getByTestId('create-unit')).toHaveTextContent('kg');
    expect(form().checkValidity()).toBe(true);
  });

  it.each([
    ['nessuna risposta', new Error('Network Error')],
    ['504 del proxy', httpError(504, undefined)],
    ['errore 500, possibile anche dopo la registrazione', httpError(500, undefined)],
  ])('%s: avvisa che potrebbe essere registrato e alla chiusura rilegge l\'elenco', async (_, error) => {
    create.mockRejectedValue(error);
    renderPage();
    await fillOut();
    fireEvent.submit(form());
    expect(await within(form()).findByRole('alert')).toHaveTextContent('potrebbe essere già registrato');
    fireEvent.click(within(form()).getByRole('button', { name: 'Annulla' }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it('rete persa durante il salvataggio: mai "non registrato", nemmeno toccando di nuovo il pulsante', async () => {
    create.mockImplementation(async () => {
      // Il server ha registrato; il telefono esce dalla rete prima della risposta.
      setOnline(false);
      throw new Error('Network Error');
    });
    renderPage();
    await fillOut();
    fireEvent.submit(form());
    expect(await within(form()).findByRole('alert')).toHaveTextContent('potrebbe essere già registrato');
    expect(form()).not.toHaveTextContent('non registrato');
    fireEvent.submit(form());
    await waitFor(() => expect(within(form()).getByRole('alert')).toHaveTextContent('Il telefono non è in rete.'));
    expect(within(form()).getByRole('alert')).toHaveTextContent('potrebbe essere già registrato');
    expect(form()).not.toHaveTextContent('non registrato');
    expect(create).toHaveBeenCalledTimes(1);
    fireEvent.click(within(form()).getByRole('button', { name: 'Annulla' }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it('telefono già fuori rete: la richiesta non parte e il messaggio dice "non registrato"', async () => {
    renderPage();
    await fillOut();
    setOnline(false);
    fireEvent.submit(form());
    expect(await within(form()).findByRole('alert')).toHaveTextContent('movimento non registrato');
    expect(create).not.toHaveBeenCalled();
    setOnline(true);
    fireEvent.submit(form());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });

  it('esito incerto con un filtro che nasconderebbe il movimento: alla chiusura il filtro viene tolto', async () => {
    create.mockRejectedValue(new Error('Network Error'));
    renderPage('/movements?product_id=3');
    await fillOut();
    fireEvent.submit(form());
    await within(form()).findByRole('alert');
    fireEvent.click(within(form()).getByRole('button', { name: 'Annulla' }));
    expect(await screen.findByText(/Ho tolto i filtri: se il movimento è stato registrato/)).toBeInTheDocument();
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ product_id: undefined })));
  });

  it('doppio tocco: un solo movimento; durante il salvataggio la finestra non si chiude', async () => {
    let answer: (m: { id: number; product_id: number; type: string; quantity: number }) => void = () => undefined;
    create.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    renderPage();
    await fillOut();
    const target = form();
    act(() => {
      // Due invii nello stesso istante: il secondo arriva prima che il pulsante sia disabilitato.
      fireEvent.submit(target);
      fireEvent.submit(target);
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(within(form()).getByRole('button', { name: 'Salvataggio…' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(form()).toBeInTheDocument();
    await act(async () => answer({ id: 99, product_id: 7, type: 'OUT', quantity: 2.125 }));
    expect(screen.queryByLabelText('Quantità *')).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('dopo il salvataggio il movimento nuovo è in cima e il modulo riparte vuoto', async () => {
    renderPage();
    await fillOut();
    await pick('Lotto del movimento', /L-BUONO/);
    await pick('Fornitore del movimento', /Molino Rossi/);
    list.mockResolvedValue([mov(99, { type: 'OUT', quantity: 2.125 }), mov(1)]);
    fireEvent.submit(form());
    await waitFor(() => expect(screen.getAllByTestId('movement-row')[0]).toHaveTextContent('-2,125 kg'));
    expect(create).toHaveBeenCalledWith({
      product_id: 7, lot_id: 10, supplier_id: 4, type: 'OUT', quantity: 2.125, unit: 'kg', note: undefined,
    });

    await openCreate();
    for (const testId of ['create-product-selected', 'create-lot-selected', 'create-supplier-selected', 'create-unit']) {
      expect(within(form()).queryByTestId(testId), testId).toBeNull();
    }
    expect(screen.getByLabelText('Quantità *')).toHaveValue(null);
    expect(within(form()).getByDisplayValue('Entrata (IN)')).toBeInTheDocument();
  });

  it('un filtro che nasconderebbe il movimento nuovo viene tolto', async () => {
    renderPage('/movements?product_id=3');
    await fillOut();
    fireEvent.submit(form());
    expect(await screen.findByText(/Ho tolto i filtri che lo nascondevano/)).toBeInTheDocument();
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ product_id: undefined })));
    expect(list).toHaveBeenNthCalledWith(1, expect.objectContaining({ product_id: 3 }));
  });

  it('lotto scaduto: avviso solo per lo scarico, che resta possibile', async () => {
    renderPage();
    await fillOut();
    await pick('Lotto del movimento', /L-BUONO/);
    expect(screen.queryByTestId('create-lot-expired')).toBeNull();
    fireEvent.click(within(form()).getByRole('button', { name: 'Nessun lotto' }));
    await pick('Lotto del movimento', /L-SCADUTO/);
    expect(screen.getByTestId('create-lot-expired')).toHaveTextContent(/Lotto scaduto il 31\/0?1\/2020\./);
    fireEvent.change(within(form()).getByDisplayValue('Uscita (OUT)'), { target: { value: 'IN' } });
    expect(screen.queryByTestId('create-lot-expired')).toBeNull();
    fireEvent.change(within(form()).getByDisplayValue('Entrata (IN)'), { target: { value: 'OUT' } });
    fireEvent.submit(form());
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ lot_id: 9, type: 'OUT' })));
  });

  const unitChanged = httpError(409, {
    code: 'product_unit_changed',
    message: "L'unità di questo prodotto è cambiata da kg a g mentre la finestra era aperta: controlla la quantità e salva di nuovo.",
  });

  /** Dopo il rifiuto il pulsante torna attivo con una pausa, più lunga dell'attesa normale di `waitFor`. */
  const saveEnabled = () => waitFor(
    () => expect(within(form()).getByRole('button', { name: 'Crea movimento' })).toBeEnabled(), { timeout: 3000 });

  it('unità cambiata da un altro telefono (D70): finestra aperta con i dati, unità nuova accanto, messaggio fino al nuovo salvataggio', async () => {
    create.mockRejectedValueOnce(unitChanged);
    vi.mocked(products.getProductFromBackend).mockResolvedValueOnce({ id: 7, name: 'Farina 00', defaultUnit: 'g' });
    renderPage();
    await fillOut();
    await pick('Lotto del movimento', /L-BUONO/);
    fireEvent.change(within(form()).getByPlaceholderText('Es. Ricevuta merce'), { target: { value: 'Bolla 12' } });
    fireEvent.submit(form());
    await waitFor(() => expect(screen.getByTestId('create-unit')).toHaveTextContent(/^g$/));
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ quantity: 2.125, unit: 'kg' }));
    expect(products.getProductFromBackend).toHaveBeenLastCalledWith(7);
    expect(within(form()).getByTestId('create-product-selected')).toHaveTextContent('Farina 00');
    expect(within(form()).getByTestId('create-lot-selected')).toHaveTextContent('L-BUONO');
    expect(within(form()).getByDisplayValue('Bolla 12')).toBeInTheDocument();
    expect(within(form()).getByDisplayValue('Uscita (OUT)')).toBeInTheDocument();
    expect(screen.getByLabelText('Quantità *')).toHaveValue(2.125); // mai convertita da sola

    fireEvent.change(screen.getByLabelText('Quantità *'), { target: { value: '2125' } });
    expect(within(form()).getByRole('alert')).toHaveTextContent('è cambiata da kg a g');
    await saveEnabled();
    fireEvent.submit(form());
    await waitFor(() => expect(screen.queryByLabelText('Quantità *')).toBeNull());
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ product_id: 7, lot_id: 10, type: 'OUT', quantity: 2125, unit: 'g', note: 'Bolla 12' }));
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("Invio premuto due volte (D70): il secondo non registra il numero vecchio nell'unità appena cambiata", async () => {
    create.mockRejectedValueOnce(unitChanged);
    vi.mocked(products.getProductFromBackend).mockResolvedValueOnce({ id: 7, name: 'Farina 00', defaultUnit: 'g' });
    renderPage();
    await fillOut();
    fireEvent.submit(form());
    await waitFor(() => expect(screen.getByTestId('create-unit')).toHaveTextContent(/^g$/));
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    fireEvent.submit(form());
    expect(create).toHaveBeenCalledTimes(1);
    expect(within(form()).getByRole('alert')).toHaveTextContent('è cambiata da kg a g');

    await saveEnabled(); // il tempo di vedere il messaggio, poi si salva
    fireEvent.submit(form());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  });

  it("mentre si rilegge l'unità (D70) il prodotto non si cambia: quella nuova non finisce accanto a un altro", async () => {
    create.mockRejectedValueOnce(unitChanged);
    let answer: (p: { id: number; name: string; defaultUnit: string }) => void = () => undefined;
    vi.mocked(products.getProductFromBackend).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    renderPage();
    await fillOut();
    fireEvent.submit(form());
    await within(form()).findByRole('alert');
    fireEvent.click(within(form()).getByRole('button', { name: 'Cambia' }));
    expect(within(form()).getByTestId('create-product-selected')).toHaveTextContent('Farina 00');
    await act(async () => answer({ id: 7, name: 'Farina 00', defaultUnit: 'g' }));
    expect(screen.getByTestId('create-unit')).toHaveTextContent(/^g$/);

    await saveEnabled(); // da qui si può scegliere un altro prodotto
    fireEvent.click(within(form()).getByRole('button', { name: 'Cambia' }));
    expect(within(form()).queryByTestId('create-product-selected')).toBeNull();
    expect(screen.queryByTestId('create-unit')).toBeNull();
  });

  it('unità cambiata ma prodotto non riletto: il messaggio resta e il server ricontrolla al salvataggio dopo', async () => {
    create.mockRejectedValue(unitChanged);
    vi.mocked(products.getProductFromBackend).mockRejectedValueOnce(new Error('Network Error'));
    renderPage();
    await fillOut();
    fireEvent.submit(form());
    await waitFor(() => expect(within(form()).getByRole('button', { name: 'Crea movimento' })).toBeEnabled());
    expect(within(form()).getByRole('alert')).toHaveTextContent('è cambiata da kg a g');
    expect(screen.getByTestId('create-unit')).toHaveTextContent('kg');
    fireEvent.submit(form());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ unit: 'kg' }));
  });

  it('un lotto scelto prima di cambiare prodotto non parte con il prodotto nuovo', async () => {
    renderPage();
    await openCreate();
    await pick('Lotto del movimento', /L-BUONO/); // senza prodotto si vedono i lotti di tutti
    await pick('Prodotto del movimento', /Farina 00/);
    expect(within(form()).queryByTestId('create-lot-selected')).toBeNull();
    await pick('Lotto del movimento', /L-BUONO/);
    vi.mocked(products.listProductsFromBackend).mockResolvedValueOnce([{ id: 8, name: 'Sale', defaultUnit: 'g' }]);
    fireEvent.click(within(form()).getByRole('button', { name: 'Cambia' }));
    await pick('Prodotto del movimento', /Sale/);
    expect(within(form()).queryByTestId('create-lot-selected')).toBeNull();
    fireEvent.change(screen.getByLabelText('Quantità *'), { target: { value: '3' } });
    fireEvent.submit(form());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({ product_id: 8, quantity: 3, unit: 'g' });
    expect(create.mock.calls[0][0].lot_id).toBeUndefined();
  });
});

describe('Movimenti: annullamento (D67)', () => {
  const asAdmin = (canDelete: boolean) =>
    vi.mocked(useCapabilities).mockReturnValue({ canRead: true, canCreate: true, canEdit: true, canDelete } as never);
  beforeEach(() => {
    asAdmin(true);
    voidMovement.mockReset();
  });
  afterEach(() => {
    asAdmin(false);
  });

  const at = '2026-12-29T13:03:00Z';
  const voided = { voided_at: at, voided_by_name: 'anna', void_reason: 'carico doppio' };
  const when = new Date(at);
  const byAnna = `da anna il ${when.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' })} alle ${
    when.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}: carico doppio`;
  const openDialog = async (index = 0) =>
    fireEvent.click((await screen.findAllByRole('button', { name: 'Annulla movimento' }))[index]);
  const confirm = (reason: string) => {
    fireEvent.change(screen.getByLabelText('Motivo *'), { target: { value: reason } });
    fireEvent.submit(screen.getByTestId('void-dialog'));
  };

  it.each([['telefono: schede', false], ['da md in su: tabella', true]])('%s: riga annullata riconoscibile, autore su ogni riga', async (_, wide) => {
    setWidth(wide);
    list.mockResolvedValue([mov(3, { ...voided, quantity: 50, created_by_name: 'luca' }), mov(2, { created_by_name: 'anna' }), mov(1)]);
    renderPage();
    const rows = await screen.findAllByTestId('movement-row');
    expect(rows[0].querySelector('s')).toHaveTextContent('+50 kg');
    expect(within(rows[0]).getByText('Annullato')).toBeInTheDocument();
    expect(within(rows[0]).getByTestId('movement-voided')).toHaveTextContent(byAnna);
    expect(rows[0]).toHaveTextContent('Registrato da luca');
    expect(within(rows[0]).queryByRole('button')).toBeNull();
    expect(rows[1]).toHaveTextContent('Registrato da anna');
    expect(rows[1].querySelector('s')).toBeNull();
    expect(within(rows[1]).queryByTestId('movement-voided')).toBeNull();
    expect(rows[2]).not.toHaveTextContent('Registrato da');
    expect(within(rows[2]).getByRole('button', { name: 'Annulla movimento' })).toBeEnabled();
  });

  it('solo chi può eliminare annulla', async () => {
    asAdmin(false);
    renderPage();
    await screen.findByTestId('movement-row');
    expect(screen.queryByRole('button', { name: 'Annulla movimento' })).toBeNull();
  });

  it('annullato: la riga cambia dov\'è, anche dopo "Carica altri", e la giacenza si rilegge', async () => {
    list.mockResolvedValueOnce(fullPage(100)).mockResolvedValueOnce([mov(50, { quantity: 8, lot_number: 'L-77' })]);
    voidMovement.mockResolvedValue(voided);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Carica altri' }));
    await waitFor(() => expect(screen.getAllByTestId('movement-row')).toHaveLength(51));
    vi.mocked(repo.getStockFromBackend).mockResolvedValue([{ product_id: 7, lot_id: null, quantity: 92, movements_count: 50, last_movement_at: null }]);

    await openDialog(50);
    const dialog = screen.getByTestId('void-dialog');
    for (const value of ['Farina 00', '+8 kg', 'L-77']) expect(dialog).toHaveTextContent(value);
    confirm('carico doppio');
    await waitFor(() => expect(screen.queryByTestId('void-dialog')).toBeNull());

    expect(voidMovement).toHaveBeenCalledWith(50, 'carico doppio');
    const rows = screen.getAllByTestId('movement-row');
    expect(rows).toHaveLength(51);
    expect(rows[50].querySelector('s')).toHaveTextContent('+8 kg');
    expect(rows[50]).toHaveTextContent('carico doppio');
    expect(list).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.getByTestId('stock-total')).toHaveTextContent(/^92/));
    expect(screen.getByText('Movimento annullato.')).toBeInTheDocument();
  });

  it('due annullamenti di fila: la risposta lenta del primo non riporta la giacenza di prima', async () => {
    const total = (quantity: number) => [{ product_id: 7, lot_id: null, quantity, movements_count: 1, last_movement_at: null }];
    const answers: ((rows: ReturnType<typeof total>) => void)[] = [];
    list.mockResolvedValue([mov(2, { quantity: 10 }), mov(1, { quantity: 10 })]);
    vi.mocked(repo.getStockFromBackend).mockResolvedValueOnce(total(20))
      .mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    voidMovement.mockResolvedValue(voided);
    renderPage();
    for (const left of [1, 0]) {
      await openDialog();
      confirm('carico doppio');
      await waitFor(() => expect(screen.queryAllByRole('button', { name: 'Annulla movimento' })).toHaveLength(left));
    }
    expect(answers).toHaveLength(2);
    await act(async () => answers[1](total(0)));
    await act(async () => answers[0](total(10)));
    expect(screen.getByTestId('stock-total')).toHaveTextContent(/^0[,.]00$/);
  });

  it('merce già usata: il rifiuto resta nella finestra; alla chiusura l\'elenco si rilegge', async () => {
    voidMovement.mockRejectedValue(httpError(409, {
      code: 'insufficient_stock', message: 'Impossibile annullare il carico: questa merce è già stata usata (ne restano 4, da togliere 10). Annulla prima gli scarichi.',
    }));
    renderPage();
    await openDialog();
    confirm('carico doppio');
    expect(await screen.findByTestId('void-error')).toHaveTextContent('questa merce è già stata usata');
    expect(screen.getByTestId('movement-row').querySelector('s')).toBeNull();
    expect(list).toHaveBeenCalledTimes(1);
    list.mockResolvedValue([mov(1, voided)]);
    fireEvent.click(screen.getByRole('button', { name: 'Non annullare' }));
    expect(await screen.findByTestId('movement-voided')).toHaveTextContent('carico doppio');
  });
});
