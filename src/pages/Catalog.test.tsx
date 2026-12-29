// D68: Catalogo. Pagina, finestre e repository sono quelli veri: si simulano il client HTTP, con un piccolo
// server in memoria, e Dexie.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

const caps = vi.hoisted(() => ({ current: {} as Record<string, boolean> }));
vi.mock('../auth/AuthContext', () => ({ useCapabilities: () => caps.current }));
vi.mock('../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
vi.mock('../repositories/db', async () => {
  const { createFakeDb } = await import('../test/fakeDexie');
  return { db: createFakeDb(['cache_products', 'cache_suppliers', 'cache_lots']) };
});

import apiClient from '../api/client';
import { settled } from '../test/settled';
import Catalog from './Catalog';

const http = { get: vi.mocked(apiClient.get), post: vi.mocked(apiClient.post), patch: vi.mocked(apiClient.patch) };
const httpError = (status: number, detail?: unknown) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { detail } } });
const duplicate = () => httpError(409, { code: 'integrity_conflict', message: 'Operazione non consentita' });

const OPERATORE = { canRead: true, canCreate: true, canEdit: true, canDelete: false };
const LETTURA = { canRead: true, canCreate: false, canEdit: false, canDelete: false };
const VERIFIED = '2026-12-20T10:00:00Z';

/** Dati sul "server", nella forma del backend. */
let products: any[];
let suppliers: any[];
let lots: any[];
let stock: any[];

const product = (id: number, name: string, extra: object = {}) => ({
  id, name, sku: null, default_unit: 'kg', default_supplier_id: null, label_name: null, allergens: [], may_contain: [],
  allergens_verified_at: VERIFIED, unit_locked: false, ...extra,
});
const lot = (id: number, lot_number: string, extra: object = {}) => ({
  id, product_id: 1, supplier_id: null, quantity: 5, expiry_date: null, no_expiry: false, lot_number, ...extra,
});
const supplierName = (id: number | null) => suppliers.find((s) => s.id === id)?.name ?? null;

/** Come il backend: ricerca nel testo, ordine per id o per nome, pagine. */
function answer(rows: any[], p: any = {}) {
  const found = rows.filter((r) => !p.search || r.name.toLowerCase().includes(String(p.search).toLowerCase()));
  if (p.order === 'name') found.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id - b.id);
  if (p.order === 'newest') found.sort((a, b) => b.id - a.id);
  return structuredClone(found.slice(p.skip ?? 0, (p.skip ?? 0) + (p.limit ?? 50)));
}

async function serverGet(url: string, config?: any): Promise<any> {
  const p = config?.params ?? {};
  if (url === '/products') {
    const rows = products.filter((x) => !p.allergens_unverified || !x.allergens_verified_at);
    return { data: answer(rows.map((x) => ({ ...x, default_supplier_name: supplierName(x.default_supplier_id) })), p) };
  }
  if (url === '/suppliers') return { data: answer(suppliers, p) };
  if (url === '/lots') {
    const rows = lots.filter((x) => x.product_id === p.product_id);
    return { data: answer(rows.map((x) => ({ ...x, supplier_name: supplierName(x.supplier_id) })), p) };
  }
  if (url === '/movements/stock') return { data: structuredClone(stock.filter((x) => x.product_id === p.product_id)) };
  const [, kind, id] = url.split('/');
  const found = (kind === 'products' ? products : suppliers).find((x) => x.id === Number(id));
  if (!found) throw httpError(404, 'Prodotto non trovato');
  return { data: structuredClone(found) };
}

