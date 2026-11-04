import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useOCRReview } from './useOCRReview';
import { extractOCR } from '../services/ocrApi';
import { getOCRErrorMessage, isOCRErrorRetryable } from '../services/ocrApi';
import type { OCRExtractResponse, DocumentLineItem, OCRHeader } from '../../docs/ocr-api-types';

// Mock only extractOCR, use actual getOCRErrorMessage and isOCRErrorRetryable
vi.mock('../services/ocrApi', async () => {
  const actual = await vi.importActual('../services/ocrApi');
  return {
    ...actual,
    extractOCR: vi.fn(),
  };
});

const mockFile = new File(['test'], 'test.pdf', { type: 'application/pdf' });

const mockOCRResponse: OCRExtractResponse = {
  rawText: 'DDT-2024-001\nEurofish Napoli S.r.l.\n15/01/2024\nBranzino fresco 10.5 kg LOT-20240115-001 2024-01-22\nOrata 5 kg',
  header: {
    documentNumber: 'DDT-2024-001',
    documentDate: '2024-01-15',
    supplierName: 'Eurofish Napoli S.r.l.',
    supplierConfidence: 'high',
    supplierNeedsReview: false,
    supplierSource: 'explicit',
    recipientName: 'Eurofish Napoli S.r.l.',
    recipientConfidence: 'high',
    documentLotCode: 'LOT-20240115-001',
    documentLotCodeSource: 'explicit',
    documentLotCodeNeedsReview: false,
    notes: 'Consegna urgente',
    needsReview: false,
  },
  items: [
    {
      id: 'item-1',
      productName: 'Branzino fresco',
      quantity: 10.5,
      unit: 'kg',
      lotCode: 'LOT-20240115-001',
      lotCodeSource: 'item',
      lotCodeNeedsReview: false,
      suggestedLotCode: 'DDT-2024-001',
      suggestedLotCodeSource: 'document-number',
      expiryDate: '2024-01-22',
      notes: '',
      confidence: 'high',
      needsReview: false,
      reviewReasons: null,
      reviewCodes: null,
      reviewMessages: null,
    },
    {
      id: 'item-2',
      productName: 'Orata',
      quantity: 5,
      unit: 'kg',
      lotCode: null,
      lotCodeSource: 'missing',
      lotCodeNeedsReview: true,
      suggestedLotCode: 'DDT-2024-001',
      suggestedLotCodeSource: 'document-number',
      expiryDate: null,
      notes: 'Quantità illeggibile',
      confidence: 'low',
      needsReview: true,
      reviewReasons: ['Quantità mancante', 'Unità non rilevata'],
      reviewCodes: ['MISSING_QUANTITY', 'MISSING_UNIT'],
      reviewMessages: ['La colonna quantità non è chiara. Controlla quantità e unità.'],
    },
  ],
  engine: 'paddleocr',
  processingTimeMs: 12450,
};

