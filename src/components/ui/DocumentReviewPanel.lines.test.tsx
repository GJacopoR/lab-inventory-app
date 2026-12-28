// D46 e D47: i due blocchi della revisione lavorano sulle stesse righe. Una correzione o una riga
// tolta nel primo blocco arriva ai lotti; la quantità si converte nell'unità del prodotto.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

vi.mock('../../util/online', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../util/online')>()),
  isOffline: () => false,
}));
vi.mock('../../repositories/documentOcrRepository', () => ({
  runOcr: vi.fn(),
  saveReview: vi.fn(),
  getReview: vi.fn(),
  createLots: vi.fn(),
}));
vi.mock('../../repositories/productRepository', () => ({
  listProductsFromBackend: vi.fn(),
  getProductFromBackend: vi.fn(),
}));

import { runOcr, saveReview, getReview, createLots } from '../../repositories/documentOcrRepository';
import { listProductsFromBackend } from '../../repositories/productRepository';
import { DocumentReviewPanel } from './DocumentReviewPanel';

const ocrItem = (id: string, productName: string, quantity: number | null, unit: string | null, extra = {}) => ({
  id, productName, quantity, unit, lotCode: `LOTTO-${id}`, lotCodeSource: 'item', lotCodeNeedsReview: false,
  suggestedLotCode: null, expiryDate: '2099-01-31', notes: null, confidence: 'high', needsReview: false, ...extra,
});
const catalog = [
  { id: 1, name: 'Burro', defaultUnit: 'kg' },
  { id: 2, name: 'Panna', defaultUnit: 'l' },
];

/** Backend simulato: la revisione salvata è quella riletta. */
let saved: { header: any; items: any[]; version: number };

function ocrReturns(items: unknown[]) {
  vi.mocked(runOcr).mockResolvedValue({
    rawText: '', ocrHeaderJson: JSON.stringify({ documentNumber: 'DDT-1' }), ocrItemsJson: JSON.stringify(items),
    ocrEngine: 'paddleocr', ocrProcessingMs: 10,
  } as never);
}

beforeEach(() => {
  vi.mocked(listProductsFromBackend).mockReset().mockImplementation(async (filter?: any) =>
    catalog.filter((p) => p.name === filter?.search) as never);
  vi.mocked(saveReview).mockReset().mockImplementation(async (_id: number, body: any) => {
    saved = { header: body.header, items: body.items, version: body.version + 1 };
    return {} as never;
  });
  vi.mocked(getReview).mockReset().mockImplementation(async () => ({ ...saved, reviewedAt: null, reviewedBy: 1 }) as never);
  vi.mocked(createLots).mockReset().mockResolvedValue({} as never);
});
afterEach(() => cleanup());

async function openReview(items: unknown[]) {
  ocrReturns(items);
  render(<DocumentReviewPanel documentId={9} />);
  fireEvent.click(screen.getByRole('button', { name: 'Analizza con OCR' }));
  await screen.findByText('Abbinamento prodotti');
  // Il fornitore ha i suoi test (DocumentReviewPanel.supplier.test.tsx): qui si carica senza (D66).
  fireEvent.click(screen.getByLabelText('Il documento non indica il fornitore: carica senza'));
}
const lines = () => screen.queryAllByTestId('review-line');
const field = (line: HTMLElement, placeholder: string) => within(line).getByPlaceholderText(placeholder) as HTMLInputElement;
/** Campo del primo blocco ("Review documento"): fuori dalle righe di abbinamento. */
const firstBlock = (placeholder: string) =>
  (screen.getAllByPlaceholderText(placeholder) as HTMLInputElement[]).filter((e) => !e.closest('[data-testid="review-line"]'));
const useProduct = async (name: string) =>
  fireEvent.click(await screen.findByRole('button', { name: `Usa prodotto esistente: ${name}` }));
const confirm = () => fireEvent.click(screen.getByRole('button', { name: 'Conferma e crea lotti' }));
const sentItems = () => vi.mocked(createLots).mock.calls[0][1].items;

