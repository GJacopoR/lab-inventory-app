// D69: pagina Tracciabilità e correzione dei lotti. Pagina e repository sono quelli veri: si simulano il
// client HTTP e Dexie. Con BrowserRouter, perché contano l'URL e il tasto Indietro.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';

const caps = vi.hoisted(() => ({ current: {} as Record<string, boolean> }));
vi.mock('../auth/AuthContext', () => ({ useCapabilities: () => caps.current }));
vi.mock('../api/client', () => ({ default: { get: vi.fn(), put: vi.fn() } }));
vi.mock('../repositories/db', async () => {
  const { createFakeDb } = await import('../test/fakeDexie');
  return { db: createFakeDb(['cache_products', 'cache_suppliers', 'cache_lots']) };
});

import apiClient from '../api/client';
import fixture from '../test/fixtures/backendPreparation.json';
import { settled } from '../test/settled';
import Traceability from './Traceability';

const http = { get: vi.mocked(apiClient.get), put: vi.mocked(apiClient.put) };
const httpError = (status: number, detail?: unknown) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { detail } } });

const OPERATORE = { canRead: true, canCreate: true, canEdit: true, canDelete: false };
const LETTURA = { canRead: true, canCreate: false, canEdit: false, canDelete: false };

const foundLot = (extra: object = {}) => ({
  lot_id: 7, lot_number: 'F1-bis', product_id: 11, product_name: 'Farina 00', supplier_names: ['Molino Rossi'],
  expiry_date: null, no_expiry: true, load_voided: false, recorded_lot_number: null, ...extra,
});
const traced = (id: number, extra: object = {}) => ({
  id, recipe_id: 3, recipe_name: 'Pane', lot_code: `L20261228-0${id}`, produced_at: '2026-12-28', expires_at: '2026-12-31',
  produced_quantity: 1.5, produced_unit: 'kg', operator_name: 'anna', voided_at: null, imported: false, ...extra,
});
const load = (extra: object = {}) => ({
  movement_id: 5, created_at: '2026-12-27T09:10:00Z', quantity: 5, document_id: 4, document_name: 'ddt.pdf', created_by_name: 'anna',
  supplier_name: 'Molino Rossi',
  voided_at: null, voided_by_name: null, void_reason: null, ...extra,
});
const lotTrace = (extra: object = {}) => ({
  lot: { ...foundLot(), expired: false, stock: 3.5, unit: 'kg' },
  loads: [load()], preparations: [], preparations_total: 0,
  possible_since: '2026-12-27', possible_preparations: [], possible_preparations_total: 0,
  removed_from: [], removed_from_total: 0, unloads: [], unloads_total: 0, ...extra,
});
const unload = (movement_id: number, extra: object = {}) => ({
  movement_id, created_at: '2026-12-28T09:10:00Z', quantity: 6, note: null, created_by_name: 'anna', ...extra,
});
const usedLot = (product_id: number, lot_id: number, lot_number: string, extra: object = {}) => ({
  product_id, product_name: 'x', lot_id, lot_number, recorded_lot_number: lot_number, supplier_names: ['Molino Rossi'],
  expiry_date: null, no_expiry: true, expired_when_used: false, load_voided: false, added_by_name: 'anna',
  added_at: '2026-12-28T09:00:00Z', ...extra,
});
/** Preparazione 42 con farina (11), latte (12) e sale (13). */
const preparation = (ingredient_lots: object[], extra: object = {}) => ({
  ...fixture, ingredient_lots, lots_editable: true, imported: false, ...extra,
});

/** Risposte del "server" per indirizzo: un valore, o una funzione che riceve i parametri. */
let answers: Record<string, unknown>;