describe('useOCRReview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('FormData construction', () => {
    it('calls extractOCR with the selected file', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(extractOCR).toHaveBeenCalledTimes(1);
      expect(extractOCR).toHaveBeenCalledWith(mockFile, expect.any(AbortSignal));
    });

    it('does not call extractOCR if no file is selected', async () => {
      const { result } = renderHook(() => useOCRReview());

      await act(async () => {
        await result.current.startOCR();
      });

      expect(extractOCR).not.toHaveBeenCalled();
    });
  });

  describe('loading state and duplicate submit blocking', () => {
    it('sets status to processing during OCR', async () => {
      let resolveResponse: (value: OCRExtractResponse) => void;
      const promise = new Promise<OCRExtractResponse>((resolve) => {
        resolveResponse = resolve;
      });
      vi.mocked(extractOCR).mockReturnValue(promise);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      act(() => {
        result.current.startOCR();
      });

      // State transitions to 'processing' immediately (batched updates)
      expect(result.current.state.status).toBe('processing');

      await act(async () => {
        resolveResponse!(mockOCRResponse);
        await promise;
      });

      expect(result.current.state.status).toBe('ready');
    });

    it('blocks duplicate OCR calls while processing', async () => {
      let resolveResponse: (value: OCRExtractResponse) => void;
      const promise = new Promise<OCRExtractResponse>((resolve) => {
        resolveResponse = resolve;
      });
      vi.mocked(extractOCR).mockReturnValue(promise);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      // Start first OCR
      act(() => {
        result.current.startOCR();
      });

      // Try to start second OCR while first is processing
      await act(async () => {
        await result.current.startOCR();
      });

      // Should only have called extractOCR once
      expect(extractOCR).toHaveBeenCalledTimes(1);
    });

    it('allows new OCR after previous completes', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(extractOCR).toHaveBeenCalledTimes(1);

      // Reset and try again
      act(() => {
        result.current.reset();
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(extractOCR).toHaveBeenCalledTimes(2);
    });
  });

  describe('rendering reliable item', () => {
    it('returns items with correct structure after successful OCR', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(result.current.state.items).toHaveLength(2);
      expect(result.current.state.items[0]).toMatchObject({
        id: 'item-1',
        productName: 'Branzino fresco',
        quantity: 10.5,
        unit: 'kg',
        confidence: 'high',
        needsReview: false,
      });
      expect(result.current.state.items[0].originalValues).toEqual(
        expect.objectContaining({
          productName: 'Branzino fresco',
          quantity: 10.5,
        })
      );
      expect(result.current.state.items[0].isModified).toBe(false);
    });
  });

  describe('rendering item with needsReview and reviewReasons', () => {
    it('correctly identifies items needing review with reasons', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      const needsReviewItem = result.current.state.items[1];
      expect(needsReviewItem.needsReview).toBe(true);
      expect(needsReviewItem.reviewReasons).toEqual(['Quantità mancante', 'Unità non rilevata']);
      expect(needsReviewItem.confidence).toBe('low');
    });

    it('correctly renders reviewMessages as user-facing text', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      const needsReviewItem = result.current.state.items[1];
      expect(needsReviewItem.reviewMessages).toEqual(['La colonna quantità non è chiara. Controlla quantità e unità.']);
      expect(needsReviewItem.reviewCodes).toEqual(['MISSING_QUANTITY', 'MISSING_UNIT']);
    });

    it('computes hasItemsNeedingReview correctly', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(result.current.hasItemsNeedingReview).toBe(true);
      expect(result.current.itemsNeedingReviewCount).toBe(1);
    });

    it('computes headerNeedsReview correctly', async () => {
      const responseWithHeaderReview = {
        ...mockOCRResponse,
        header: { ...mockOCRResponse.header, needsReview: true },
      };
      vi.mocked(extractOCR).mockResolvedValue(responseWithHeaderReview);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(result.current.headerNeedsReview).toBe(true);
    });

    it('computes totalReviewCount including header and line flags', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      // Header needsReview: false, supplierNeedsReview: false, documentLotCodeNeedsReview: false = 0
      // Items: 1 needsReview (lotCodeNeedsReview is NOT counted separately) = 1
      expect(result.current.totalReviewCount).toBe(1);
    });

    it('computes totalReviewCount with header supplierNeedsReview', async () => {
      const responseWithSupplierReview = {
        ...mockOCRResponse,
        header: { ...mockOCRResponse.header, supplierNeedsReview: true },
      };
      vi.mocked(extractOCR).mockResolvedValue(responseWithSupplierReview);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      // Header: supplierNeedsReview = 1
      // Items: 1 needsReview (lotCodeNeedsReview is NOT counted separately) = 1
      // Total = 2
      expect(result.current.totalReviewCount).toBe(2);
    });
  });

  describe('rendering supplier and recipient fields', () => {
    it('includes supplierName, supplierConfidence, supplierNeedsReview in header', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(result.current.state.header.supplierName).toBe('Eurofish Napoli S.r.l.');
      expect(result.current.state.header.supplierConfidence).toBe('high');
      expect(result.current.state.header.supplierNeedsReview).toBe(false);
      expect(result.current.state.header.supplierSource).toBe('explicit');
    });

    it('includes recipientName and recipientConfidence in header', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(result.current.state.header.recipientName).toBe('Eurofish Napoli S.r.l.');
      expect(result.current.state.header.recipientConfidence).toBe('high');
    });

    it('handles null recipient fields correctly', async () => {
      const responseWithNullRecipient = {
        ...mockOCRResponse,
        header: { ...mockOCRResponse.header, recipientName: null, recipientConfidence: null },
      };
      vi.mocked(extractOCR).mockResolvedValue(responseWithNullRecipient);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(result.current.state.header.recipientName).toBeNull();
      expect(result.current.state.header.recipientConfidence).toBeNull();
    });
  });

  describe('rendering lot code fields', () => {
    it('includes lotCodeSource and lotCodeNeedsReview in items', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      const itemWithLot = result.current.state.items[0];
      const itemMissingLot = result.current.state.items[1];

      expect(itemWithLot.lotCodeSource).toBe('item');
      expect(itemWithLot.lotCodeNeedsReview).toBe(false);

      expect(itemMissingLot.lotCodeSource).toBe('missing');
      expect(itemMissingLot.lotCodeNeedsReview).toBe(true);
    });

    it('includes suggestedLotCode and suggestedLotCodeSource in items', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      const item = result.current.state.items[0];
      expect(item.suggestedLotCode).toBe('DDT-2024-001');
      expect(item.suggestedLotCodeSource).toBe('document-number');
    });

    it('applySuggestedLotCode copies suggestedLotCode to lotCode locally', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      const item = result.current.state.items[1]; // item-2 has null lotCode
      expect(item.lotCode).toBeNull();
      expect(item.suggestedLotCode).toBe('DDT-2024-001');

      act(() => {
        result.current.applySuggestedLotCode(item.id);
      });

      const updatedItem = result.current.state.items.find(i => i.id === item.id)!;
      expect(updatedItem.lotCode).toBe('DDT-2024-001');
      expect(updatedItem.isModified).toBe(true);
      // Original value preserved
      expect(updatedItem.originalValues.lotCode).toBeNull();
    });

    it('applySuggestedLotCode does nothing if no suggestedLotCode', async () => {
      const responseNoSuggested = {
        ...mockOCRResponse,
        items: [
          {
            ...mockOCRResponse.items[0],
            suggestedLotCode: null,
            suggestedLotCodeSource: null,
          },
        ],
      };
      vi.mocked(extractOCR).mockResolvedValue(responseNoSuggested);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      act(() => {
        result.current.applySuggestedLotCode(result.current.state.items[0].id);
      });

      // Should not change anything
      expect(result.current.state.items[0].lotCode).toBe('LOT-20240115-001');
      expect(result.current.state.items[0].isModified).toBe(false);
    });
  });

  describe('nullable fields displayed/editable without errors', () => {
    it('handles null lotCode, expiryDate, notes correctly', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      const itemWithNulls = result.current.state.items[1];
      expect(itemWithNulls.lotCode).toBeNull();
      expect(itemWithNulls.expiryDate).toBeNull();
      expect(itemWithNulls.notes).toBe('Quantità illeggibile');

      // Should be able to update null fields without errors
      act(() => {
        result.current.updateItem(itemWithNulls.id, 'lotCode', 'NEW-LOT-123');
        result.current.updateItem(itemWithNulls.id, 'expiryDate', '2024-12-31');
        result.current.updateItem(itemWithNulls.id, 'notes', 'Updated notes');
      });

      const updatedItem = result.current.state.items.find(i => i.id === itemWithNulls.id)!;
      expect(updatedItem.lotCode).toBe('NEW-LOT-123');
      expect(updatedItem.expiryDate).toBe('2024-12-31');
      expect(updatedItem.notes).toBe('Updated notes');
    });

    it('handles null header fields correctly', async () => {
      const responseWithNullHeader = {
        ...mockOCRResponse,
        header: {
          documentNumber: null,
          documentDate: null,
          supplierName: null,
          supplierConfidence: null,
          supplierNeedsReview: false,
          supplierSource: null,
          recipientName: null,
          recipientConfidence: null,
          documentLotCode: null,
          documentLotCodeSource: null,
          documentLotCodeNeedsReview: false,
          notes: null,
          needsReview: true,
        },
      };
      vi.mocked(extractOCR).mockResolvedValue(responseWithNullHeader);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(result.current.state.header.documentNumber).toBeNull();
      expect(result.current.state.header.documentDate).toBeNull();
      expect(result.current.state.header.supplierName).toBeNull();
      expect(result.current.state.header.notes).toBeNull();

      // Should be able to update null header fields
      act(() => {
        result.current.updateHeader('documentNumber', 'NEW-DOC-001');
        result.current.updateHeader('supplierName', 'New Supplier');
      });

      expect(result.current.state.header.documentNumber).toBe('NEW-DOC-001');
      expect(result.current.state.header.supplierName).toBe('New Supplier');
    });
  });

  describe('HTTP error handling', () => {
    it('handles 400 error (invalid file)', async () => {
      vi.mocked(extractOCR).mockRejectedValue(new Error('400: Invalid file'));

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(result.current.state.status).toBe('error');
      expect(result.current.state.error).toContain('File non valido');
      expect(result.current.state.selectedFile).toBe(mockFile); // File kept for retry
    });

    it('handles 422 error (unprocessable)', async () => {
      vi.mocked(extractOCR).mockRejectedValue(new Error('422: Unprocessable'));

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(result.current.state.status).toBe('error');
      expect(result.current.state.error).toContain('non può essere elaborato');
    });

    it('handles 500 error (internal server error)', async () => {
      vi.mocked(extractOCR).mockRejectedValue(new Error('500: Internal server error'));

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(result.current.state.status).toBe('error');
      expect(result.current.state.error).toContain('Errore del server OCR');
    });

    it('handles network error', async () => {
      vi.mocked(extractOCR).mockRejectedValue(new Error('Network error: Failed to fetch'));

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      expect(result.current.state.status).toBe('error');
      expect(result.current.state.error).toContain('Impossibile raggiungere il servizio OCR');
    });
  });

  describe('local modifications without mutating original OCR payload', () => {
    it('tracks modifications separately from original values', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      const item = result.current.state.items[0];
      const originalProductName = item.productName;
      const originalQuantity = item.quantity;

      // Modify the item
      act(() => {
        result.current.updateItem(item.id, 'productName', 'Branzino modificato');
        result.current.updateItem(item.id, 'quantity', 15);
      });

      const updatedItem = result.current.state.items.find(i => i.id === item.id)!;
      expect(updatedItem.productName).toBe('Branzino modificato');
      expect(updatedItem.quantity).toBe(15);
      expect(updatedItem.isModified).toBe(true);

      // Original values should be preserved
      expect(updatedItem.originalValues.productName).toBe(originalProductName);
      expect(updatedItem.originalValues.quantity).toBe(originalQuantity);
    });

    it('tracks header modifications separately', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      const originalDocNumber = result.current.state.header.documentNumber;

      act(() => {
        result.current.updateHeader('documentNumber', 'MODIFIED-DOC-001');
      });

      expect(result.current.state.header.documentNumber).toBe('MODIFIED-DOC-001');
      expect(result.current.state.header.isModified).toBe(true);
      expect(result.current.state.header.originalValues.documentNumber).toBe(originalDocNumber);
    });

    it('does not mark as modified when setting same value', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      const item = result.current.state.items[0];

      act(() => {
        result.current.updateItem(item.id, 'productName', item.productName);
      });

      expect(result.current.state.items[0].isModified).toBe(false);
    });

    it('reset clears all modifications', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      act(() => {
        result.current.updateItem(result.current.state.items[0].id, 'productName', 'Modified');
      });

      act(() => {
        result.current.reset();
      });

      expect(result.current.state.status).toBe('idle');
      expect(result.current.state.items).toHaveLength(0);
      expect(result.current.state.rawText).toBe('');
    });
  });

  describe('responsive/mobile behavior', () => {
    it('provides items array for mobile card rendering', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      // Items should be in an array suitable for map() rendering
      expect(Array.isArray(result.current.state.items)).toBe(true);
      expect(result.current.state.items.length).toBeGreaterThan(0);

      // Each item should have all fields needed for mobile card display
      result.current.state.items.forEach(item => {
        expect(item).toHaveProperty('id');
        expect(item).toHaveProperty('productName');
        expect(item).toHaveProperty('quantity');
        expect(item).toHaveProperty('unit');
        expect(item).toHaveProperty('lotCode');
        expect(item).toHaveProperty('lotCodeSource');
        expect(item).toHaveProperty('lotCodeNeedsReview');
        expect(item).toHaveProperty('suggestedLotCode');
        expect(item).toHaveProperty('suggestedLotCodeSource');
        expect(item).toHaveProperty('expiryDate');
        expect(item).toHaveProperty('notes');
        expect(item).toHaveProperty('confidence');
        expect(item).toHaveProperty('needsReview');
        expect(item).toHaveProperty('reviewReasons');
        expect(item).toHaveProperty('reviewCodes');
        expect(item).toHaveProperty('reviewMessages');
      });
    });
  });

  describe('cancel functionality', () => {
    it('cancels ongoing OCR request', async () => {
      let abortSignal: AbortSignal;
      let abortFn: () => void;
      const promise = new Promise<OCRExtractResponse>((_, reject) => {
        const controller = new AbortController();
        abortSignal = controller.signal;
        abortFn = () => controller.abort();
        abortSignal.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
      vi.mocked(extractOCR).mockImplementation(() => promise);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      act(() => {
        result.current.startOCR();
      });

      await act(async () => {
        await Promise.resolve(); // Let it start
      });

      expect(result.current.state.status).toBe('processing');

      act(() => {
        abortFn(); // Trigger abort
        result.current.cancelOCR();
      });

      await act(async () => {
        await promise.catch(() => {}); // Wait for abort
      });

      expect(result.current.state.status).toBe('idle');
      expect(result.current.state.error).toBeUndefined();
    });
  });

  describe('applyGlobalLotCode', () => {
    it('applies global lot code only to eligible items (lotCode null, same suggestedLotCode, lotCodeSource !== item)', async () => {
      const responseWithMultipleMissingLots: OCRExtractResponse = {
        ...mockOCRResponse,
        items: [
          {
            id: 'item-1',
            productName: 'Product A',
            quantity: 10,
            unit: 'pz',
            lotCode: 'EXISTING-LOT',
            lotCodeSource: 'item',
            lotCodeNeedsReview: false,
            suggestedLotCode: 'DOC-001',
            suggestedLotCodeSource: 'document-number',
            expiryDate: null,
            notes: '',
            confidence: 'high',
            needsReview: false,
            reviewReasons: null,
            reviewCodes: null,
            reviewMessages: null,
          },
          {
            id: 'item-2',
            productName: 'Product B',
            quantity: 5,
            unit: 'pz',
            lotCode: null,
            lotCodeSource: 'missing',
            lotCodeNeedsReview: true,
            suggestedLotCode: 'DOC-001',
            suggestedLotCodeSource: 'document-number',
            expiryDate: null,
            notes: '',
            confidence: 'low',
            needsReview: true,
            reviewReasons: ['Lotto mancante'],
            reviewCodes: ['MISSING_LOT'],
            reviewMessages: ['Nessun lotto rilevato'],
          },
          {
            id: 'item-3',
            productName: 'Product C',
            quantity: 3,
            unit: 'pz',
            lotCode: null,
            lotCodeSource: 'missing',
            lotCodeNeedsReview: true,
            suggestedLotCode: 'DOC-001',
            suggestedLotCodeSource: 'document-number',
            expiryDate: null,
            notes: '',
            confidence: 'low',
            needsReview: true,
            reviewReasons: ['Lotto mancante'],
            reviewCodes: ['MISSING_LOT'],
            reviewMessages: ['Nessun lotto rilevato'],
          },
          {
            id: 'item-4',
            productName: 'Product D',
            quantity: 2,
            unit: 'pz',
            lotCode: null,
            lotCodeSource: 'missing',
            lotCodeNeedsReview: true,
            suggestedLotCode: 'OTHER-DOC',
            suggestedLotCodeSource: 'document-number',
            expiryDate: null,
            notes: '',
            confidence: 'low',
            needsReview: true,
            reviewReasons: ['Lotto mancante'],
            reviewCodes: ['MISSING_LOT'],
            reviewMessages: ['Nessun lotto rilevato'],
          },
        ],
      };
      vi.mocked(extractOCR).mockResolvedValue(responseWithMultipleMissingLots);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      // Apply global lot code to eligible items (item-2 and item-3 have same suggestedLotCode DOC-001)
      act(() => {
        result.current.applyGlobalLotCode('DOC-001', ['item-2', 'item-3']);
      });

      const updatedItem2 = result.current.state.items.find(i => i.id === 'item-2')!;
      const updatedItem3 = result.current.state.items.find(i => i.id === 'item-3')!;
      const unchangedItem1 = result.current.state.items.find(i => i.id === 'item-1')!;
      const unchangedItem4 = result.current.state.items.find(i => i.id === 'item-4')!;

      // Eligible items should have the lot code applied
      expect(updatedItem2.lotCode).toBe('DOC-001');
      expect(updatedItem3.lotCode).toBe('DOC-001');
      expect(updatedItem2.isModified).toBe(true);
      expect(updatedItem3.isModified).toBe(true);

      // Original values preserved
      expect(updatedItem2.originalValues.lotCode).toBeNull();
      expect(updatedItem3.originalValues.lotCode).toBeNull();

      // Non-eligible items unchanged
      expect(unchangedItem1.lotCode).toBe('EXISTING-LOT');
      expect(unchangedItem4.lotCode).toBeNull();

      // needsReview, reviewMessages, lotCodeNeedsReview preserved
      expect(updatedItem2.needsReview).toBe(true);
      expect(updatedItem2.reviewMessages).toEqual(['Nessun lotto rilevato']);
      expect(updatedItem2.lotCodeNeedsReview).toBe(true);
    });

    it('preserves originalValues and does not remove needsReview or reviewMessages when applying global lot code', async () => {
      const responseWithReview: OCRExtractResponse = {
        ...mockOCRResponse,
        items: [
          {
            id: 'item-1',
            productName: 'Product A',
            quantity: 10,
            unit: 'pz',
            lotCode: null,
            lotCodeSource: 'missing',
            lotCodeNeedsReview: true,
            suggestedLotCode: 'DOC-001',
            suggestedLotCodeSource: 'document-number',
            expiryDate: null,
            notes: '',
            confidence: 'low',
            needsReview: true,
            reviewReasons: ['Lotto mancante', 'Quantità inferita'],
            reviewCodes: ['MISSING_LOT', 'QUANTITY_INFERRED'],
            reviewMessages: ['Nessun lotto rilevato', 'Quantità calcolata da importo e prezzo'],
          },
        ],
      };
      vi.mocked(extractOCR).mockResolvedValue(responseWithReview);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      const itemBefore = result.current.state.items[0];
      expect(itemBefore.lotCode).toBeNull();
      expect(itemBefore.needsReview).toBe(true);
      expect(itemBefore.reviewMessages).toEqual(['Nessun lotto rilevato', 'Quantità calcolata da importo e prezzo']);
      expect(itemBefore.lotCodeNeedsReview).toBe(true);

      act(() => {
        result.current.applyGlobalLotCode('DOC-001', ['item-1']);
      });

      const itemAfter = result.current.state.items[0];
      expect(itemAfter.lotCode).toBe('DOC-001');
      expect(itemAfter.isModified).toBe(true);
      // Original value preserved
      expect(itemAfter.originalValues.lotCode).toBeNull();
      // needsReview preserved
      expect(itemAfter.needsReview).toBe(true);
      // reviewMessages preserved
      expect(itemAfter.reviewMessages).toEqual(['Nessun lotto rilevato', 'Quantità calcolata da importo e prezzo']);
      // lotCodeNeedsReview preserved
      expect(itemAfter.lotCodeNeedsReview).toBe(true);
    });
  });

  describe('unit_inferred_or_uncertain handling', () => {
    it('detects unit_inferred_or_uncertain reviewCode in items', async () => {
      const responseWithUnitUncertain: OCRExtractResponse = {
        ...mockOCRResponse,
        items: [
          {
            id: 'item-1',
            productName: 'BASILICO',
            quantity: 10,
            unit: 'pz',
            lotCode: null,
            lotCodeSource: 'missing',
            lotCodeNeedsReview: true,
            suggestedLotCode: 'DOC-001',
            suggestedLotCodeSource: 'document-number',
            expiryDate: null,
            notes: '',
            confidence: 'low',
            needsReview: true,
            reviewReasons: ['Lotto mancante', 'Unità non rilevata'],
            reviewCodes: ['MISSING_LOT', 'unit_inferred_or_uncertain'],
            reviewMessages: ['Nessun lotto specifico rilevato.', "L'unità di misura non è stata letta con certezza. Seleziona l'unità corretta."],
          },
        ],
      };
      vi.mocked(extractOCR).mockResolvedValue(responseWithUnitUncertain);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      const item = result.current.state.items[0];
      expect(item.reviewCodes).toContain('unit_inferred_or_uncertain');
      expect(item.unit).toBe('pz');
      expect(item.needsReview).toBe(true);
    });
  });

  describe('anomaly summary computations', () => {
    it('computes totalReviewCount including header and line anomalies', async () => {
      const responseWithHeaderAndLineAnomalies: OCRExtractResponse = {
        ...mockOCRResponse,
        header: {
          ...mockOCRResponse.header,
          needsReview: true,
          supplierNeedsReview: true,
          documentLotCodeNeedsReview: false,
        },
        items: [
          {
            ...mockOCRResponse.items[0],
            needsReview: true,
            lotCodeNeedsReview: true,
          },
          {
            ...mockOCRResponse.items[1],
            needsReview: false,
            lotCodeNeedsReview: false,
          },
        ],
      };
      vi.mocked(extractOCR).mockResolvedValue(responseWithHeaderAndLineAnomalies);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      // Header: needsReview(1) + supplierNeedsReview(1) + documentLotCodeNeedsReview(0) = 2
      // Items: item-1 needsReview(1) (lotCodeNeedsReview NOT counted separately) = 1, item-2 = 0
      // Total = 3
      expect(result.current.totalReviewCount).toBe(3);
      expect(result.current.headerNeedsReview).toBe(true);
      expect(result.current.itemsNeedingReviewCount).toBe(1);
    });
  });

  describe('reset behavior with unsaved changes', () => {
    it('reset clears all state including isDocumentSaved would be handled by parent', async () => {
      vi.mocked(extractOCR).mockResolvedValue(mockOCRResponse);

      const { result } = renderHook(() => useOCRReview());

      act(() => {
        result.current.selectFile(mockFile);
      });

      await act(async () => {
        await result.current.startOCR();
      });

      // Make some modifications
      act(() => {
        result.current.updateItem(result.current.state.items[0].id, 'productName', 'Modified');
      });

      expect(result.current.state.items[0].isModified).toBe(true);

      act(() => {
        result.current.reset();
      });

      expect(result.current.state.status).toBe('idle');
      expect(result.current.state.items).toHaveLength(0);
      expect(result.current.state.rawText).toBe('');
    });
  });
});