describe('DocumentReviewPanel: salvataggio e carico in rapida successione (D64)', () => {
  /** Rilettura della revisione tenuta ferma: è la finestra in cui il tocco partiva dalla versione vecchia. */
  function holdReload() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(getReview).mockImplementation(async () => {
      await gate;
      return { ...saved, reviewedAt: null, reviewedBy: 1 } as never;
    });
    return release;
  }

  it('fino alla rilettura niente messaggio di successo e niente tocchi; poi un solo salvataggio e i lotti', async () => {
    await openReview([ocrItem('a', 'Burro', 12, 'kg')]);
    await useProduct('Burro');
    const release = holdReload();
    fireEvent.click(screen.getByRole('button', { name: 'Salva revisione' }));
    await screen.findByRole('button', { name: 'Salvataggio…' });
    await waitFor(() => expect(getReview).toHaveBeenCalled());
    expect(screen.queryByText('Revisione salvata con successo.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Conferma e crea lotti' })).toBeDisabled();
    expect(field(lines()[0], 'Quantità')).toBeDisabled();

    release();
    await screen.findByText('Revisione salvata con successo.');
    confirm();
    await waitFor(() => expect(createLots).toHaveBeenCalledTimes(1));
    expect(saveReview).toHaveBeenCalledTimes(1);
  });

  it('salvata ma non riletta: resta salvata e il carico riparte dalla versione nuova', async () => {
    await openReview([ocrItem('a', 'Burro', 12, 'kg')]);
    await useProduct('Burro');
    vi.mocked(getReview).mockRejectedValue(new Error('Network Error'));
    fireEvent.click(screen.getByRole('button', { name: 'Salva revisione' }));
    await screen.findByText('Revisione salvata con successo.');
    fireEvent.change(field(lines()[0], 'Quantità'), { target: { value: '15' } });
    confirm();
    await waitFor(() => expect(createLots).toHaveBeenCalledTimes(1));
    expect(vi.mocked(saveReview).mock.calls.map((c) => c[1].version)).toEqual([0, 1]);
    expect(sentItems()[0].quantity).toBe(15);
  });
});

