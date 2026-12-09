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
});
