// D51: la scheda di abbinamento di ogni riga. Sul telefono il campo "Cerca prodotto esistente" era
// largo 26 px: si creavano prodotti doppi, senza allergeni. jsdom non misura le larghezze (lo fa
// l'E2E a 375 px): qui si controllano ordine, etichette, unità del prodotto nuovo e messaggi.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';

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

const ocrItem = (id: string, productName: string, extra = {}) => ({
  id, productName, quantity: 2, unit: 'kg', lotCode: `LOTTO-${id}`, expiryDate: '2099-01-31', notes: null,
  confidence: 'high', needsReview: false, ...extra,
});
const burro = { id: 1, name: 'Burro', defaultUnit: 'kg' };

beforeEach(() => {
  let saved: any;
  vi.mocked(listProductsFromBackend).mockReset().mockImplementation(async (filter?: any) =>
    (burro.name.toLowerCase().includes((filter?.search ?? '').toLowerCase()) ? [burro] : []) as never);
  vi.mocked(saveReview).mockReset().mockImplementation(async (_id: number, body: any) => {
    saved = { ...body, version: body.version + 1 };
    return {} as never;
  });
  vi.mocked(getReview).mockReset().mockImplementation(async () => ({ ...saved, reviewedAt: null, reviewedBy: 1 }) as never);
  vi.mocked(createLots).mockReset().mockResolvedValue({} as never);
});
afterEach(() => cleanup());

async function openReview(items: unknown[]) {
  vi.mocked(runOcr).mockResolvedValue({
    rawText: '', ocrHeaderJson: JSON.stringify({ documentNumber: 'DDT-1' }), ocrItemsJson: JSON.stringify(items),
    ocrEngine: 'paddleocr', ocrProcessingMs: 10,
  } as never);
  render(<DocumentReviewPanel documentId={9} />);
  fireEvent.click(screen.getByRole('button', { name: 'Analizza con OCR' }));
  await screen.findByText('Abbinamento prodotti');
  // Il fornitore ha i suoi test (DocumentReviewPanel.supplier.test.tsx): qui si carica senza (D66).
  fireEvent.click(screen.getByLabelText('Il documento non indica il fornitore: carica senza'));
}
const line = (n: number) => within(screen.getByRole('group', { name: `Riga ${n}` }));
const options = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);

describe('DocumentReviewPanel: scheda di abbinamento (D51)', () => {
  it('ogni riga ha titolo, descrizione letta e i campi nell\'ordine in cui servono', async () => {
    await openReview([ocrItem('a', 'Burro di malga 82%'), ocrItem('b', 'Panna')]);
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Fornitore della merce', 'Riga 1', 'Riga 2']);
    expect(line(1).getByText('Burro di malga 82%')).toBeInTheDocument();

    const fields = [
      line(1).getByLabelText('Cerca prodotto esistente, riga 1'),
      line(1).getByLabelText('Nome del prodotto nuovo'),
      line(1).getByLabelText('Unità del prodotto nuovo'),
      line(1).getByLabelText('Quantità'),
      line(1).getByLabelText('Unità'),
      line(1).getByLabelText('Lotto'),
      line(1).getByLabelText('Scadenza'),
    ];
    for (let i = 1; i < fields.length; i++) {
      expect(fields[i - 1].compareDocumentPosition(fields[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(line(1).getByText('oppure crea un prodotto nuovo')).toBeInTheDocument();
  });

  it('la ricerca non divide la riga con altri campi, ha l\'etichetta visibile e campi da 44 px', async () => {
    await openReview([ocrItem('a', 'Sale')]);
    const product = line(1).getByRole('group', { name: 'Prodotto in magazzino' });
    expect(within(product).getByText('Prodotto in magazzino')).toBeVisible();
    const search = within(product).getByRole('searchbox');
    // Nessun contenitore flex o a griglia tra il campo e la scheda: è quello che lo schiacciava.
    const card = screen.getByTestId('review-line');
    for (let el = search.parentElement; el && el !== card; el = el.parentElement) {
      expect(el.className).not.toMatch(/(^|\s)(flex|grid|inline-flex)(\s|$)/);
    }
    expect(product.className).toContain('[&_input]:min-h-[44px]');
    expect(line(1).getByLabelText('Nome del prodotto nuovo').className).toContain('min-h-[44px]');
    expect(line(1).getByLabelText('Quantità').closest('.grid')!.className).toContain('grid-cols-1 md:grid-cols-2');
  });

  it('un prodotto scelto toglie il blocco del prodotto nuovo; "Modifica" lo riporta', async () => {
    await openReview([ocrItem('a', 'Burro')]);
    // Anche con un nome nuovo già scritto si può ancora scegliere quello esistente.
    fireEvent.change(line(1).getByLabelText('Nome del prodotto nuovo'), { target: { value: 'Burro bis' } });
    fireEvent.focus(line(1).getByLabelText('Cerca prodotto esistente, riga 1'));
    fireEvent.click(await line(1).findByRole('button', { name: /^Burro/ }));
    expect(line(1).getByTestId('review-product-0')).toHaveTextContent('Burro');
    expect(line(1).queryByText('oppure crea un prodotto nuovo')).toBeNull();
    fireEvent.click(line(1).getByRole('button', { name: 'Modifica' }));
    expect(line(1).getByText('oppure crea un prodotto nuovo')).toBeInTheDocument();
    fireEvent.click(line(1).getByRole('button', { name: 'Usa prodotto esistente: Burro' }));

    fireEvent.click(screen.getByRole('button', { name: 'Conferma e crea lotti' }));
    // I lotti si vedono subito: nessuna "sincronizzazione" da aspettare.
    expect(await screen.findByText('I lotti sono stati creati: li trovi in Inventario.')).toBeInTheDocument();
    const [sent] = vi.mocked(createLots).mock.calls[0][1].items;
    expect(sent.productId).toBe(1);
    expect(sent.newProduct).toBeUndefined();
  });

  it('l\'unità del prodotto nuovo si sceglie tra quelle che il server accetta', async () => {
    await openReview([ocrItem('a', 'Lievito', { quantity: 500, unit: 'g' }), ocrItem('b', 'Scatole', { unit: 'cartoni' })]);
    const unit = line(1).getByLabelText('Unità del prodotto nuovo') as HTMLSelectElement;
    expect(unit.tagName).toBe('SELECT');
    expect(options(unit)).toEqual(['kg', 'g', 'l', 'ml', 'pz']);
    expect(unit.value).toBe('g'); // quella della riga, finché non se ne sceglie un'altra
    // Unità letta che il server non accetta: va scelta.
    expect((line(2).getByLabelText('Unità del prodotto nuovo') as HTMLSelectElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Togli dal carico la riga 2' }));

    fireEvent.change(line(1).getByLabelText('Nome del prodotto nuovo'), { target: { value: 'Lievito' } });
    fireEvent.change(unit, { target: { value: 'kg' } });
    expect(screen.getByTestId('review-stock-hint').textContent).toBe('500 g = 0,5 kg in magazzino');
    fireEvent.click(screen.getByRole('button', { name: 'Conferma e crea lotti' }));
    await screen.findByText('Documento collegato e lotti creati.');
    expect(vi.mocked(createLots).mock.calls[0][1].items).toEqual([
      expect.objectContaining({ newProduct: { name: 'Lievito', unit: 'kg' }, quantity: 500, unit: 'g' }),
    ]);
  });
});