describe('DocumentReviewPanel: un solo elenco di righe (D46)', () => {
  it('quantità e lotto corretti nel primo blocco: li vede il secondo, la revisione salvata e il carico', async () => {
    await openReview([ocrItem('a', 'Burro', 12, 'kg')]);
    fireEvent.change(firstBlock('Quantità')[0], { target: { value: '99' } });
    fireEvent.change(firstBlock('Lotto')[0], { target: { value: 'CORRETTO' } });
    expect(field(lines()[0], 'Quantità').value).toBe('99');
    expect(field(lines()[0], 'Lotto').value).toBe('CORRETTO');

    await useProduct('Burro');
    confirm();
    await screen.findByText('Documento collegato e lotti creati.');
    expect(sentItems()).toEqual([expect.objectContaining({ lineIndex: 0, productId: 1, quantity: 99, unit: 'kg', lotNumber: 'CORRETTO' })]);
    expect(saved.items).toEqual([expect.objectContaining({ quantity: 99, lotCode: 'CORRETTO' })]);
    expect(vi.mocked(saveReview).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(createLots).mock.invocationCallOrder[0]);
  });

  it('una modifica nel secondo blocco si vede nel primo', async () => {
    await openReview([ocrItem('a', 'Burro', 12, 'kg')]);
    fireEvent.change(field(lines()[0], 'Quantità'), { target: { value: '7.5' } });
    expect(firstBlock('Quantità').every((e) => e.value === '7.5')).toBe(true);
  });

  it('riga rimossa nel primo blocco: sparisce dal secondo e non crea nessun lotto', async () => {
    await openReview([ocrItem('a', 'Burro', 12, 'kg'), ocrItem('b', 'Trasporto', 1, 'pz'), ocrItem('c', 'Panna', 3, 'l')]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Rimuovi Trasporto' })[0]);
    expect(lines()).toHaveLength(2);
    await useProduct('Burro');
    await useProduct('Panna');
    confirm();
    await screen.findByText('Documento collegato e lotti creati.');
    expect(sentItems().map((i) => [i.lineIndex, i.productId, i.lotNumber])).toEqual([[0, 1, 'LOTTO-a'], [1, 2, 'LOTTO-c']]);
    expect(saved.items.map((i) => i.id)).toEqual(['a', 'c']);
  });

  it('"Togli riga" e "+ Aggiungi riga prodotto" agiscono sulla revisione', async () => {
    await openReview([ocrItem('a', 'Burro', 12, 'kg')]);
    fireEvent.click(screen.getByRole('button', { name: 'Togli dal carico la riga 1' }));
    expect(lines()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '+ Aggiungi riga prodotto' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Aggiungi riga prodotto' }));
    expect(lines()).toHaveLength(2);
    fireEvent.change(field(lines()[1], 'Nome nuovo prodotto'), { target: { value: 'Lievito' } });
    fireEvent.change(field(lines()[1], 'Quantità'), { target: { value: '2' } });
    fireEvent.change(field(lines()[1], 'Lotto'), { target: { value: 'LV1' } });
    fireEvent.click(within(lines()[1]).getByLabelText('Senza scadenza'));
    // Unità non letta: va scelta, non diventa "pz" da sola.
    expect(screen.getByTestId('review-incomplete').textContent).toContain('Righe da completare: 1, 2.');
    fireEvent.change(within(lines()[1]).getByLabelText('Unità'), { target: { value: 'kg' } });
    fireEvent.click(screen.getByRole('button', { name: 'Togli dal carico la riga 1' }));
    confirm();
    await screen.findByText('Documento collegato e lotti creati.');
    expect(sentItems()).toEqual([expect.objectContaining({ newProduct: { name: 'Lievito', unit: 'kg' }, quantity: 2, unit: 'kg', lotNumber: 'LV1' })]);
    expect(saved.items).toHaveLength(1);
  });

  it('"Usa come lotto" copia il lotto proposto', async () => {
    await openReview([ocrItem('a', 'Burro', 12, 'kg', { lotCode: null, lotCodeSource: 'missing', suggestedLotCode: 'DDT-1' })]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Usa come lotto' })[0]);
    expect(field(lines()[0], 'Lotto').value).toBe('DDT-1');
  });

  it('salvataggio della revisione fallito: nessun lotto creato', async () => {
    vi.mocked(saveReview).mockRejectedValue({ response: { status: 500 } });
    await openReview([ocrItem('a', 'Burro', 12, 'kg')]);
    await useProduct('Burro');
    confirm();
    await screen.findByText(/Errore del server/);
    expect(createLots).not.toHaveBeenCalled();
  });

  it('correggere un nome non fa una ricerca a ogni tasto', async () => {
    await openReview([ocrItem('a', 'Bur', 12, 'kg')]);
    await waitFor(() => expect(listProductsFromBackend).toHaveBeenCalledTimes(1));
    const [name] = firstBlock('Nome prodotto');
    for (const value of ['Burr', 'Burro']) fireEvent.change(name, { target: { value } });
    expect(await screen.findByRole('button', { name: 'Usa prodotto esistente: Burro' })).toBeInTheDocument();
    expect(vi.mocked(listProductsFromBackend).mock.calls.map(([f]) => (f as any).search)).toEqual(['Bur', 'Burro']);
  });
});

describe('DocumentReviewPanel: unità del prodotto (D47)', () => {
  it('500 g su un prodotto in kg: mostra 0,5 kg prima del carico', async () => {
    await openReview([ocrItem('a', 'Burro', 500, 'g')]);
    await useProduct('Burro');
    expect(screen.getByTestId('review-stock-hint').textContent).toBe('500 g = 0,5 kg in magazzino');
    confirm();
    await screen.findByText('Documento collegato e lotti creati.');
    expect(sentItems()[0]).toMatchObject({ quantity: 500, unit: 'g' });
  });

  it('unità non convertibile: messaggio sulla riga e carico bloccato', async () => {
    await openReview([ocrItem('a', 'Burro', 20, 'pz')]);
    await useProduct('Burro');
    expect(screen.getByTestId('review-unit-error').textContent).toContain('Il prodotto si misura in kg: una quantità in pz non si può convertire');
    expect(screen.getByRole('button', { name: 'Conferma e crea lotti' })).toBeDisabled();
  });

  it('errore del server legato a una riga: compare su quella riga', async () => {
    vi.mocked(createLots).mockRejectedValue({
      response: { status: 422, data: { detail: { code: 'unit_mismatch', lineIndex: 1, message: 'Riga 2: il prodotto si misura in l.' } } },
    });
    await openReview([ocrItem('a', 'Burro', 1, 'kg'), ocrItem('b', 'Panna', 3, 'l')]);
    await useProduct('Burro');
    await useProduct('Panna');
    confirm();
    await waitFor(() => expect(lines()[1].textContent).toContain('Riga 2: il prodotto si misura in l.'));
    expect(lines()[0].textContent).not.toContain('Riga 2');
  });
});
