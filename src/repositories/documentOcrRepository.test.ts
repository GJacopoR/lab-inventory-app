import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
  },
}));

import apiClient from '../api/client';
import {
  runOcr,
  getOcrResult,
  saveReview,
  getReview,
  createLots,
  OCR_EXTRACT_TIMEOUT_MS,
} from './documentOcrRepository';

const mockPost = vi.mocked(apiClient.post);
const mockGet = vi.mocked(apiClient.get);
const mockPut = vi.mocked(apiClient.put);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('documentOcrRepository', () => {
  const documentId = 7;

  describe('runOcr', () => {
    it('chiama POST /documents/{id}/ocr con timeout 75 s', async () => {
      mockPost.mockResolvedValue({ data: { id: documentId, status: 'ocr_done' } } as any);

      const result = await runOcr(documentId);

      expect(mockPost).toHaveBeenCalledWith(`/documents/${documentId}/ocr`, {}, expect.objectContaining({ timeout: OCR_EXTRACT_TIMEOUT_MS }));
      expect(result.id).toBe(documentId);
    });

    it('converte la risposta snake_case del backend (DocumentResponse) in OCRRunResponse', async () => {
      const items = [{ productName: 'Olio', quantity: 5, unit: 'kg' }];
      mockPost.mockResolvedValue({
        data: {
          id: documentId,
          status: 'ocr_done',
          raw_text: 'testo',
          ocr_header_json: JSON.stringify({ documentNumber: 'D-1' }),
          ocr_items_json: JSON.stringify(items),
          ocr_engine: 'paddleocr',
          ocr_processing_ms: 900,
          ocr_error: null,
        },
      } as any);

      const result = await runOcr(documentId);

      expect(result).toEqual({
        id: documentId,
        status: 'ocr_done',
        rawText: 'testo',
        ocrHeaderJson: JSON.stringify({ documentNumber: 'D-1' }),
        ocrItemsJson: JSON.stringify(items),
        ocrEngine: 'paddleocr',
        ocrProcessingMs: 900,
        ocrError: null,
      });
      expect(JSON.parse(result.ocrItemsJson!)).toHaveLength(1);
    });

    it('propaga errore 404', async () => {
      const err: any = new Error('Not found');
      err.response = { status: 404, data: { detail: 'Documento non trovato' } };
      mockPost.mockRejectedValue(err);

      await expect(runOcr(documentId)).rejects.toMatchObject({ response: { status: 404 } });
    });

    it('propaga errore 409 (OCR già in corso)', async () => {
      const err: any = new Error('Conflict');
      err.response = { status: 409, data: { detail: 'OCR già in corso' } };
      mockPost.mockRejectedValue(err);

      await expect(runOcr(documentId)).rejects.toMatchObject({ response: { status: 409 } });
    });

    it('propaga errore 422 (file non elaborabile)', async () => {
      const err: any = new Error('Unprocessable');
      err.response = { status: 422, data: { detail: 'File non elaborabile' } };
      mockPost.mockRejectedValue(err);

      await expect(runOcr(documentId)).rejects.toMatchObject({ response: { status: 422 } });
    });

    it('propaga errore 502 (servizio OCR non raggiungibile)', async () => {
      const err: any = new Error('Bad Gateway');
      err.response = { status: 502, data: { detail: 'Servizio OCR non raggiungibile' } };
      mockPost.mockRejectedValue(err);

      await expect(runOcr(documentId)).rejects.toMatchObject({ response: { status: 502 } });
    });

    it('propaga errore 504 (timeout OCR)', async () => {
      const err: any = new Error('Gateway Timeout');
      err.response = { status: 504, data: { detail: 'Timeout nell\'elaborazione OCR' } };
      mockPost.mockRejectedValue(err);

      await expect(runOcr(documentId)).rejects.toMatchObject({ response: { status: 504 } });
    });
  });

  describe('getOcrResult', () => {
    it('chiama GET /documents/{id}/ocr/result', async () => {
      mockGet.mockResolvedValue({
        data: { rawText: 'DDT-001', header: {}, items: [], engine: 'paddleocr', processingTimeMs: 100 },
      } as any);

      const result = await getOcrResult(documentId);

      expect(mockGet).toHaveBeenCalledWith(`/documents/${documentId}/ocr/result`);
      expect(result.rawText).toBe('DDT-001');
    });

    it('propaga errore 404 quando nessun risultato OCR', async () => {
      const err: any = new Error('Not found');
      err.response = { status: 404, data: { detail: 'Nessun risultato OCR' } };
      mockGet.mockRejectedValue(err);

      await expect(getOcrResult(documentId)).rejects.toMatchObject({ response: { status: 404 } });
    });
  });

  describe('saveReview', () => {
    it('chiama PUT /documents/{id}/review con header, items e version', async () => {
      mockPut.mockResolvedValue({ data: { id: documentId, status: 'reviewed' } } as any);

      const payload = {
        header: { documentNumber: 'DDT-001' },
        items: [{ productName: 'Branzino', quantity: 10, unit: 'kg' }],
        version: 0,
      };
      await saveReview(documentId, payload as any);

      expect(mockPut).toHaveBeenCalledWith(`/documents/${documentId}/review`, payload);
    });

    it('propaga errore 409 (versione obsoleta)', async () => {
      const err: any = new Error('Conflict');
      err.response = { status: 409, data: { detail: 'Versione obsoleta' } };
      mockPut.mockRejectedValue(err);

      await expect(saveReview(documentId, {} as any)).rejects.toMatchObject({ response: { status: 409 } });
    });

    it('propaga errore 422 (payload non valido)', async () => {
      const err: any = new Error('Unprocessable');
      err.response = { status: 422, data: { detail: 'Struttura request non valida' } };
      mockPut.mockRejectedValue(err);

      await expect(saveReview(documentId, {} as any)).rejects.toMatchObject({ response: { status: 422 } });
    });
  });

  describe('getReview', () => {
    it('chiama GET /documents/{id}/review', async () => {
      mockGet.mockResolvedValue({
        data: { header: {}, items: [], version: 1, reviewedAt: '2026-01-01T00:00:00Z', reviewedBy: 1 },
      } as any);

      const result = await getReview(documentId);

      expect(mockGet).toHaveBeenCalledWith(`/documents/${documentId}/review`);
      expect(result.version).toBe(1);
    });

    it('propaga errore 404 quando nessuna review', async () => {
      const err: any = new Error('Not found');
      err.response = { status: 404, data: { detail: 'Nessuna review salvata' } };
      mockGet.mockRejectedValue(err);

      await expect(getReview(documentId)).rejects.toMatchObject({ response: { status: 404 } });
    });
  });

  describe('createLots', () => {
    it('chiama POST /documents/{id}/create-lots con payload', async () => {
      mockPost.mockResolvedValue({
        data: { documentId, status: 'linked', createdProducts: [], createdLots: [], createdMovements: [] },
      } as any);

      const payload = { items: [{ lineIndex: 0, productId: 42, lotNumber: 'LOT-001', quantity: 10, unit: 'kg' }] };
      const result = await createLots(documentId, payload as any);

      expect(mockPost).toHaveBeenCalledWith(`/documents/${documentId}/create-lots`, payload);
      expect(result.status).toBe('linked');
    });

    it('propaga errore 409 (documento non in stato reviewed)', async () => {
      const err: any = new Error('Conflict');
      err.response = { status: 409, data: { detail: 'Documento non in stato reviewed' } };
      mockPost.mockRejectedValue(err);

      await expect(createLots(documentId, {} as any)).rejects.toMatchObject({ response: { status: 409 } });
    });

    it('propaga errore 422 (regole di business per riga)', async () => {
      const err: any = new Error('Unprocessable');
      err.response = { status: 422, data: { detail: 'quantità non valida', lineIndex: 0 } };
      mockPost.mockRejectedValue(err);

      await expect(createLots(documentId, {} as any)).rejects.toMatchObject({
        response: { status: 422, data: { lineIndex: 0 } },
      });
    });
  });

  it('OCR_EXTRACT_TIMEOUT_MS è 75_000', () => {
    expect(OCR_EXTRACT_TIMEOUT_MS).toBe(75_000);
  });
});