beforeEach(() => {
  caps.current = OPERATORE;
  setWidth(false);
  suppliers = [{ id: 4, name: 'Molino Rossi', contact: '0123' }, { id: 5, name: 'Caseificio Verdi', contact: null }];
  products = [
    product(1, 'Farina 00', { sku: 'F00', default_supplier_id: 4, unit_locked: true, allergens: ['cereals_containing_gluten'], may_contain: ['nuts'] }),
    product(2, 'burro', { allergens: ['milk'], allergens_verified_at: null }),
    product(3, 'Acqua'),
  ];
  lots = [
    lot(10, 'L-DATA', { expiry_date: '2999-01-31T00:00:00Z', supplier_id: 4 }),
    lot(11, 'L-SENZA', { no_expiry: true }),
    lot(12, 'L-NIENTE', { quantity: 2.125 }),
  ];
  stock = [{ product_id: 1, lot_id: 10, quantity: 3.5, movements_count: 2, last_movement_at: null }];
  http.get.mockReset().mockImplementation(serverGet);
  http.post.mockReset().mockImplementation(async (url: string, body: any) => {
    const created = { id: 90, contact: null, ...body };
    if (url === '/suppliers') suppliers.push(created);
    if (url === '/products') products.push(product(90, body.name, { ...body, allergens_verified_at: null }));
    if (url.endsWith('/allergens/confirm')) {
      const target = products.find((x) => url === `/products/${x.id}/allergens/confirm`);
      target.allergens_verified_at = VERIFIED;
      return { data: structuredClone(target) } as never;
    }
    return { data: structuredClone(url === '/products' ? products.at(-1) : created) } as never;
  });
  http.patch.mockReset().mockImplementation(async (url: string, body: any) => {
    const [, kind, id] = url.split('/');
    const target = { products, suppliers, lots }[kind]!.find((x) => x.id === Number(id));
    const sent = JSON.parse(JSON.stringify(body)); // i campi undefined non partono
    if (sent.expiry_date) sent.no_expiry = false;
    if (sent.no_expiry) sent.expiry_date = null;
    Object.assign(target, sent);
    return { data: structuredClone(target) } as never;
  });
});
afterEach(() => {
  cleanup();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

function setWidth(wide: boolean) {
  window.matchMedia = vi.fn(() => ({ matches: wide, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as never;
}
const Url = () => <span data-testid="url">{useLocation().search}</span>;
const renderPage = (url = '/catalog') =>
  render(<MemoryRouter initialEntries={[url]}><Catalog /><Url /></MemoryRouter>);

const rows = () => screen.queryAllByTestId('catalog-product').map((r) => r.textContent!);
const listCalls = (url: string) => http.get.mock.calls.filter((c) => c[0] === url).map((c) => (c[1] as any)?.params);
/** Corpo dell'ultima PATCH come parte verso il server, senza i campi assenti. */
const lastPatch = () => {
  const [url, body] = http.patch.mock.calls.at(-1)!;
  return [url, JSON.parse(JSON.stringify(body))];
};
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const click = (name: string | RegExp, within_: ReturnType<typeof within> = screen) => fireEvent.click(within_.getByRole('button', { name }));
const escape = () => fireEvent.keyDown(document.body, { key: 'Escape' });

async function openProduct(name: RegExp = /Farina 00/) {
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name }));
  return within(await screen.findByTestId('product-form'));
}
async function openLot(number: string) {
  await openProduct();
  fireEvent.click(await screen.findByRole('button', { name: `Modifica lotto ${number}` }));
  return within(await screen.findByTestId('lot-form'));
}
async function pickSupplier(form: ReturnType<typeof within>, label: string, name: string) {
  const field = form.getByLabelText(label);
  fireEvent.focus(field);
  type(field, name.slice(0, 4));
  fireEvent.click(await form.findByRole('button', { name }));
}

describe('Catalogo: elenco dei prodotti', () => {
  it.each([['telefono: schede', false], ['da md in su: tabella', true]])('%s, per nome, una riga per prodotto con tutti i dati', async (_, wide) => {
    setWidth(wide);
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows().map((r) => /Acqua|burro|Farina/.exec(r)![0])).toEqual(['Acqua', 'burro', 'Farina']);
    for (const text of ['kg', 'F00', 'Molino Rossi', 'Cereali contenenti glutine']) expect(rows()[2]).toContain(text);
    expect(rows()[0]).toContain('Nessun allergene');
    expect(rows()[1]).toContain('Da verificare');
    expect(rows()[1]).not.toContain('Latte');
    const table = screen.queryByRole('table');
    if (wide) expect(table!.parentElement!.className).toContain('overflow-x-auto');
    else expect(table).toBeNull();
    expect(listCalls('/products')).toEqual([{ order: 'name', skip: 0, limit: 50 }]);
    expect(screen.queryByRole('button', { name: /elimina/i })).toBeNull();
  });

  it.each([['scheda', false], ['tabella', true]])('%s: le tracce confermate si leggono già nell\'elenco, come nella finestra', async (_, wide) => {
    setWidth(wide);
    products = [
      product(1, 'Riso', { may_contain: ['nuts', 'milk'] }),
      product(2, 'Sale', { may_contain: ['nuts'], allergens_verified_at: null }),
    ];
    const text = 'Nessun allergene. Può contenere: Frutta a guscio, Latte';
    await openProduct(/Riso/);
    expect(rows()[0]).toContain(text);
    expect(rows()[1]).toContain('Da verificare');
    expect(rows()[1]).not.toContain('Può contenere');
    expect(screen.getByTestId('product-allergens').textContent).toBe(`Allergeni: ${text}`);
  });

  it('"Carica altri" chiede la pagina dopo; dopo una modifica si rileggono tutte le pagine aperte', async () => {
    products = Array.from({ length: 60 }, (_, i) => product(i + 1, `Prodotto ${String(i + 1).padStart(2, '0')}`));
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(50));
    http.get.mockRejectedValueOnce(new Error('Network Error'));
    click('Carica altri');
    expect(await screen.findByRole('alert')).toHaveTextContent('il server non risponde');
    expect(rows()).toHaveLength(50);
    click('Carica altri');
    await waitFor(() => expect(rows()).toHaveLength(60));
    expect(listCalls('/products').at(-1)).toEqual({ order: 'name', skip: 50, limit: 50 });
    expect(screen.queryByRole('button', { name: 'Carica altri' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Prodotto 60/ }));
    const form = within(await screen.findByTestId('product-form'));
    type(form.getByLabelText('Nome'), 'Prodotto 60 bis');
    click('Salva prodotto', form);
    await waitFor(() => expect(rows().at(-1)).toContain('Prodotto 60 bis'));
    expect(rows()).toHaveLength(60);
  });

  it('ricerca: una sola richiesta quando ci si ferma; la risposta di una ricerca superata si scarta', async () => {
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(3));
    let late!: () => void;
    http.get.mockImplementation((url: string, config?: any) =>
      config?.params?.search === 'burro' ? new Promise((resolve) => { late = () => resolve(serverGet(url, config)); }) : serverGet(url, config));
    const field = screen.getByLabelText('Cerca prodotto');
    for (const text of ['b', 'bu', 'burro']) type(field, text);
    await waitFor(() => expect(late).toBeDefined());
    expect(listCalls('/products').map((p) => p.search)).toEqual([undefined, 'burro']);
    type(field, 'acq');
    await waitFor(() => expect(rows()).toHaveLength(1));
    await act(async () => late());
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain('Acqua');
    type(field, 'zzz');
    expect(await screen.findByText('Nessun prodotto trovato.')).toBeInTheDocument();
  });

  it('elenco non letto: messaggio e "Riprova" al posto delle righe', async () => {
    http.get.mockRejectedValueOnce(new Error('Network Error'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossibile caricare i prodotti: il server non risponde.');
    click('Riprova');
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('"Allergeni da verificare" filtra sul server; dopo la conferma il prodotto esce dall\'elenco', async () => {
    renderPage();
    fireEvent.click(await screen.findByLabelText('Allergeni da verificare'));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(listCalls('/products').at(-1)).toMatchObject({ allergens_unverified: 'true' });
    fireEvent.click(screen.getByRole('button', { name: /burro/ }));
    expect(await screen.findByTestId('product-allergens')).toHaveTextContent('Da verificare');
    // Un nome in corso di scrittura resta, mentre si confermano gli allergeni nella finestra sopra.
    type(within(screen.getByTestId('product-form')).getByLabelText('Nome'), 'Burro dolce');
    click('Allergeni');
    fireEvent.click(await screen.findByRole('button', { name: 'Confermo gli allergeni' }));
    await waitFor(() => expect(screen.getByTestId('product-allergens')).toHaveTextContent('Allergeni: Latte'));
    expect(within(screen.getByTestId('product-form')).getByLabelText('Nome')).toHaveValue('Burro dolce');
    expect(await screen.findByText('Nessun prodotto da verificare.')).toBeInTheDocument();
  });

  it('lettura: vede tutto, lotti compresi, senza nessun comando di modifica', async () => {
    caps.current = LETTURA;
    const form = await openProduct();
    for (const label of ['Nome', 'Unità di misura', 'Codice (facoltativo)']) expect(form.getByLabelText(label)).toBeDisabled();
    expect(await screen.findAllByTestId('catalog-lot')).toHaveLength(3);
    for (const name of [/nuovo/i, /salva/i, /modifica/i, /^allergeni$/i]) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(form.getByRole('button', { name: 'Cambia' })).toBeDisabled();
    cleanup();
    renderPage('/catalog?view=suppliers');
    expect(await screen.findAllByTestId('catalog-supplier')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /nuovo|molino|modifica/i })).toBeNull();
  });
});

describe('Catalogo: un prodotto', () => {
  it('invia solo i campi cambiati, una volta sola; la finestra resta aperta e l\'elenco si aggiorna', async () => {
    const form = await openProduct();
    expect(form.getByRole('button', { name: 'Salva prodotto' })).toBeDisabled();
    type(form.getByLabelText('Nome'), '  Farina   integrale ');
    const save = form.getByRole('button', { name: 'Salva prodotto' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(await form.findByRole('status')).toHaveTextContent('Modifiche salvate.');
    expect(http.patch).toHaveBeenCalledTimes(1);
    expect(lastPatch()).toEqual(['/products/1', { name: 'Farina integrale' }]);
    await waitFor(() => expect(rows().join()).toContain('Farina integrale'));

    // Codice e fornitore abituale si tolgono e si cambiano.
    type(form.getByLabelText('Codice (facoltativo)'), ' ');
    click('Cambia', form);
    click('Salva prodotto', form);
    await waitFor(() => expect(lastPatch()).toEqual(['/products/1', { sku: null, default_supplier_id: null }]));
    await waitFor(() => expect(form.getByLabelText('Fornitore abituale')).toBeEnabled());
    await pickSupplier(form, 'Fornitore abituale', 'Caseificio Verdi');
    click('Salva prodotto', form);
    await waitFor(() => expect(lastPatch()).toEqual(['/products/1', { default_supplier_id: 5 }]));
  });

  it('un fornitore scritto e non scelto ferma il salvataggio', async () => {
    const form = await openProduct(/Acqua/);
    const field = form.getByLabelText('Fornitore abituale');
    fireEvent.focus(field);
    type(field, 'Molino');
    fireEvent.blur(field);
    click('Salva prodotto', form);
    expect(form.getByRole('alert')).toHaveTextContent('«Molino» non è un fornitore dell\'elenco');
    expect(http.patch).not.toHaveBeenCalled();
  });

  it('unità bloccata da lotti o movimenti: spiegata, e gli altri campi si modificano', async () => {
    const form = await openProduct();
    expect(form.getByLabelText('Unità di misura')).toBeDisabled();
    expect(form.getByTestId('unit-locked')).toHaveTextContent('sono scritte in kg');
    expect(form.getByLabelText('Nome')).toBeEnabled();
  });

  it('server tornato alla versione precedente, che non dice se l\'unità è bloccata: non si cambia', async () => {
    delete products[2].unit_locked;
    const form = await openProduct(/Acqua/);
    expect(form.getByLabelText('Unità di misura')).toBeDisabled();
    expect(form.getByTestId('unit-locked')).toHaveTextContent('Non si può cambiare');
    type(form.getByLabelText('Nome'), 'Acqua naturale');
    click('Salva prodotto', form);
    await form.findByRole('status');
    expect(lastPatch()).toEqual(['/products/3', { name: 'Acqua naturale' }]);
    expect(form.getByLabelText('Unità di misura')).toBeDisabled();
  });

  it('unità sbagliata: seguendo l\'avviso si arriva al prodotto giusto', async () => {
    const form = await openProduct();
    expect(form.getByTestId('unit-locked')).toHaveTextContent(
      /cambia prima il nome di questo prodotto.*poi creane uno nuovo.*usalo nelle ricette al posto di questo.*I lotti già caricati restano qui e non si possono scegliere per quello nuovo/,
    );
    type(form.getByLabelText('Nome'), 'Farina 00 vecchio');
    click('Salva prodotto', form);
    await form.findByRole('status');
    escape();
    click('Nuovo prodotto');
    const quick = within(await screen.findByTestId('quick-product-form'));
    type(quick.getByLabelText('Nome del prodotto'), 'Farina 00');
    type(quick.getByLabelText('Unità di misura'), 'g');
    click('Crea prodotto', quick);
    await waitFor(() => expect(http.post).toHaveBeenCalledWith('/products', expect.objectContaining({ name: 'Farina 00', default_unit: 'g' })));
  });

  it('unità libera: si cambia; se intanto arriva un lotto il server rifiuta e il resto resta scritto', async () => {
    const form = await openProduct(/Acqua/);
    expect(form.queryByTestId('unit-locked')).toBeNull();
    type(form.getByLabelText('Unità di misura'), 'l');
    click('Salva prodotto', form);
    await waitFor(() => expect(lastPatch()).toEqual(['/products/3', { default_unit: 'l' }]));
    await form.findByRole('status');

    http.patch.mockRejectedValueOnce(httpError(409, { code: 'product_unit_locked', message: 'L\'unità non si può cambiare.' }));
    type(form.getByLabelText('Unità di misura'), 'ml');
    type(form.getByLabelText('Nome'), 'Acqua frizzante');
    click('Salva prodotto', form);
    expect(await form.findByRole('alert')).toHaveTextContent('L\'unità non si può cambiare.');
    expect(form.getByLabelText('Unità di misura')).toHaveValue('l');
    expect(form.getByTestId('unit-locked')).toHaveTextContent('sono scritte in l');
    expect(form.getByLabelText('Nome')).toHaveValue('Acqua frizzante');
    await waitFor(() => expect(form.getByRole('button', { name: 'Salva prodotto' })).toBeEnabled());
    click('Salva prodotto', form);
    await waitFor(() => expect(lastPatch()).toEqual(['/products/3', { name: 'Acqua frizzante' }]));
  });

  it('nome già usato (maiuscole e spazi a parte): avviso da confermare, non un blocco', async () => {
    products.push(product(4, 'Olio  di Oliva'));
    const form = await openProduct(/Acqua/);
    type(form.getByLabelText('Nome'), 'olio di oliva');
    click('Salva prodotto', form);
    expect(await form.findByTestId('product-name-taken')).toHaveTextContent('Un altro prodotto si chiama già così');
    expect(http.patch).not.toHaveBeenCalled();
    click('Salva lo stesso', form);
    await waitFor(() => expect(lastPatch()).toEqual(['/products/3', { name: 'olio di oliva' }]));
  });

  it('cambiare solo le maiuscole del proprio nome non dà avvisi', async () => {
    const form = await openProduct(/burro/);
    type(form.getByLabelText('Nome'), 'Burro');
    click('Salva prodotto', form);
    await waitFor(() => expect(lastPatch()).toEqual(['/products/2', { name: 'Burro' }]));
  });

  it('codice già usato: frase chiara e testo ancora scritto', async () => {
    http.patch.mockRejectedValueOnce(duplicate());
    const form = await openProduct(/Acqua/);
    type(form.getByLabelText('Codice (facoltativo)'), 'F00');
    click('Salva prodotto', form);
    expect(await form.findByRole('alert')).toHaveTextContent('Il codice «F00» è già di un altro prodotto');
    expect(form.getByLabelText('Codice (facoltativo)')).toHaveValue('F00');
  });

  it('dati non salvati: Esc e il tocco fuori chiedono prima; senza modifiche si chiude subito', async () => {
    const form = await openProduct();
    type(form.getByLabelText('Nome'), 'Farina 1');
    escape();
    expect(screen.getByTestId('catalog-unsaved')).toBeInTheDocument();
    await settled();
    click('Continua a modificare');
    expect(form.getByLabelText('Nome')).toHaveValue('Farina 1');
    await settled();
    fireEvent.click(document.querySelector('.fixed')!.firstElementChild!);
    await settled();
    click('Chiudi senza salvare');
    expect(screen.queryByTestId('product-form')).toBeNull();
    expect(http.patch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Farina 00/ }));
    await screen.findByTestId('product-form');
    escape();
    expect(screen.queryByTestId('product-form')).toBeNull();
  });

  it('si apre dall\'indirizzo (?product=); un caricamento fallito offre "Riprova"', async () => {
    http.get.mockImplementation(async (url: string, config?: any) => {
      if (url === '/products/1') throw httpError(500);
      return serverGet(url, config);
    });
    renderPage('/catalog?product=1');
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossibile caricare il prodotto');
    http.get.mockImplementation(serverGet);
    click('Riprova');
    expect(within(await screen.findByTestId('product-form')).getByLabelText('Nome')).toHaveValue('Farina 00');
    fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' })[0]);
    expect(screen.getByTestId('url')).toHaveTextContent('?view=products');
    expect(screen.queryByTestId('product-form')).toBeNull();
  });

  it('"Nuovo prodotto" usa la finestra di creazione e gli allergeni, poi apre il prodotto', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Nuovo prodotto' }));
    const form = within(await screen.findByTestId('quick-product-form'));
    type(form.getByLabelText('Nome del prodotto'), 'Sale');
    type(form.getByLabelText('Unità di misura'), 'g');
    click('Crea prodotto', form);
    fireEvent.click(await screen.findByLabelText('Non contiene nessuno dei 14 allergeni'));
    click('Confermo gli allergeni');
    expect(within(await screen.findByTestId('product-form')).getByLabelText('Nome')).toHaveValue('Sale');
    await waitFor(() => expect(rows()).toHaveLength(4));
  });
});