beforeEach(() => {
  caps.current = OPERATORE;
  answers = {};
  http.get.mockReset().mockImplementation(async (url: string, config?: any) => {
    const found = answers[url];
    if (found === undefined) throw httpError(404, 'Non trovato');
    return { data: structuredClone(typeof found === 'function' ? await found(config?.params) : found) } as never;
  });
  http.put.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const open = (search = '') => {
  window.history.pushState({}, '', `/traceability${search}`);
  render(
    <BrowserRouter>
      <Routes>
        <Route path="/traceability" element={<Traceability />} />
        <Route path="*" element={<p>Altra pagina</p>} />
      </Routes>
    </BrowserRouter>,
  );
};
const field = () => screen.getByLabelText('Numero di lotto');
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const searches = () => http.get.mock.calls.filter((c) => c[0] === '/traceability/search').map((c) => (c[1] as any).params.q);
const region = (name: string) => within(screen.getByRole('region', { name }));

describe('Ricerca per numero di lotto', () => {
  const nothing = { lots: [], more_lots: false, preparations: [], more_preparations: false };

  it('da 2 caratteri, 300 ms dopo l\'ultimo tasto, senza spazi ai bordi; la ricerca resta nell\'indirizzo', async () => {
    vi.useFakeTimers();
    answers['/traceability/search'] = nothing;
    open();
    type('F');
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(searches()).toEqual([]);
    type('F1');
    await act(() => vi.advanceTimersByTimeAsync(200));
    type(' F12 ');
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(searches()).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(searches()).toEqual(['F12']);
    expect(window.location.search).toBe('?q=F12');
    expect(field()).toHaveValue(' F12 ');
    expect(screen.getByRole('status')).toHaveTextContent('Nessun lotto e nessuna etichetta con «F12» nel numero.');
  });

  it('niente trovato: non vuol dire mai arrivata, che cosa provare e dove guardare', async () => {
    answers['/traceability/search'] = nothing;
    open('?q=F12');
    const help = await screen.findByTestId('not-found-help');
    expect(help).toHaveTextContent('Non vuol dire che la merce non sia mai arrivata. Prova con una parte del numero.');
    expect(help).toHaveTextContent('la merce caricata senza lotto e i numeri corretti prima di usare il lotto in una preparazione');
    expect(within(help).getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(['/movements', '/documents']);
    cleanup();
    // Vale anche se per caso il numero è dentro quello di un'etichetta.
    answers['/traceability/search'] = { ...nothing, preparations: [traced(1)] };
    open('?q=F12');
    const label = await screen.findByTestId('traced-preparation');
    expect(label.compareDocumentPosition(screen.getByTestId('not-found-help')), 'sotto l\'etichetta').toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    cleanup();
    answers['/traceability/search'] = { ...nothing, lots: [foundLot()] };
    open('?q=F12');
    await screen.findByTestId('found-lot');
    expect(screen.queryByTestId('not-found-help')).toBeNull();
  });

  it('solo trattini e barre, o una lettera sola con un trattino: troppo corto, non si cerca', async () => {
    for (const q of ['--', ' - / . _ ', 'F-']) {
      open(`?q=${encodeURIComponent(q)}`);
      expect(screen.queryByRole('status')).toBeNull();
      cleanup();
    }
    expect(http.get).not.toHaveBeenCalled();
  });

  it('due gruppi, numero di prima della correzione, carico annullato, preparazione annullata, altri risultati', async () => {
    answers['/traceability/search'] = {
      lots: [foundLot({ recorded_lot_number: 'F1', supplier_names: ['Molino Rossi', 'Molino Bianchi'] }), foundLot({ lot_id: 8, lot_number: 'F1-X', supplier_names: [], load_voided: true, no_expiry: false })],
      more_lots: true,
      preparations: [traced(1), traced(2, { voided_at: '2026-12-29T08:00:00Z' })],
      more_preparations: false,
    };
    open('?q=F1');
    expect(field()).toHaveValue('F1');
    const lots = await screen.findAllByTestId('found-lot');
    expect(lots.map((l) => l.textContent)).toEqual([
      'F1-bisregistrato come F1Farina 00Molino Rossi, Molino Bianchi · Senza scadenza',
      'F1-XFarina 00Fornitore non indicato · Scadenza non indicataCarico annullato',
    ]);
    expect(lots[0]).toHaveAttribute('href', '/traceability?q=F1&lot=7');
    expect(region('Lotti della merce').getByText(/Ce ne sono altri/)).toBeInTheDocument();
    const labels = region('Etichette').getAllByTestId('traced-preparation');
    expect(labels.map((l) => l.textContent)).toEqual([
      'PaneEtichetta L20261228-01Prodotta il 28/12/2026 · 1,5 kg',
      'PaneEtichetta L20261228-02Prodotta il 28/12/2026 · 1,5 kgAnnullata',
    ]);
    expect(labels[0]).toHaveAttribute('href', '/traceability?q=F1&preparation=1');
    expect(region('Etichette').queryByText(/Ce ne sono altri/)).toBeNull();
  });

  it('conta l\'ultima ricerca: una risposta in ritardo non copre quella nuova', async () => {
    let late: (value: unknown) => void = () => undefined;
    answers['/traceability/search'] = ({ q }: { q: string }) =>
      q === 'AA'
        ? new Promise((resolve) => { late = resolve; })
        : { ...nothing, lots: [foundLot({ lot_number: 'BB-1' })] };
    open('?q=AA');
    await waitFor(() => expect(searches()).toEqual(['AA']));
    type('BB');
    expect(await screen.findByText('BB-1')).toBeInTheDocument();
    await act(async () => late({ ...nothing, lots: [foundLot({ lot_number: 'AA-1' })] }));
    expect(screen.queryByText('AA-1')).toBeNull();
    expect(screen.getByText('BB-1')).toBeInTheDocument();
  });

  it('server che non risponde: si dice e «Riprova» cerca di nuovo', async () => {
    answers['/traceability/search'] = () => Promise.reject(new Error('Network Error'));
    open('?q=F1');
    expect(await screen.findByRole('alert')).toHaveTextContent('Ricerca non riuscita: il server non risponde.');
    answers['/traceability/search'] = { ...nothing, lots: [foundLot()] };
    click('Riprova');
    expect(await screen.findByTestId('found-lot')).toBeInTheDocument();
  });

  it('Indietro riporta ai risultati e alla ricerca di prima; cercare da un lotto aperto lascia il lotto', async () => {
    answers['/traceability/search'] = ({ q }: { q: string }) => ({ ...nothing, lots: [foundLot({ lot_number: `${q}-1` })] });
    answers['/traceability/lots/7'] = lotTrace();
    open('?q=F1');
    fireEvent.click(await screen.findByTestId('found-lot'));
    expect(await screen.findByTestId('lot-trace')).toBeInTheDocument();
    expect(window.location.search).toBe('?q=F1&lot=7');
    click('← Indietro');
    expect(await screen.findByText('F1-1')).toBeInTheDocument();
    expect(window.location.search).toBe('?q=F1');

    fireEvent.click(screen.getByTestId('found-lot'));
    await screen.findByTestId('lot-trace');
    type('ZZ');
    expect(await screen.findByText('ZZ-1')).toBeInTheDocument();
    act(() => window.history.back());
    expect(await screen.findByTestId('lot-trace')).toBeInTheDocument();
    expect(field()).toHaveValue('F1');
    // Stesso testo e Invio: di nuovo i risultati.
    fireEvent.submit(screen.getByRole('search'));
    expect(await screen.findByText('F1-1')).toBeInTheDocument();
  });

  it('un risultato aperto subito dopo aver scritto resta aperto: la ricerca in attesa si lascia perdere', async () => {
    answers['/traceability/search'] = { ...nothing, lots: [foundLot()] };
    answers['/traceability/lots/7'] = lotTrace();
    open('?q=F1');
    await screen.findByTestId('found-lot');
    vi.useFakeTimers();
    type('F10');
    await act(() => vi.advanceTimersByTimeAsync(200));
    fireEvent.click(screen.getByTestId('found-lot'));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(window.location.search).toBe('?q=F1&lot=7');
    expect(screen.getByTestId('lot-trace')).toBeInTheDocument();
    expect(field()).toHaveValue('F1');
    expect(searches()).toEqual(['F1']);
    // Dal lotto aperto si cerca come sempre.
    type('F10');
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(window.location.search).toBe('?q=F10');
  });

  it('senza canRead: solo un avviso, nessuna lettura', () => {
    caps.current = {};
    open('?q=F1');
    expect(screen.getByRole('alert')).toHaveTextContent('Non hai i permessi');
    expect(http.get).not.toHaveBeenCalled();
  });
});

describe('Un lotto', () => {
  it('dati, carichi con quelli annullati, preparazioni che lo indicano', async () => {
    answers['/traceability/lots/7'] = lotTrace({
      lot: {
        ...foundLot({ expiry_date: '2026-12-20T00:00:00Z', no_expiry: false, supplier_names: ['Molino Rossi', 'Molino Bianchi'] }),
        expired: true, stock: 3.5, unit: 'kg',
      },
      loads: [
        load({ movement_id: 6, document_id: null, document_name: null, created_by_name: null, quantity: 0.125, supplier_name: 'Molino Bianchi' }),
        load({ movement_id: 4, supplier_name: null }),
        load({ voided_at: '2026-12-28T08:00:00Z', voided_by_name: 'luca', void_reason: 'quantità sbagliata' }),
      ],
      preparations: [traced(1, { recorded_lot_number: 'F1' }), traced(2, { recorded_lot_number: 'F1-bis', voided_at: '2026-12-29T08:00:00Z' })],
      preparations_total: 230,
    });
    open('?lot=7');
    const lot = within(await screen.findByRole('region', { name: 'Lotto' }));
    expect(lot.getByRole('heading')).toHaveTextContent('Lotto F1-bis');
    expect(lot.getByText('Scaduto il 20/12/2026')).toHaveClass('text-amber-700');
    expect(lot.getByText('3,5 kg')).toBeInTheDocument();
    expect(lot.getByText('Fornitori').nextElementSibling).toHaveTextContent('Molino Rossi, Molino Bianchi');
    expect(lot.getByRole('link', { name: 'Cerca questo numero in tutti i prodotti' })).toHaveAttribute('href', '/traceability?q=F1-bis');
    const loads = screen.getAllByTestId('lot-load').map((l) => l.textContent!);
    expect(loads[0]).toBe('Carico senza documentoMolino Bianchi27/12/2026 · 0,125 kg');
    expect(loads[1]).toBe('ddt.pdfFornitore non indicato27/12/2026 · 5 kg · registrato da anna');
    expect(loads[2]).toMatch(/^ddt\.pdfMolino Rossi27\/12\/2026 · 5 kg · registrato da annaAnnullato da luca il 28\/12\/2026 alle \d{2}:\d{2}: quantità sbagliata$/);
    const used = region('Usato in').getAllByTestId('traced-preparation').map((l) => l.textContent!);
    expect(used[0]).toContain('Lotto registrato come F1');
    expect(used[1]).not.toContain('registrato come');
    expect(used[1]).toContain('Annullata');
    expect(region('Usato in').getByText('Qui ci sono le 2 più recenti su 230.')).toBeInTheDocument();
    expect(region('Usato in').getAllByRole('link')[0]).toHaveAttribute('href', '/traceability?preparation=1');
  });

  it('carico annullato: la preparazione che lo indica è qui sopra, è il resto a essere a posto', async () => {
    answers['/traceability/lots/7'] = lotTrace({
      lot: { ...foundLot({ load_voided: true }), expired: false, stock: 0, unit: 'kg' },
      loads: [load({ voided_at: '2026-12-28T08:00:00Z', voided_by_name: 'luca', void_reason: 'numero sbagliato' })],
      preparations: [traced(1, { recorded_lot_number: 'F1-bis' })], preparations_total: 1,
    });
    open('?lot=7');
    await screen.findByTestId('lot-trace');
    expect(region('Lotto').getByText('Carico annullato: la merce non risulta arrivata.')).toBeInTheDocument();
    expect(screen.getByTestId('trace-limits')).toHaveTextContent(
      "Dal 27/12/2026, giorno del primo carico, nessun'altra preparazione con Farina 00 è senza lotto o ne indica uno che non risulta arrivato.");
  });

  it.each([
    [1, 3, 'Altre 3 preparazioni con Farina 00 potrebbero averlo usato'],
    [0, 3, '3 preparazioni con Farina 00 potrebbero averlo usato'],
    [1, 1, "Un'altra preparazione con Farina 00 potrebbe averlo usato"],
    [0, 1, 'Una preparazione con Farina 00 potrebbe averlo usato'],
  ])('%i preparazioni lo indicano e %i forse: avviso in alto ed elenco', async (used, possible, warning) => {
    answers['/traceability/lots/7'] = lotTrace({
      preparations: used ? [traced(1, { recorded_lot_number: 'F1-bis' })] : [], preparations_total: used,
      possible_preparations: Array.from({ length: possible }, (_, n) => traced(n + 2)), possible_preparations_total: possible,
    });
    open('?lot=7');
    expect(await screen.findByTestId('possible-warning')).toHaveTextContent(
      `${warning}: il lotto non è indicato, o uno di quelli indicati non risulta arrivato. L'elenco è in fondo alla pagina.`);
    expect(screen.queryByTestId('removed-warning')).toBeNull();
    const data = region('Lotto').getByText('Giacenza');
    expect(screen.getByTestId('possible-warning').compareDocumentPosition(data), 'prima dei dati').toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(region('Potrebbero averlo usato').getAllByTestId('traced-preparation')).toHaveLength(possible);
    expect(region('Potrebbero averlo usato').getByText(/^Non hanno il lotto di Farina 00, oppure ne indicano uno con il carico annullato/))
      .toHaveTextContent(/Aprile e controlla: se ricordi quello giusto, indicalo\. Se era giusto quello che c'è, toglilo, salva e indicalo di nuovo\.$/);
    expect(screen.getByTestId('trace-limits')).toHaveTextContent(
      /^Non sono controllate le preparazioni senza lotto fatte prima del 27\/12\/2026, giorno del primo carico, quelle annullate/);
  });

  it('uscite registrate a mano: la nota dice dove è andata la merce', async () => {
    answers['/traceability/lots/7'] = lotTrace({
      unloads: [unload(9, { quantity: 0.5, note: '  ', created_by_name: null }), unload(8, { note: 'ceduti al ristorante Da Gino' })],
      unloads_total: 230,
    });
    open('?lot=7');
    await screen.findByTestId('lot-trace');
    const out = region('Uscite registrate a mano');
    expect(out.getAllByTestId('lot-unload').map((l) => l.textContent)).toEqual([
      'Senza nota28/12/2026 · 0,5 kg',
      'ceduti al ristorante Da Gino28/12/2026 · 6 kg · registrato da anna',
    ]);
    expect(out.getByText('Qui ci sono le 2 più recenti su 230.')).toBeInTheDocument();
  });

  it.each([
    [1, 'Una preparazione indicava questo lotto, poi è stato tolto con una correzione: controllala più sotto.'],
    [2, '2 preparazioni indicavano questo lotto, poi è stato tolto con una correzione: controllale più sotto.'],
  ])('tolto con una correzione da %i preparazioni: avviso in alto, chi e quando', async (total, warning) => {
    const rows = [
      traced(1, { recorded_lot_number: 'F1', removed_by_name: 'luca', removed_at: '2026-12-29T08:00:00Z' }),
      traced(2, { recorded_lot_number: 'F1-bis', removed_by_name: null, removed_at: '2026-12-29T08:00:00Z' }),
    ];
    answers['/traceability/lots/7'] = lotTrace({ removed_from: rows.slice(0, total), removed_from_total: total });
    open('?lot=7');
    expect(await screen.findByTestId('removed-warning')).toHaveTextContent(warning);
    expect(screen.queryByTestId('possible-warning')).toBeNull();
    const removed = region('Tolto con una correzione').getAllByTestId('traced-preparation');
    expect(removed.map((l) => l.textContent)).toEqual([
      'PaneEtichetta L20261228-01Prodotta il 28/12/2026 · 1,5 kgLotto registrato come F1Tolto da luca il 29/12/2026',
      'PaneEtichetta L20261228-02Prodotta il 28/12/2026 · 1,5 kgTolto il 29/12/2026',
    ].slice(0, total));
    expect(removed[0]).toHaveAttribute('href', '/traceability?preparation=1');
  });

  it('dal lotto si cerca lo stesso numero negli altri prodotti; non se è troppo corto per cercare', async () => {
    answers['/traceability/search'] = { lots: [foundLot(), foundLot({ lot_id: 8, product_name: 'Semola' })], more_lots: false, preparations: [], more_preparations: false };
    answers['/traceability/lots/7'] = lotTrace();
    open('?lot=7');
    fireEvent.click(await screen.findByRole('link', { name: 'Cerca questo numero in tutti i prodotti' }));
    expect(await screen.findAllByTestId('found-lot')).toHaveLength(2);
    expect(field()).toHaveValue('F1-bis');
    cleanup();
    answers['/traceability/lots/7'] = lotTrace({ lot: { ...foundLot({ lot_number: '1-' }), expired: false, stock: 1, unit: 'kg' } });
    open('?lot=7');
    await screen.findByTestId('lot-trace');
    expect(screen.queryByRole('link', { name: 'Cerca questo numero in tutti i prodotti' })).toBeNull();
  });

  it('elenchi vuoti: dice che cosa è stato controllato, mai che il lotto non è stato usato', async () => {
    answers['/traceability/lots/7'] = lotTrace();
    open('?lot=7');
    await screen.findByTestId('lot-trace');
    expect(screen.queryByTestId('possible-warning')).toBeNull();
    expect(region('Usato in').getByText('Nessuna preparazione indica questo lotto.')).toBeInTheDocument();
    expect(screen.getByTestId('trace-limits')).toHaveTextContent(
      'Dal 27/12/2026, giorno del primo carico, nessuna preparazione con Farina 00 è senza lotto o ne indica uno che non risulta arrivato. ' +
      'Non sono controllate le preparazioni senza lotto fatte prima di quel giorno, quelle annullate e quelle del vecchio archivio: se non ' +
      'indicano questo lotto, qui non compaiono. Se la stessa merce è registrata anche con un altro prodotto, cerca anche lì.',
    );
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Lotto', 'Arrivato con', 'Usato in']);
    expect(document.body.textContent).not.toMatch(/non è stato usato|mai usato/i);
  });

  it('lotto senza carichi: si parte dal giorno in cui è stato scritto', async () => {
    answers['/traceability/lots/7'] = lotTrace({ loads: [] });
    open('?lot=7');
    await screen.findByTestId('lot-trace');
    expect(region('Lotto').getByText("Nessun carico registrato nell'app.")).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Arrivato con' })).toBeNull();
    expect(screen.getByTestId('trace-limits')).toHaveTextContent("Dal 27/12/2026, giorno in cui il lotto è stato scritto nell'app,");
  });

  it('lotto che non esiste: messaggio del server', async () => {
    open('?lot=99');
    expect(await screen.findByRole('alert')).toHaveTextContent('Non trovato');
  });
});

describe('Una preparazione', () => {
  const show = async (data: object) => {
    answers['/preparations/42'] = data;
    open('?preparation=42');
    await screen.findByTestId('preparation-lots');
  };
  const ingredients = () => screen.getAllByTestId('traced-ingredient').map((i) => i.textContent!.replace(/\s+/g, ' ').trim());

  it('ogni ingrediente con i suoi lotti o «Lotto non indicato»; i lotti portano alla loro pagina', async () => {
    await show(preparation([
      usedLot(11, 7, 'F1-bis', { recorded_lot_number: 'F1', expiry_date: '2026-03-01T00:00:00Z', no_expiry: false, expired_when_used: true }),
      usedLot(11, 8, 'F2', { supplier_names: [], load_voided: true }),
      usedLot(12, 9, 'M1', { supplier_names: ['Latteria', 'Caseificio'], added_by_name: null }),
    ], {
      removed_lots: [
        { product_id: 11, lot_id: 20, lot_number: 'F9-bis', recorded_lot_number: 'F9', removed_by_name: 'luca', removed_at: '2026-12-29T09:00:00Z' },
        { product_id: 13, lot_id: 21, lot_number: 'S1', recorded_lot_number: 'S1', removed_by_name: null, removed_at: '2026-12-29T09:00:00Z' },
      ],
    }));
    expect(screen.getByRole('heading', { name: 'Etichetta L20260310-01' })).toBeInTheDocument();
    for (const text of ['Pane al latte', '10/03/2026', '5 kg', 'operatore@example.it']) expect(screen.getByText(text)).toBeInTheDocument();
    expect(ingredients()).toEqual([
      'Farina 00F1-bis registrato come F1 Molino Rossi · Scadenza 01/03/2026 Era già scaduto il giorno della produzione ' +
        'Indicato da anna il 28/12/2026' +
        'F2 Fornitore non indicato · Senza scadenza Carico annullato: quel giorno non risultava arrivato Indicato da anna il 28/12/2026' +
        'Tolto: F9-bis (registrato come F9), da luca il 29/12/2026',
      'Latte interoM1 Latteria, Caseificio · Senza scadenza Indicato il 28/12/2026',
      'Sale finoLotto non indicatoTolto: S1, il 29/12/2026',
    ]);
    expect(screen.getAllByTestId('removed-lot')[0]).toHaveAttribute('href', '/traceability?lot=20');
    expect(screen.getAllByRole('link')[0]).toHaveAttribute('href', '/traceability?lot=7');
  });

  it('«Correggi lotti» solo con canEdit e se il server lo permette', async () => {
    await show(preparation([]));
    expect(screen.getByRole('button', { name: 'Correggi lotti' })).toBeInTheDocument();
    cleanup();
    caps.current = LETTURA;
    await show(preparation([]));
    expect(screen.queryByRole('button', { name: 'Correggi lotti' })).toBeNull();
    cleanup();
    caps.current = OPERATORE;
    await show(preparation([], { lots_editable: false, voided_at: '2026-03-11T08:00:00Z', voided_by_name: 'anna', void_reason: 'bruciato' }));
    expect(screen.queryByRole('button', { name: 'Correggi lotti' })).toBeNull();
    expect(screen.getByText(/da anna il 11\/03\/2026 alle \d{2}:\d{2}: bruciato/)).toHaveTextContent('Annullata');
  });

  it('dal vecchio archivio: lo dice, senza elencare ingredienti «senza lotto»', async () => {
    await show(preparation([], { lots_editable: false, imported: true }));
    expect(screen.getByText(/viene dal vecchio archivio, che non registrava i lotti/)).toBeInTheDocument();
    expect(screen.queryByText('Lotto non indicato')).toBeNull();
  });

  it('server di una versione precedente, senza i lotti: non si scrive «non indicato»', async () => {
    await show(fixture);
    expect(screen.getByText(/Il server non ha mandato i lotti/)).toBeInTheDocument();
    expect(screen.queryByText('Lotto non indicato')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Correggi lotti' })).toBeNull();
  });
});

describe('Correzione dei lotti', () => {
  const usable = (product_id: number, ...lots: [number, string][]) => ({
    product_id,
    lots: lots.map(([lot_id, lot_number]) => ({ lot_id, lot_number, supplier_name: null, expiry_date: null, no_expiry: true, expired: false, stock: 5, unit: 'kg' })),
  });
  const box = (name: RegExp) => screen.getByRole('checkbox', { name });
  const save = () => fireEvent.submit(screen.getByTestId('correct-lots'));

  /** Farina con F1 (senza più giacenza) registrato; il sale non è più nella ricetta di oggi. */
  const start = async () => {
    answers['/preparations/42'] = preparation([usedLot(11, 7, 'F1')]);
    answers['/recipes/7/usable-lots'] = [usable(11, [8, 'F2']), usable(12, [9, 'M1'])];
    answers['/lots'] = [{ id: 10, product_id: 13, supplier_id: null, quantity: 5, expiry_date: null, no_expiry: true, lot_number: 'S1' }];
    open('?preparation=42');
    fireEvent.click(await screen.findByRole('button', { name: 'Correggi lotti' }));
    // Secondo tocco di un doppio tocco: il lotto registrato, già sotto il dito, non perde la spunta.
    expect(box(/^F1/).closest('.pointer-events-none')).not.toBeNull();
    await screen.findByRole('checkbox', { name: /^S1/ });
    await settled();
  };

  it('parte dai lotti registrati, anche senza giacenza; ingrediente tolto dalla ricetta: i suoi lotti recenti', async () => {
    await start();
    expect(box(/^F1/)).toBeChecked();
    for (const other of [/^F2/, /^M1/, /^S1/]) expect(box(other)).not.toBeChecked();
    expect(http.get).toHaveBeenCalledWith('/lots', { params: { product_id: 13, usable: 'true', order: 'newest', limit: 20 } });
    expect(screen.queryByText('Nessun lotto con giacenza.')).toBeNull();
    // Senza modifiche non chiede e non scrive.
    save();
    expect(screen.queryByTestId('correct-lots')).toBeNull();
    expect(http.put).not.toHaveBeenCalled();
  });

  it('salva l\'insieme nuovo con i lotti che si avevano davanti; la pagina si aggiorna', async () => {
    http.put.mockResolvedValue({ data: preparation([usedLot(11, 8, 'F2'), usedLot(12, 9, 'M1')]) } as never);
    await start();
    fireEvent.click(box(/^F1/));
    fireEvent.click(box(/^F2/));
    fireEvent.click(box(/^M1/));
    save();
    await waitFor(() => expect(screen.queryByTestId('correct-lots')).toBeNull());
    expect(http.put).toHaveBeenCalledWith('/preparations/42/lots', {
      ingredient_lots: [{ product_id: 11, lot_ids: [8] }, { product_id: 12, lot_ids: [9] }],
      seen_lot_ids: [7],
    });
    expect(screen.getAllByTestId('traced-ingredient')[1]).toHaveTextContent('M1');
  });

  it('con modifiche non salvate chiede prima di chiudere', async () => {
    await start();
    fireEvent.click(box(/^F2/));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Se chiudi adesso vanno persi.');
    await settled();
    click('Continua a modificare');
    // Secondo tocco di un doppio tocco: il lotto finito sotto il dito resta com'era.
    if (!box(/^F2/).closest('.pointer-events-none')) fireEvent.click(box(/^F2/));
    expect(box(/^F2/)).toBeChecked();
    await settled();
    click('Annulla');
    await settled();
    click('Chiudi senza salvare');
    expect(screen.queryByTestId('correct-lots')).toBeNull();
    expect(http.put).not.toHaveBeenCalled();
  });

  it('corretti intanto da un altro telefono: dice che cosa c\'è adesso, la scelta resta e si salva solo di nuovo', async () => {
    http.put.mockRejectedValueOnce(httpError(409, { code: 'lots_changed', message: 'x' }));
    await start();
    fireEvent.click(box(/^F2/));
    answers['/preparations/42'] = preparation([usedLot(11, 20, 'F9'), usedLot(12, 9, 'M1')]);
    save();
    const notice = await screen.findByTestId('lots-changed');
    expect(within(notice).getAllByRole('listitem').map((i) => i.textContent)).toEqual([
      'Farina 00: F9', 'Latte intero: M1', 'Sale fino: nessun lotto',
    ]);
    expect(box(/^F1/)).toBeChecked();
    expect(box(/^F2/)).toBeChecked();
    expect(box(/^F9/)).not.toBeChecked();
    expect(box(/^M1/)).not.toBeChecked();

    http.put.mockResolvedValueOnce({ data: preparation([usedLot(11, 7, 'F1'), usedLot(11, 8, 'F2')]) } as never);
    save();
    await waitFor(() => expect(screen.queryByTestId('correct-lots')).toBeNull());
    expect(http.put).toHaveBeenLastCalledWith('/preparations/42/lots', {
      ingredient_lots: [{ product_id: 11, lot_ids: [7, 8] }], seen_lot_ids: [20, 9],
    });
  });

  it('salvataggio arrivato ma senza risposta: riprovando si chiude, senza dare la colpa ad altri', async () => {
    http.put.mockRejectedValueOnce(new Error('Network Error')).mockRejectedValueOnce(httpError(409, { code: 'lots_changed', message: 'x' }));
    await start();
    fireEvent.click(box(/^F2/));
    save();
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossibile salvare i lotti: il server non risponde.');
    expect(box(/^F2/)).toBeChecked();
    answers['/preparations/42'] = preparation([usedLot(11, 7, 'F1'), usedLot(11, 8, 'F2')]);
    save();
    await waitFor(() => expect(screen.queryByTestId('correct-lots')).toBeNull());
    expect(screen.getAllByTestId('traced-ingredient')[0]).toHaveTextContent('F2');
  });

  it('lotto rifiutato: messaggio, lotto segnato, lotti riletti', async () => {
    http.put.mockRejectedValueOnce(httpError(409, { code: 'lot_load_voided', message: 'Carico annullato: lotto F2.', lot_ids: [8] }));
    await start();
    fireEvent.click(box(/^F2/));
    answers['/recipes/7/usable-lots'] = [usable(11, [21, 'F3']), usable(12)];
    save();
    expect(await screen.findByText('Carico annullato: lotto F2.')).toBeInTheDocument();
    expect(await screen.findByRole('checkbox', { name: /^F3/ })).not.toBeChecked();
    expect(screen.getByText('Questo lotto non si può usare: togli la spunta.').closest('label')).toHaveTextContent(/^F2/);
  });
});
