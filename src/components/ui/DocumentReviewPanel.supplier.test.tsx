// D66: fornitore della merce e scadenza di ogni lotto si scelgono prima del carico. "Senza fornitore"
// e "Senza scadenza" sono scelte esplicite: prima i lotti nascevano senza, e nessuno se ne accorgeva.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

vi.mock('../../util/online', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../util/online')>()),
  isOffline: () => false,
}));
vi.mock('../../repositories/documentOcrRepository', () => ({
  runOcr: vi.fn(), saveReview: vi.fn(), getReview: vi.fn(), createLots: vi.fn(),
}));
vi.mock('../../repositories/productRepository', () => ({
  listProductsFromBackend: vi.fn(), getProductFromBackend: vi.fn(),
}));
vi.mock('../../repositories/supplierRepository', () => ({
  listSuppliersFromBackend: vi.fn(), getSupplierFromBackend: vi.fn(), createSupplierBackend: vi.fn(),
}));

import { runOcr, saveReview, getReview, createLots } from '../../repositories/documentOcrRepository';
import { listProductsFromBackend } from '../../repositories/productRepository';
import { createSupplierBackend, listSuppliersFromBackend } from '../../repositories/supplierRepository';
import { DocumentReviewPanel } from './DocumentReviewPanel';

const suppliers = [{ id: 7, name: 'Molino Rossi' }, { id: 8, name: 'Eurofish Napoli' }];
const list = vi.mocked(listSuppliersFromBackend);

beforeEach(() => {
  let saved: any;
  vi.mocked(listProductsFromBackend).mockReset().mockResolvedValue([{ id: 1, name: 'Farina', defaultUnit: 'kg' }] as never);
  list.mockReset().mockImplementation(async (f?: any) =>
    suppliers.filter((s) => s.name.toLowerCase().includes((f?.search ?? '').toLowerCase())) as never);
  vi.mocked(createSupplierBackend).mockReset().mockImplementation(async ({ name }: any) => ({ id: 9, name }) as never);
  vi.mocked(saveReview).mockReset().mockImplementation(async (_id: number, body: any) => {
    saved = JSON.parse(JSON.stringify({ ...body, version: body.version + 1 }));
    return {} as never;
  });
  vi.mocked(getReview).mockReset().mockImplementation(async () => ({ ...saved, reviewedAt: null, reviewedBy: 1 }) as never);
  vi.mocked(createLots).mockReset().mockResolvedValue({} as never);
});
afterEach(() => cleanup());