describe('Catalogo: lotti di un prodotto', () => {
  it('dal più recente, con quantità iniziale, fornitore e scadenza in parole', async () => {
    await openProduct();
    const items = (await screen.findAllByTestId('catalog-lot')).map((l) => l.textContent!);
    expect(items.map((t) => /L-(DATA|SENZA|NIENTE)/.exec(t)![0])).toEqual(['L-NIENTE', 'L-SENZA', 'L-DATA']);
    expect(items[0]).toContain('2,125 kg');
    expect(items[0]).toContain('Non indicata');
    expect(items[1]).toContain('Senza scadenza');
    expect(items[2]).toContain(new Date('2999-01-31T00:00:00Z').toLocaleDateString('it-IT'));
    expect(items[2]).toContain('Molino Rossi');
    expect(listCalls('/lots')).toEqual([{ product_id: 1, order: 'newest', skip: 0, limit: 50 }]);
  });

  it('giacenza di ogni lotto: 0 se non ha movimenti validi; se non si legge lo dice', async () => {
    await openProduct();
    const texts = () => screen.getAllByTestId('catalog-lot').map((l) => /Giacenza(.*)Scadenza/.exec(l.textContent!)![1]);
    await screen.findAllByTestId('catalog-lot');
    await waitFor(() => expect(texts()).toEqual(['0 kg', '0 kg', '3,5 kg']));

    cleanup();
    http.get.mockImplementation(async (url: string, config?: any) => {
      if (url === '/movements/stock') throw new Error('Network Error');
      return serverGet(url, config);
    });
    await openProduct();
    await screen.findAllByTestId('catalog-lot');
    await waitFor(() => expect(texts()).toEqual(['non disponibile', 'non disponibile', 'non disponibile']));
  });

  it('"Dove è stato usato" apre la tracciabilità del lotto; con dati non salvati chiede prima (D69)', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const form = await openProduct();
    const link = await screen.findByRole('link', { name: 'Dove è stato usato: L-NIENTE' });
    type(form.getByLabelText('Nome'), 'Farina integrale');
    fireEvent.click(link);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('url')).toHaveTextContent('product=1');
    expect(form.getByLabelText('Nome')).toHaveValue('Farina integrale');

    type(form.getByLabelText('Nome'), 'Farina 00');
    fireEvent.click(link);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('url')).toHaveTextContent('?lot=12');
    confirm.mockRestore();
  });

  it('"Senza scadenza" e data si escludono; la quantità non si cambia da qui', async () => {
    let form = await openLot('L-NIENTE');
    expect(screen.getByText(/Quantità iniziale: 2,125 kg/)).toHaveTextContent('la giacenza si corregge nella pagina Movimenti');
    fireEvent.click(form.getByLabelText('Senza scadenza'));
    expect(form.getByLabelText('Scadenza')).toBeDisabled();
    click('Salva lotto', form);
    await waitFor(() => expect(screen.queryByTestId('lot-form')).toBeNull());
    expect(lastPatch()).toEqual(['/lots/12', { no_expiry: true }]);
    await waitFor(() => expect(screen.getAllByTestId('catalog-lot')[0]).toHaveTextContent('Senza scadenza'));

    click('Modifica lotto L-NIENTE');
    form = within(screen.getByTestId('lot-form'));
    fireEvent.click(form.getByLabelText('Senza scadenza'));
    click('Salva lotto', form);
    expect(form.getByRole('alert')).toHaveTextContent('Indica la scadenza o scegli «Senza scadenza».');
    type(form.getByLabelText('Scadenza'), '2020-01-31');
    expect(form.getByRole('status')).toHaveTextContent('Questa data è già passata');
    click('Salva lotto', form);
    await waitFor(() => expect(lastPatch()).toEqual(['/lots/12', { expiry_date: '2020-01-31T00:00:00Z' }]));
  });

  it('numero e fornitore: un lotto "Non indicata" si corregge senza dover indicare la scadenza', async () => {
    const form = await openLot('L-NIENTE');
    type(form.getByLabelText('Numero di lotto'), ' L-NUOVO ');
    await pickSupplier(form, 'Fornitore del lotto', 'Caseificio Verdi');
    click('Salva lotto', form);
    await waitFor(() => expect(screen.getAllByTestId('catalog-lot')[0]).toHaveTextContent('Caseificio Verdi'));
    expect(lastPatch()).toEqual(['/lots/12', { lot_number: 'L-NUOVO', supplier_id: 5 }]);
  });

  it('numero già usato: frase chiara; Esc chiede prima di chiudere e chiude solo il lotto', async () => {
    http.patch.mockRejectedValueOnce(duplicate());
    const form = await openLot('L-NIENTE');
    type(form.getByLabelText('Numero di lotto'), 'L-DATA');
    click('Salva lotto', form);
    expect(await form.findByRole('alert')).toHaveTextContent(
      'Questo prodotto ha già un lotto con il numero «L-DATA»: controlla il numero. Se quell\'altro lotto è uno sbaglio, cambia prima il suo numero, per esempio in «L-DATA errato».',
    );
    expect(form.getByLabelText('Numero di lotto')).toHaveValue('L-DATA');
    await waitFor(() => expect(form.getByRole('button', { name: 'Salva lotto' })).toBeEnabled());
    escape();
    await settled();
    click('Chiudi senza salvare');
    expect(screen.queryByTestId('lot-form')).toBeNull();
    expect(screen.getByTestId('product-form')).toBeInTheDocument();
  });

  it('rifiuto con il numero non cambiato: vale il messaggio del server, il numero non c\'entra', async () => {
    http.patch.mockRejectedValueOnce(duplicate());
    const form = await openLot('L-NIENTE');
    fireEvent.click(form.getByLabelText('Senza scadenza'));
    click('Salva lotto', form);
    expect((await form.findByRole('alert')).textContent).toBe('Operazione non consentita');
    expect(form.getByLabelText('Senza scadenza')).toBeChecked();
  });

  it('elenco dei lotti non letto: "Riprova", e il prodotto resta modificabile', async () => {
    http.get.mockImplementation(async (url: string, config?: any) => {
      if (url === '/lots') throw new Error('Network Error');
      return serverGet(url, config);
    });
    const form = await openProduct();
    expect(await screen.findByText(/Impossibile caricare i lotti: il server non risponde/)).toBeInTheDocument();
    expect(form.getByLabelText('Nome')).toBeEnabled();
    http.get.mockImplementation(serverGet);
    click('Riprova');
    expect(await screen.findAllByTestId('catalog-lot')).toHaveLength(3);
  });
});

