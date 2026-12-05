import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

// Mock AuthContext per controllare i permessi (useCapabilities).
vi.mock('../auth/AuthContext', () => ({
  useCapabilities: vi.fn(() => ({
    canRead: true,
    canCreate: true,
    canEdit: true,
    canDelete: true,
    canAccessSettings: true,
    canPrintLabels: true,
  })),
}));

// Mock navigatore online/offline.
vi.mock('../util/online', () => ({
  isOffline: vi.fn(() => false),
  apiErrorMessage: vi.fn((_e: any, fallback: string) => fallback),
}));

// Mock repository OCR (testato a parte in documentOcrRepository.test.ts).
// Factory inline: le funzioni mock sono create dentro vi.mock e accessibili
// tramite vi.mocked dopo l'import del modulo.
vi.mock('../repositories/documentOcrRepository', () => ({
  runOcr: vi.fn(),
  saveReview: vi.fn(),
  getReview: vi.fn(),
  createLots: vi.fn(),
}));

// Mock productRepository.
vi.mock('../repositories/productRepository', () => ({
  listProductsFromBackend: vi.fn(),
}));

import { useBackendDocumentReview } from './useBackendDocumentReview';
import {
  runOcr,
  saveReview as saveReviewApi,
  getReview,
  createLots,
} from '../repositories/documentOcrRepository';
import { useCapabilities } from '../auth/AuthContext';
import { isOffline } from '../util/online';
import { listProductsFromBackend } from '../repositories/productRepository';

const mockRunOcr = vi.mocked(runOcr);
const mockSaveReview = vi.mocked(saveReviewApi);
const mockGetReview = vi.mocked(getReview);
const mockCreateLots = vi.mocked(createLots);
const mockUseCapabilities = vi.mocked(useCapabilities);
const mockIsOfflineFn = vi.mocked(isOffline);
const mockListProducts = vi.mocked(listProductsFromBackend);

