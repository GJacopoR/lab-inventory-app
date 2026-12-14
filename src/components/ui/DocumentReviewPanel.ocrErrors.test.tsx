// D42: errori OCR con messaggi distinti, "Riprova OCR" che rilancia davvero l'OCR ed
// eliminazione del documento rimasto in ocr_error.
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
  listProductsFromBackend: vi.fn(async () => []),
  getProductFromBackend: vi.fn(),
}));
vi.mock('../../repositories/documentRepository', () => ({ deleteDocumentBackend: vi.fn() }));

import { runOcr } from '../../repositories/documentOcrRepository';
import { deleteDocumentBackend } from '../../repositories/documentRepository';
import { DocumentReviewPanel } from './DocumentReviewPanel';

const httpError = (status?: number, detail?: unknown) =>
  Object.assign(new Error(`HTTP ${status}`), status === undefined ? {} : { response: { status, data: { detail } } });

beforeEach(() => {
  vi.mocked(runOcr).mockReset();
  vi.mocked(deleteDocumentBackend).mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ok = {
  rawText: 'x', ocrHeaderJson: JSON.stringify({}), ocrItemsJson: JSON.stringify([]), ocrEngine: 'paddleocr', ocrProcessingMs: 5,
} as never;

describe('DocumentReviewPanel: errori OCR (D42)', () => {
  it.each([
    [httpError(422, 'Immagine troppo grande per l\'OCR (200 megapixel): caricala a una risoluzione minore'), 'Il file non può essere elaborato dall\'OCR: Immagine troppo grande per l\'OCR (200 megapixel)'],
    [httpError(502, 'Il servizio OCR non è riuscito a elaborare il documento.'), 'Il servizio OCR non è riuscito a elaborare il documento. Riprova'],
    [httpError(503, 'Servizio OCR non raggiungibile.'), 'Servizio OCR non raggiungibile: potrebbe essere in avvio o fermo.'],
    [httpError(504, 'Timeout nell\'elaborazione OCR.'), 'L\'OCR ha impiegato troppo tempo.'],
    [httpError(undefined), 'Server non raggiungibile: controlla la connessione e riprova.'],
  ])('messaggio distinto per %s', async (err, expected) => {
    vi.mocked(runOcr).mockRejectedValue(err);
    render(<DocumentReviewPanel documentId={3} />);
    fireEvent.click(screen.getByRole('button', { name: 'Analizza con OCR' }));
    expect(await screen.findByTestId('document-ocr-error')).toHaveTextContent(expected);
    expect(screen.getByTestId('document-ocr-error')).not.toHaveTextContent('Servizio temporaneamente non disponibile');
  });

  it('"Riprova OCR" rilancia l\'OCR sul server e, se riesce, passa alla revisione', async () => {
    vi.mocked(runOcr).mockRejectedValueOnce(httpError(502)).mockResolvedValueOnce(ok);
    render(<DocumentReviewPanel documentId={3} />);
    fireEvent.click(screen.getByRole('button', { name: 'Analizza con OCR' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Riprova OCR' }));
    await waitFor(() => expect(runOcr).toHaveBeenCalledTimes(2));
    expect(vi.mocked(runOcr).mock.calls[1][0]).toBe(3);
    await waitFor(() => expect(screen.queryByTestId('document-ocr-error')).toBeNull());
  });

  it('"Elimina documento" dopo un errore OCR: conferma, DELETE e onDeleted', async () => {
    vi.mocked(runOcr).mockRejectedValue(httpError(422, 'File too large'));
    vi.mocked(deleteDocumentBackend).mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onDeleted = vi.fn();
    render(<DocumentReviewPanel documentId={3} fileName="foto.jpg" onDeleted={onDeleted} />);
    fireEvent.click(screen.getByRole('button', { name: 'Analizza con OCR' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Elimina documento' }));
    expect(confirm).toHaveBeenCalledWith('Eliminare «foto.jpg»? Il file viene cancellato dal server.');
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(deleteDocumentBackend).toHaveBeenCalledWith(3);
  });

  it('eliminazione annullata: nessuna richiesta', async () => {
    vi.mocked(runOcr).mockRejectedValue(httpError(503));
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<DocumentReviewPanel documentId={3} onDeleted={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Analizza con OCR' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Elimina documento' }));
    expect(deleteDocumentBackend).not.toHaveBeenCalled();
  });
});
