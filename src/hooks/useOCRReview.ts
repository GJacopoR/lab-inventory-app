/**
 * Hook for managing OCR review state
 * Handles file upload, backend OCR call, and in-memory review editing
 */

import { useState, useCallback, useRef, useEffect } from 'react';
import { extractOCR, getOCRErrorMessage, isOCRErrorRetryable } from '../services/ocrApi';
import type {
  OCRExtractResponse,
  DocumentLineItem,
  OCRHeader,
  ReviewLineItem,
  ReviewHeader,
  OCRReviewState,
} from '../../docs/ocr-api-types';

/** Convert backend response to review state with original values tracking */
function toReviewState(response: OCRExtractResponse, file: File): OCRReviewState {
  const reviewHeader: ReviewHeader = {
    ...response.header,
    originalValues: { ...response.header },
    isModified: false,
  };

  const reviewItems: ReviewLineItem[] = response.items.map((item: DocumentLineItem) => ({
    ...item,
    originalValues: { ...item },
    isModified: false,
  }));

  return {
    rawText: response.rawText,
    header: reviewHeader,
    items: reviewItems,
    engine: response.engine,
    processingTimeMs: response.processingTimeMs,
    status: 'ready',
    selectedFile: file,
  };
}

/** Create initial idle state */
function createIdleState(): OCRReviewState {
  return {
    rawText: '',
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
      needsReview: false,
      originalValues: {},
      isModified: false,
    },
    items: [],
    engine: 'paddleocr',
    processingTimeMs: 0,
    status: 'idle',
    selectedFile: null,
  };
}

interface UseOCRReviewReturn {
  state: OCRReviewState;
  /** Select a file for OCR processing */
  selectFile: (file: File | null) => void;
  /** Start OCR processing for the selected file */
  startOCR: () => Promise<void>;
  /** Cancel ongoing OCR request */
  cancelOCR: () => void;
  /** Update header field */
  updateHeader: <K extends keyof ReviewHeader>(field: K, value: ReviewHeader[K]) => void;
  /** Update line item field */
  updateItem: (itemId: string, field: keyof ReviewLineItem, value: ReviewLineItem[keyof ReviewLineItem]) => void;
  /** Remove a line item */
  removeItem: (itemId: string) => void;
  /** Apply suggested lot code to an item */
  applySuggestedLotCode: (itemId: string) => void;
  /** Apply global lot code to multiple eligible items */
  applyGlobalLotCode: (lotCode: string, eligibleItemIds: string[]) => void;
  /** Reset to idle state */
  reset: () => void;
  /** Check if any item needs review */
  hasItemsNeedingReview: boolean;
  /** Check if header needs review */
  headerNeedsReview: boolean;
  /** Get count of items needing review */
  itemsNeedingReviewCount: number;
  /** Get total count of all review items (header + lines) */
  totalReviewCount: number;
  /** Header anomaly breakdown for detailed summary */
  headerAnomalyBreakdown: Array<{ field: string; label: string }>;
  /** Item anomaly breakdown for detailed summary */
  itemAnomalyBreakdown: Array<{ itemId: string; productName: string; activeIssues: string[] }>;
}