beforeEach(() => {
  vi.clearAllMocks();
  mockUseCapabilities.mockReturnValue({
    canRead: true,
    canCreate: true,
    canEdit: true,
    canDelete: true,
    canAccessSettings: true,
    canPrintLabels: true,
  });
  mockIsOfflineFn.mockReturnValue(false);
  mockRunOcr.mockResolvedValue({
    id: 7,
    status: 'ocr_done',
    ocrHeaderJson: JSON.stringify({ documentNumber: 'DDT-001' }),
    ocrItemsJson: JSON.stringify([{ productName: 'Branzino', quantity: 10, unit: 'kg' }]),
    ocrEngine: 'paddleocr',
    ocrProcessingMs: 100,
  });
  mockGetReview.mockResolvedValue({
    header: { documentNumber: 'DDT-001' },
    items: [{ productName: 'Branzino', quantity: 10, unit: 'kg' }],
    version: 1,
    reviewedAt: '2026-01-01T00:00:00Z',
    reviewedBy: 1,
  });
  mockListProducts.mockResolvedValue([]);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('useBackendDocumentReview', () => {
  it('runOcr imposta stato review con risultato OCR', async () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    await act(async () => {
      await result.current.runOcr(7);
    });
    expect(mockRunOcr).toHaveBeenCalledWith(7);
    expect(result.current.state.status).toBe('review');
    expect(result.current.state.ocrResult?.header).toEqual({ documentNumber: 'DDT-001' });
    expect(result.current.state.ocrResult?.items).toEqual([{ productName: 'Branzino', quantity: 10, unit: 'kg' }]);
    expect(result.current.state.error).toBeNull();
    // Dopo OCR la review e' inizializzata: "Salva revisione" e' abilitato.
    expect(result.current.state.review).not.toBeNull();
    expect(result.current.state.review?.version).toBe(0);
    expect(result.current.state.review?.header).toEqual({ documentNumber: 'DDT-001' });
    expect(result.current.state.review?.items).toEqual([{ productName: 'Branzino', quantity: 10, unit: 'kg' }]);
  });

  it('runOcr è bloccato per lettura (canCreate=false)', async () => {
    mockUseCapabilities.mockReturnValue({
      canRead: true,
      canCreate: false,
      canEdit: false,
      canDelete: false,
      canAccessSettings: false,
      canPrintLabels: false,
    });
    const { result } = renderHook(() => useBackendDocumentReview());
    await act(async () => {
      await result.current.runOcr(7);
    });
    expect(mockRunOcr).not.toHaveBeenCalled();
    expect(result.current.state.status).toBe('idle');
  });

  it('saveReview invia la version letta', async () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    mockSaveReview.mockResolvedValue({ id: 7, status: 'reviewed' });
    await act(async () => {
      await result.current.runOcr(7);
    });
    await act(async () => {
      await result.current.saveReview({ documentNumber: 'DDT-001' }, [], 3);
    });
    expect(mockSaveReview).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ version: 3 })
    );
    expect(result.current.state.status).toBe('review');
  });

  it('saveReview su 409 imposta conflitto e mantiene le modifiche locali', async () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    await act(async () => {
      await result.current.runOcr(7);
    });
    mockSaveReview.mockImplementation(async () => {
      throw { response: { status: 409, data: { detail: 'Versione obsoleta', version: 2 } } };
    });
    await act(async () => {
      await result.current.saveReview({ documentNumber: 'DDT-001' }, [], 0);
    });
    expect(result.current.state.status).toBe('review');
    expect(result.current.state.conflict).toEqual({ documentId: 7, version: 2 });
    expect(mockGetReview).not.toHaveBeenCalled();
  });

  it('saveReview su 409 senza versione nel dettaglio usa versione inviata', async () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    await act(async () => {
      await result.current.runOcr(7);
    });
    mockSaveReview.mockImplementation(async () => {
      throw { response: { status: 409, data: { detail: 'Versione obsoleta' } } };
    });
    await act(async () => {
      await result.current.saveReview({ documentNumber: 'DDT-001' }, [], 0);
    });
    expect(result.current.state.conflict).toEqual({ documentId: 7, version: 0 });
  });

  it('resolveConflictOverwrite riprova save con versione conflitto', async () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    await act(async () => {
      await result.current.runOcr(7);
    });
    (result.current.state as any).review = { header: { documentNumber: 'DDT-001' }, items: [], version: 0 };
    mockSaveReview
      .mockImplementationOnce(async () => {
        throw { response: { status: 409, data: { detail: 'x', version: 2 } } };
      })
      .mockResolvedValueOnce({ id: 7, status: 'reviewed' });
    await act(async () => {
      await result.current.saveReview({ documentNumber: 'DDT-001' }, [], 0);
    });
    expect(result.current.state.conflict).toEqual({ documentId: 7, version: 2 });
    await act(async () => {
      await result.current.resolveConflictOverwrite();
    });
    // L'ultima chiamata di saveReview deve usare la versione del conflitto (2).
    const calls = mockSaveReview.mock.calls;
    expect(calls[calls.length - 1][0]).toBe(7);
    expect(calls[calls.length - 1][1].version).toBe(2);
    expect(result.current.state.conflict).toBeNull();
  });

  it('resolveConflictLoadServer carica la versione del server', async () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    await act(async () => {
      await result.current.runOcr(7);
    });
    mockGetReview.mockResolvedValue({
      header: { documentNumber: 'DDT-001' },
      items: [],
      version: 5,
      reviewedAt: '2026-01-02T00:00:00Z',
      reviewedBy: 1,
    });
    (result.current.state as any).conflict = { documentId: 7, version: 2 };
    await act(async () => {
      await result.current.resolveConflictLoadServer();
    });
    expect(mockGetReview).toHaveBeenCalledWith(7);
    expect(result.current.state.review?.version).toBe(5);
    expect(result.current.state.conflict).toBeNull();
  });

  it('loadReview carica la review dal server', async () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    await act(async () => {
      await result.current.loadReview(7);
    });
    expect(mockGetReview).toHaveBeenCalledWith(7);
    expect(result.current.state.review?.version).toBe(1);
    expect(result.current.state.status).toBe('review');
  });

  it('createLots chiama l\'API e passa a linked dopo runOcr (documentId impostato)', async () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    await act(async () => {
      await result.current.runOcr(7);
    });
    mockCreateLots.mockResolvedValue({
      documentId: 7,
      status: 'linked',
      createdProducts: [],
      createdLots: [],
      createdMovements: [],
    });
    await act(async () => {
      await result.current.createLots({
        items: [{ lineIndex: 0, productId: 42, lotNumber: 'LOT-001', quantity: 10, unit: 'kg' }],
      });
    });
    expect(mockCreateLots).toHaveBeenCalledWith(
      7,
      { items: [{ lineIndex: 0, productId: 42, lotNumber: 'LOT-001', quantity: 10, unit: 'kg' }] },
    );
    expect(result.current.state.status).toBe('linked');
  });

  it('createLots fallisce se nessun documento selezionato', async () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    await expect(
      result.current.createLots({ items: [{ lineIndex: 0, productId: 42, lotNumber: 'LOT-001', quantity: 10, unit: 'kg' }] })
    ).rejects.toThrow('Nessun documento selezionato.');
    expect(mockCreateLots).not.toHaveBeenCalled();
  });

  it('matchProduct abbina per nome esatto nel catalogo prodotti', () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    (result.current.state as any).products = [{ id: 42, name: 'Branzino fresco', defaultUnit: 'kg' }];
    const match = result.current.matchProduct('Branzino fresco');
    expect(match).toEqual({ productId: 42, name: 'Branzino fresco', unit: 'kg' });
  });

  it('matchProduct restituisce null se nessun prodotto corrisponde', () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    (result.current.state as any).products = [{ id: 1, name: 'Zucchero', defaultUnit: 'kg' }];
    const match = result.current.matchProduct('Branzino fresco');
    expect(match).toBeNull();
  });

  it('runOcr quando offline imposta errore senza chiamare l\'API', async () => {
    mockIsOfflineFn.mockReturnValue(true);
    const { result } = renderHook(() => useBackendDocumentReview());
    await act(async () => {
      await result.current.runOcr(7);
    });
    expect(mockRunOcr).not.toHaveBeenCalled();
    expect(result.current.state.error).toContain('offline');
    expect(result.current.state.status).toBe('error');
  });

  it('runOcr su 502 porta lo stato a error con messaggio', async () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    mockRunOcr.mockRejectedValueOnce({
      response: { status: 502, data: { detail: 'Servizio OCR non raggiungibile' } },
    });
    await act(async () => {
      await result.current.runOcr(7);
    });
    expect(result.current.state.status).toBe('error');
    expect(result.current.state.error).toBe('Errore durante l\'esecuzione OCR.');
  });

  it('runOcr su 504 porta lo stato a error con messaggio timeout', async () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    mockRunOcr.mockRejectedValueOnce({
      response: { status: 504, data: { detail: 'Timeout nell\'elaborazione OCR' } },
    });
    await act(async () => {
      await result.current.runOcr(7);
    });
    expect(result.current.state.status).toBe('error');
    expect(result.current.state.error).toBe('Errore durante l\'esecuzione OCR.');
  });

  it('runOcr su errore di rete porta lo stato a error con fallback', async () => {
    const { result } = renderHook(() => useBackendDocumentReview());
    const netErr = new Error('Network Error');
    (netErr as any).response = undefined;
    mockRunOcr.mockRejectedValueOnce(netErr);
    await act(async () => {
      await result.current.runOcr(7);
    });
    expect(result.current.state.status).toBe('error');
    expect(result.current.state.error).toBe('Errore durante l\'esecuzione OCR.');
  });
});