async function openReview(supplierName: string | null, item: Record<string, unknown> = {}) {
  vi.mocked(runOcr).mockResolvedValue({
    rawText: '', ocrHeaderJson: JSON.stringify({ documentNumber: 'DDT-1', supplierName }),
    ocrItemsJson: JSON.stringify([{
      id: 'a', productName: 'Farina', quantity: 2, unit: 'kg', lotCode: 'L-1', expiryDate: null, notes: null,
      confidence: 'high', needsReview: false, ...item,
    }]),
    ocrEngine: 'paddleocr', ocrProcessingMs: 10,
  } as never);
  render(<DocumentReviewPanel documentId={9} />);
  fireEvent.click(screen.getByRole('button', { name: 'Analizza con OCR' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Usa prodotto esistente: Farina' }));
}
const block = () => within(screen.getByTestId('review-supplier'));
const line = () => within(screen.getByTestId('review-line'));
const confirm = () => screen.getByRole('button', { name: 'Conferma e crea lotti' });
const noExpiry = () => line().getByLabelText('Senza scadenza') as HTMLInputElement;
const expiry = () => line().getByLabelText('Scadenza') as HTMLInputElement;
const sent = () => vi.mocked(createLots).mock.calls[0][1];

describe('Fornitore della merce', () => {
  it('nome letto dall\'OCR: proposto, mai scelto da solo; una volta scelto arriva ai lotti e alla revisione', async () => {
    await openReview('Molino Rossi', { expiryDate: '2099-01-31' });
    expect(confirm()).toBeDisabled();
    expect(screen.getByTestId('review-incomplete')).toHaveTextContent('scegli il fornitore della merce');
    fireEvent.click(await block().findByRole('button', { name: 'Usa fornitore esistente: Molino Rossi' }));
    expect(screen.getByTestId('review-supplier-selected')).toHaveTextContent('Molino Rossi');
    expect(screen.queryByTestId('review-incomplete')).toBeNull();
    fireEvent.click(confirm());
    await waitFor(() => expect(createLots).toHaveBeenCalledTimes(1));
    expect(sent().supplierId).toBe(7);
    expect(vi.mocked(saveReview).mock.calls[0][1].header).toMatchObject({ supplierName: 'Molino Rossi', lotSupplierId: 7, lotSupplierName: 'Molino Rossi' });
  });

  it('ragione sociale scritta in modo diverso: propone quello simile già in elenco', async () => {
    await openReview('Ditta Eurofish S.r.l.');
    expect(await block().findByRole('button', { name: 'Usa fornitore esistente: Eurofish Napoli' })).toBeInTheDocument();
    expect(list.mock.calls.map((c) => c[0]?.search)).toEqual(['Ditta Eurofish S.r.l.', 'Eurofish']);
  });

  it('fornitore nuovo: si aggiunge con il nome letto, anche corretto; un nome già presente non si raddoppia', async () => {
    await openReview('Caseificio Verd');
    const name = block().getByLabelText('oppure aggiungi un fornitore nuovo');
    expect(name).toHaveValue('Caseificio Verd');
    fireEvent.change(name, { target: { value: '  Caseificio   Verdi ' } });
    fireEvent.click(block().getByRole('button', { name: 'Aggiungi fornitore' }));
    expect(await screen.findByTestId('review-supplier-selected')).toHaveTextContent('Caseificio Verdi');
    expect(createSupplierBackend).toHaveBeenCalledWith({ name: 'Caseificio Verdi' });

    fireEvent.click(block().getByRole('button', { name: 'Cambia fornitore' }));
    fireEvent.change(block().getByLabelText('oppure aggiungi un fornitore nuovo'), { target: { value: 'molino rossi' } });
    fireEvent.click(block().getByRole('button', { name: 'Aggiungi fornitore' }));
    expect(await screen.findByTestId('review-supplier-selected')).toHaveTextContent('Molino Rossi');
    expect(createSupplierBackend).toHaveBeenCalledTimes(1);
  });

  it('aggiunta non riuscita: errore visibile, nome conservato, nessuna scelta', async () => {
    vi.mocked(createSupplierBackend).mockRejectedValueOnce({ response: { status: 500 } });
    await openReview('Caseificio Verdi');
    fireEvent.click(block().getByRole('button', { name: 'Aggiungi fornitore' }));
    expect(await block().findByRole('alert')).toHaveTextContent('Errore del server');
    expect(block().getByLabelText('oppure aggiungi un fornitore nuovo')).toHaveValue('Caseificio Verdi');
    expect(confirm()).toBeDisabled();
  });

  it('"carica senza" è una scelta esplicita: sblocca il carico e non invia alcun fornitore', async () => {
    await openReview(null, { expiryDate: '2099-01-31' });
    expect(block().getByText(/non è stato letto nessun fornitore/)).toBeInTheDocument();
    fireEvent.click(block().getByLabelText('Il documento non indica il fornitore: carica senza'));
    expect(block().queryByLabelText('Cerca fornitore esistente')).toBeNull();
    fireEvent.click(confirm());
    await waitFor(() => expect(createLots).toHaveBeenCalledTimes(1));
    expect(sent().supplierId).toBeUndefined();
    expect(vi.mocked(saveReview).mock.calls[0][1].header).toMatchObject({ noSupplier: true, lotSupplierId: null });
  });

  it('la scelta resta dopo "Salva revisione", che rilegge i dati dal server', async () => {
    await openReview('Molino Rossi', { expiryDate: '2099-01-31' });
    fireEvent.click(await block().findByRole('button', { name: 'Usa fornitore esistente: Molino Rossi' }));
    fireEvent.click(screen.getByRole('button', { name: 'Salva revisione' }));
    await screen.findByText('Revisione salvata con successo.');
    expect(screen.getByTestId('review-supplier-selected')).toHaveTextContent('Molino Rossi');
    expect(confirm()).toBeEnabled();
  });
});

describe('Fornitore: modifiche contemporanee e nomi difficili', () => {
  const pick = async (name: string) => fireEvent.click(await block().findByRole('button', { name: `Usa fornitore esistente: ${name}` }));

  it('nome del documento corretto dopo la scelta: il fornitore va scelto di nuovo', async () => {
    await openReview('Molino Rossi', { expiryDate: '2099-01-31' });
    await pick('Molino Rossi');
    expect(confirm()).toBeEnabled();
    fireEvent.change(document.querySelector('input[name="supplierName"]')!, { target: { value: 'Eurofish Napoli' } });
    expect(screen.queryByTestId('review-supplier-selected')).toBeNull();
    expect(confirm()).toBeDisabled();
    await pick('Eurofish Napoli');
    // Un'altra correzione dell'intestazione non tocca la scelta.
    fireEvent.change(document.querySelector('input[name="documentNumber"]')!, { target: { value: 'DDT-2' } });
    expect(screen.getByTestId('review-supplier-selected')).toHaveTextContent('Eurofish Napoli');
  });

  it('conflitto e sovrascrittura: pagina ferma fino alla rilettura, la scelta resta', async () => {
    await openReview('Molino Rossi', { expiryDate: '2099-01-31' });
    await pick('Molino Rossi');
    vi.mocked(saveReview).mockRejectedValueOnce({ response: { status: 409, data: { detail: 'obsoleta' } } });
    fireEvent.click(screen.getByRole('button', { name: 'Salva revisione' }));
    const overwrite = await screen.findByRole('button', { name: 'Sovrascrivi con le mie modifiche' });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const read = vi.mocked(getReview).getMockImplementation()!;
    vi.mocked(getReview).mockImplementationOnce(async (id) => { await gate; return read(id); });
    fireEvent.click(overwrite);
    await waitFor(() => expect(getReview).toHaveBeenCalled());
    expect(noExpiry()).toBeDisabled();
    expect(block().getByRole('button', { name: 'Cambia fornitore' })).toBeDisabled();
    expect(screen.queryByText(/sovrascrittura/)).toBeNull();
    release();
    await screen.findByText('Revisione salvata con successo (sovrascrittura).');
    expect(screen.getByTestId('review-supplier-selected')).toHaveTextContent('Molino Rossi');
    expect(noExpiry()).toBeEnabled();
  });

  it('mentre un fornitore si aggiunge la revisione non si salva; un doppio tocco ne crea uno', async () => {
    let done!: (s: unknown) => void;
    vi.mocked(createSupplierBackend).mockImplementation(() => new Promise((resolve) => { done = resolve as never; }));
    await openReview('Caseificio Verdi', { expiryDate: '2099-01-31' });
    const add = block().getByRole('button', { name: 'Aggiungi fornitore' });
    fireEvent.click(add);
    fireEvent.click(add);
    await waitFor(() => expect(createSupplierBackend).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Salva revisione' })).toBeDisabled();
    done({ id: 9, name: 'Caseificio Verdi' });
    expect(await screen.findByTestId('review-supplier-selected')).toHaveTextContent('Caseificio Verdi');
    expect(screen.getByRole('button', { name: 'Salva revisione' })).toBeEnabled();
    expect(createSupplierBackend).toHaveBeenCalledTimes(1);
  });

  it('proposte: prima il nome identico; le parole di mestiere non bastano a somigliarsi', async () => {
    const names = (texts: string[]) => list.mockImplementation(async (f?: any) => texts
      .map((name, i) => ({ id: i + 1, name })).filter((s) => s.name.toLowerCase().includes(f.search.toLowerCase())) as never);
    names(['Molino Rossi', 'Caseificio Rossi', 'Rossi Carni', 'Rossi']);
    await openReview('Rossi');
    const proposals = async () => (await block().findAllByRole('button', { name: /^Usa fornitore/ })).map((b) => b.textContent);
    expect(await proposals()).toEqual(['Rossi', 'Molino Rossi', 'Caseificio Rossi'].map((n) => `Usa fornitore esistente: ${n}`));
    cleanup();
    names(['Azienda Agricola Bianchi', 'Azienda Agricola Neri', 'Azienda Agricola Verdi']);
    await openReview('Azienda Agricola Verdi di Mario Verdi');
    expect(await proposals()).toEqual(['Usa fornitore esistente: Azienda Agricola Verdi']);
  });

  it('nome lunghissimo letto dall\'OCR: proposto entro il limite del server', async () => {
    await openReview('x'.repeat(260));
    expect((block().getByLabelText('oppure aggiungi un fornitore nuovo') as HTMLInputElement).value).toHaveLength(200);
  });
});

describe('Scadenza obbligatoria o "Senza scadenza"', () => {
  const withoutSupplier = () => fireEvent.click(block().getByLabelText('Il documento non indica il fornitore: carica senza'));

  it('senza data né scelta il carico è fermo; "Senza scadenza" lo sblocca', async () => {
    await openReview(null);
    withoutSupplier();
    expect(confirm()).toBeDisabled();
    expect(screen.getByTestId('review-incomplete')).toHaveTextContent('lotto e scadenza. Righe da completare: 1.');
    fireEvent.click(noExpiry());
    expect(expiry()).toBeDisabled();
    fireEvent.click(confirm());
    await waitFor(() => expect(createLots).toHaveBeenCalledTimes(1));
    expect(sent().items[0]).toMatchObject({ noExpiry: true, expiryDate: undefined });
  });

  it('data e scelta si escludono, da qualunque blocco: vale l\'ultima indicata', async () => {
    await openReview(null, { expiryDate: '2099-01-31' });
    withoutSupplier();
    fireEvent.click(noExpiry());
    expect(expiry()).toHaveValue('');
    // Data scritta nel primo blocco ("Review documento").
    const first = document.querySelector<HTMLInputElement>('table input[type="date"]')!;
    fireEvent.change(first, { target: { value: '2098-05-01' } });
    expect(noExpiry().checked).toBe(false);
    expect(expiry()).toHaveValue('2098-05-01');
    fireEvent.click(confirm());
    await waitFor(() => expect(createLots).toHaveBeenCalledTimes(1));
    expect(sent().items[0]).toMatchObject({ expiryDate: '2098-05-01', noExpiry: undefined });
  });

  it('data letta in una forma che il campo non mostra: conta come mancante', async () => {
    await openReview(null, { expiryDate: '31/12/2099' });
    withoutSupplier();
    expect(expiry()).toHaveValue('');
    expect(confirm()).toBeDisabled();
    expect(screen.getByTestId('review-incomplete')).toHaveTextContent('Righe da completare: 1.');
    fireEvent.click(noExpiry());
    expect(confirm()).toBeEnabled();
  });

  it('data già passata: avviso, non blocco', async () => {
    await openReview(null, { expiryDate: '2020-01-31' });
    withoutSupplier();
    expect(screen.getByTestId('review-expired')).toHaveTextContent('già passata');
    expect(confirm()).toBeEnabled();
    fireEvent.change(expiry(), { target: { value: '2099-01-31' } });
    expect(screen.queryByTestId('review-expired')).toBeNull();
  });
});