export function useOCRReview(): UseOCRReviewReturn {
  const [state, setState] = useState<OCRReviewState>(createIdleState);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  const selectFile = useCallback((file: File | null) => {
    setState((prev: OCRReviewState) => ({
      ...prev,
      selectedFile: file,
      status: file ? 'idle' : 'idle',
      error: undefined,
    }));
  }, []);

  const startOCR = useCallback(async () => {
    const file = state.selectedFile;
    if (!file || state.status === 'uploading' || state.status === 'processing') {
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;

    setState((prev: OCRReviewState) => ({ ...prev, status: 'uploading', error: undefined }));

    try {
      // First: upload
      setState((prev: OCRReviewState) => ({ ...prev, status: 'processing' }));

      const response = await extractOCR(file, controller.signal);

      const reviewState = toReviewState(response, file);
      setState(reviewState);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        setState((prev: OCRReviewState) => ({ ...prev, status: 'idle', error: undefined }));
        return;
      }

      const errorMessage = error instanceof Error ? getOCRErrorMessage(error) : 'Errore sconosciuto';
      const retryable = error instanceof Error ? isOCRErrorRetryable(error) : false;

      setState((prev: OCRReviewState) => ({
        ...prev,
        status: 'error',
        error: errorMessage,
        // Keep selectedFile for retry
      }));
    } finally {
      abortControllerRef.current = null;
    }
  }, [state.selectedFile, state.status]);

  const cancelOCR = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setState((prev: OCRReviewState) => ({ ...prev, status: 'idle', error: undefined }));
  }, []);

  const updateHeader = useCallback(
    <K extends keyof ReviewHeader>(field: K, value: ReviewHeader[K]) => {
      setState((prev: OCRReviewState) => {
        const headerField = field as keyof OCRHeader;
        const currentValue = prev.header[headerField];
        if (currentValue === value) return prev;

        const originalValue = prev.header.originalValues[headerField];
        const isModified = originalValue !== undefined ? originalValue !== value : true;

        return {
          ...prev,
          header: {
            ...prev.header,
            [headerField]: value,
            isModified,
          },
        };
      });
    },
    []
  );

  const updateItem = useCallback(
    (
      itemId: string,
      field: keyof ReviewLineItem,
      value: ReviewLineItem[keyof ReviewLineItem]
    ) => {
      setState((prev: OCRReviewState) => {
        const itemField = field as keyof DocumentLineItem;
        const itemIndex = prev.items.findIndex((item: ReviewLineItem) => item.id === itemId);
        if (itemIndex === -1) return prev;

        const item = prev.items[itemIndex];
        const currentValue = item[itemField];
        if (currentValue === value) return prev;

        const originalValue = item.originalValues[itemField];
        const isModified = originalValue !== undefined ? originalValue !== value : true;

        const newItems = [...prev.items];
        newItems[itemIndex] = {
          ...item,
          [itemField]: value,
          isModified: item.isModified || isModified,
        };

        return {
          ...prev,
          items: newItems,
        };
      });
    },
    []
  );

  const applySuggestedLotCode = useCallback((itemId: string) => {
    setState((prev: OCRReviewState) => {
      const itemIndex = prev.items.findIndex((item: ReviewLineItem) => item.id === itemId);
      if (itemIndex === -1) return prev;

      const item = prev.items[itemIndex];
      const suggestedLotCode = item.suggestedLotCode;
      if (!suggestedLotCode) return prev;

      const originalValue = item.originalValues.lotCode;
      const isModified = originalValue !== undefined ? originalValue !== suggestedLotCode : true;

      const newItems = [...prev.items];
      newItems[itemIndex] = {
        ...item,
        lotCode: suggestedLotCode,
        isModified: item.isModified || isModified,
      };

      return {
        ...prev,
        items: newItems,
      };
    });
  }, []);

  const applyGlobalLotCode = useCallback((lotCode: string, eligibleItemIds: string[]) => {
    setState((prev: OCRReviewState) => {
      const newItems = prev.items.map((item: ReviewLineItem) => {
        if (!eligibleItemIds.includes(item.id)) return item;

        const originalValue = item.originalValues.lotCode;
        const isModified = originalValue !== undefined ? originalValue !== lotCode : true;

        return {
          ...item,
          lotCode,
          isModified: item.isModified || isModified,
          // Preserve needsReview, reviewMessages, lotCodeNeedsReview
        };
      });

      return {
        ...prev,
        items: newItems,
      };
    });
  }, []);

  const removeItem = useCallback((itemId: string) => {
    setState((prev: OCRReviewState) => ({
      ...prev,
      items: prev.items.filter((item) => item.id !== itemId),
    }));
  }, []);

  const reset = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setState(createIdleState());
  }, []);

  const hasItemsNeedingReview = state.items.some((item: ReviewLineItem) => item.needsReview);
  const headerNeedsReview = state.header.needsReview || state.header.supplierNeedsReview || state.header.documentLotCodeNeedsReview;
  const itemsNeedingReviewCount = state.items.filter((item: ReviewLineItem) => item.needsReview).length;

  // Total review count: only explicit needsReview flags (header + items)
  // Does NOT include lotCodeNeedsReview separately - it's covered by item.needsReview
  const totalReviewCount = (() => {
    let count = 0;
    if (state.header.needsReview) count++;
    if (state.header.supplierNeedsReview) count++;
    if (state.header.documentLotCodeNeedsReview) count++;
    count += state.items.filter((item: ReviewLineItem) => item.needsReview).length;
    return count;
  })();

  // Header anomaly breakdown for detailed summary
  const headerAnomalyBreakdown = (() => {
    const anomalies: Array<{ field: string; label: string }> = [];
    if (state.header.needsReview) anomalies.push({ field: 'documentNumber', label: 'Numero/Data documento' });
    if (state.header.supplierNeedsReview) anomalies.push({ field: 'supplierName', label: 'Fornitore' });
    if (state.header.documentLotCodeNeedsReview) anomalies.push({ field: 'documentLotCode', label: 'Lotto documento' });
    return anomalies;
  })();

  // Item anomaly breakdown for detailed summary
  const itemAnomalyBreakdown = (() => {
    const anomalies: Array<{ itemId: string; productName: string; activeIssues: string[] }> = [];
    for (const item of state.items) {
      if (!item.needsReview) continue;
      const activeIssues: string[] = [];
      if (item.reviewCodes?.includes('MISSING_LOT') || item.reviewCodes?.includes('lot_missing')) activeIssues.push('Lotto mancante');
      if (item.reviewCodes?.includes('unit_inferred_or_uncertain')) activeIssues.push('Unità incerta');
      if (item.reviewCodes?.includes('QUANTITY_INFERRED') || item.reviewCodes?.includes('quantity_inferred_from_amount_price')) activeIssues.push('Quantità inferita');
      if (item.reviewCodes?.includes('MISSING_QUANTITY')) activeIssues.push('Quantità mancante');
      if (item.reviewCodes?.includes('MISSING_UNIT')) activeIssues.push('Unità mancante');
      if (activeIssues.length === 0 && item.needsReview) activeIssues.push('Da verificare');
      if (activeIssues.length > 0) {
        anomalies.push({ itemId: item.id, productName: item.productName, activeIssues });
      }
    }
    return anomalies;
  })();

  return {
    state,
    selectFile,
    startOCR,
    cancelOCR,
    updateHeader,
    updateItem,
    removeItem,
    applySuggestedLotCode,
    applyGlobalLotCode,
    reset,
    hasItemsNeedingReview,
    headerNeedsReview,
    itemsNeedingReviewCount,
    totalReviewCount,
    headerAnomalyBreakdown,
    itemAnomalyBreakdown,
  };
}