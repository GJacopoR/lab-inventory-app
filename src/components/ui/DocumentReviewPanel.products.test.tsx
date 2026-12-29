// D31: nella revisione dei documenti i nomi OCR si abbinano ai prodotti con una ricerca lato
// server (tutto il catalogo), e si può scegliere un altro prodotto esistente.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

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

import { runOcr } from '../../repositories/documentOcrRepository';
import { listProductsFromBackend } from '../../repositories/productRepository';
import { DocumentReviewPanel } from './DocumentReviewPanel';

const list = vi.mocked(listProductsFromBackend);

beforeEach(() => {
  list.mockReset();
  vi.mocked(runOcr).mockResolvedValue({
    rawText: '',
    ocrHeaderJson: JSON.stringify({ confidence: 'high' }),
    ocrItemsJson: JSON.stringify([
      { productName: 'Zucchero di canna', quantity: 2, unit: 'kg', confidence: 'high', fieldConfidence: {} },
      { productName: 'Articolo mai visto', quantity: 1, unit: 'pz', confidence: 'high', fieldConfidence: {} },
    ]),
    ocrEngine: 'paddleocr',
    ocrProcessingMs: 10,
  } as never);
});
afterEach(() => cleanup());

describe('DocumentReviewPanel: abbinamento prodotti lato server', () => {
  it('cerca ogni nome OCR nel backend e propone anche un prodotto oltre le prime 50 righe', async () => {
    list.mockImplementation(async (filter?: any) =>
      filter?.search === 'Zucchero di canna' ? [{ id: 3812, name: 'Zucchero di canna', defaultUnit: 'kg' }] : [],
    );
    render(<DocumentReviewPanel documentId={9} />);
    fireEvent.click(screen.getByRole('button', { name: /OCR/ }));

    const suggestion = await screen.findByRole('button', { name: 'Usa prodotto esistente: Zucchero di canna' });
    expect(list).toHaveBeenCalledWith({ search: 'Zucchero di canna', limit: 20 });
    expect(list).toHaveBeenCalledWith({ search: 'Articolo mai visto', limit: 20 });
    expect(list).not.toHaveBeenCalledWith(undefined);
    expect(screen.getAllByRole('button', { name: /Usa prodotto esistente/ })).toHaveLength(1);

    fireEvent.click(suggestion);
    expect(screen.getByTestId('review-product-0')).toHaveTextContent('Zucchero di canna');
    // "Modifica" toglie il prodotto e riapre la ricerca, invece di riassegnare lo stesso.
    fireEvent.click(screen.getByRole('button', { name: 'Modifica' }));
    await waitFor(() => expect(screen.queryByTestId('review-product-0')).toBeNull());
    expect(screen.getByLabelText('Cerca prodotto esistente, riga 1')).toBeInTheDocument();
  });

  it('ricerca non riuscita (429): lo dice con le righe, non insiste da sola e "Riprova" la ripete (D57)', async () => {
    list.mockRejectedValue(Object.assign(new Error('429'), { response: { status: 429, data: '<html></html>' } }));
    render(<DocumentReviewPanel documentId={9} />);
    fireEvent.click(screen.getByRole('button', { name: /OCR/ }));

    const alert = await screen.findByTestId('review-match-error');
    expect(alert).toHaveTextContent('Ricerca dei prodotti non riuscita per le righe 1, 2');
    expect(alert).toHaveTextContent('Troppe richieste in poco tempo');
    // Dopo il primo 429 non si cercano gli altri nomi, e la ricerca non riparte da sola.
    await new Promise((r) => setTimeout(r, 700));
    expect(list).toHaveBeenCalledTimes(1);

    list.mockImplementation(async (filter?: any) =>
      filter?.search === 'Zucchero di canna' ? [{ id: 3812, name: 'Zucchero di canna', defaultUnit: 'kg' }] : [],
    );
    fireEvent.click(screen.getByRole('button', { name: 'Riprova la ricerca' }));
    expect(await screen.findByRole('button', { name: 'Usa prodotto esistente: Zucchero di canna' })).toBeInTheDocument();
    expect(screen.queryByTestId('review-match-error')).toBeNull();
  });

  it('prima ricerca rifiutata (429): correggere il nome fa una sola ricerca, a digitazione ferma', async () => {
    list.mockRejectedValue(Object.assign(new Error('429'), { response: { status: 429, data: '<html></html>' } }));
    render(<DocumentReviewPanel documentId={9} />);
    fireEvent.click(screen.getByRole('button', { name: /OCR/ }));
    await screen.findByTestId('review-match-error');
    expect(list).toHaveBeenCalledTimes(1);

    let name = 'Articolo mai visto';
    for (const letter of '-bio') {
      fireEvent.change(screen.getAllByDisplayValue(name)[0], { target: { value: name + letter } });
      name += letter;
      await new Promise((r) => setTimeout(r, 60));
    }
    expect(list).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(list).toHaveBeenLastCalledWith({ search: 'Articolo mai visto-bio', limit: 20 });
  });

  it('una sola ricerca non riuscita (500): le altre righe si abbinano lo stesso', async () => {
    list.mockImplementation(async (filter?: any) => {
      if (filter?.search === 'Zucchero di canna') return [{ id: 3812, name: 'Zucchero di canna', defaultUnit: 'kg' }];
      throw Object.assign(new Error('500'), { response: { status: 500, data: {} } });
    });
    render(<DocumentReviewPanel documentId={9} />);
    fireEvent.click(screen.getByRole('button', { name: /OCR/ }));
    expect(await screen.findByRole('button', { name: 'Usa prodotto esistente: Zucchero di canna' })).toBeInTheDocument();
    expect(screen.getByTestId('review-match-error')).toHaveTextContent('non riuscita per la riga 2');
  });
});