describe('Catalogo: fornitori', () => {
  const open = async (button: RegExp | string) => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Fornitori' }));
    expect(screen.getByTestId('url')).toHaveTextContent('?view=suppliers');
    fireEvent.click(await screen.findByRole('button', { name: button }));
    return within(await screen.findByTestId('supplier-form'));
  };

  it('nuovo fornitore: uno con lo stesso nome non si crea due volte, si propone quello', async () => {
    const form = await open('Nuovo fornitore');
    expect(listCalls('/suppliers')).toEqual([{ order: 'name', skip: 0, limit: 50 }]);
    type(form.getByLabelText('Nome'), ' molino  ROSSI');
    click('Aggiungi fornitore', form);
    expect(await form.findByTestId('supplier-twins')).toHaveTextContent('già in elenco');
    expect(http.post).not.toHaveBeenCalled();
    type(form.getByLabelText('Nome'), 'Molino Bianchi');
    type(form.getByLabelText('Contatto (facoltativo)'), 'info@example.com');
    click('Aggiungi fornitore', form);
    expect(await screen.findByRole('status')).toHaveTextContent('Fornitore «Molino Bianchi» aggiunto.');
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post).toHaveBeenCalledWith('/suppliers', { name: 'Molino Bianchi', contact: 'info@example.com' });
    await waitFor(() => expect(screen.getAllByTestId('catalog-supplier')).toHaveLength(3));
  });

  it('"Apri" passa al fornitore già in elenco', async () => {
    const form = await open('Nuovo fornitore');
    type(form.getByLabelText('Nome'), 'Molino Rossi');
    click('Aggiungi fornitore', form);
    fireEvent.click(await form.findByRole('button', { name: 'Apri «Molino Rossi»' }));
    expect(screen.getByRole('heading', { name: 'Modifica fornitore' })).toBeInTheDocument();
    expect(screen.getByLabelText('Contatto (facoltativo)')).toHaveValue('0123');
  });

  it('modifica: solo i campi cambiati; errore accanto al pulsante con il testo ancora scritto', async () => {
    const form = await open(/Molino Rossi/);
    http.patch.mockRejectedValueOnce(new Error('Network Error'));
    type(form.getByLabelText('Contatto (facoltativo)'), '');
    click('Salva', form);
    expect(await form.findByRole('alert')).toHaveTextContent('Impossibile salvare il fornitore: il server non risponde.');
    expect(form.getByLabelText('Contatto (facoltativo)')).toHaveValue('');
    await waitFor(() => expect(form.getByRole('button', { name: 'Salva' })).toBeEnabled());
    click('Salva', form);
    await waitFor(() => expect(screen.queryByTestId('supplier-form')).toBeNull());
    expect(lastPatch()).toEqual(['/suppliers/4', { contact: null }]);
  });

  it('rinominarlo come un altro chiede conferma', async () => {
    const form = await open(/Molino Rossi/);
    type(form.getByLabelText('Nome'), 'CASEIFICIO verdi');
    click('Salva', form);
    fireEvent.click(await form.findByRole('button', { name: 'Salva lo stesso' }));
    await waitFor(() => expect(lastPatch()).toEqual(['/suppliers/4', { name: 'CASEIFICIO verdi' }]));
  });
});
