/**
 * Hook per il flusso OCR → Review → Create Lots (backend).
 *
 * Gestisce:
 *   - runOcr: POST /documents/{id}/ocr (timeout 75 s)
 *   - saveReview: PUT /documents/{id}/review con ottimismo lock su review_version
 *   - getReview: GET /documents/{id}/review
 *   - createLots: POST /documents/{id}/create-lots
 *   - matchProduct: abbinamento per nome nel catalogo prodotti (backend)
 *
 * Il flusso si attiva per documenti già caricati sul backend (id numerico).
 * È l’unico flusso documenti: quello legacy in-browser è stato rimosso (audit D07).
 */

import { useState, useCallback } from 'react';
import { useCapabilities } from '../auth/AuthContext';
import { isOffline, apiErrorMessage } from '../util/online';
import {
  runOcr as runOcrApi,
  getOcrResult as getOcrResultApi,
  saveReview as saveReviewApi,
  getReview as getReviewApi,
  createLots as createLotsApi,
  type ReviewHeader,
  type ReviewLineItem,
  type ReviewRequest,
  type CreateLotsRequest,
  type CreateLotsResponse,
  type OCRRunResponse,
} from '../repositories/documentOcrRepository';
import { listProductsFromBackend } from '../repositories/productRepository';
import type { ProductListItem } from '../models';

export interface BackendDocumentReviewState {
  documentId: number | null;
  status: 'idle' | 'ocr' | 'review' | 'linked' | 'error';
  ocrResult: {
    rawText: string;
    header: Record<string, unknown>;
    items: Record<string, unknown>[];
    engine: string;
    processingTimeMs: number;
  } | null;
  review: {
    header: Record<string, unknown>;
    items: Record<string, unknown>[];
    version: number;
    reviewedAt: string | null;
    reviewedBy: number | null;
  } | null;
  /** Conflitto di versione (409): versione corrente del server da usare per risolvere. */
  conflict: { documentId: number; version: number } | null;
  products: ProductListItem[];
  error: string | null;
  isLoading: boolean;
}

interface UseBackendDocumentReviewReturn {
  state: BackendDocumentReviewState;
  runOcr: (documentId: number) => Promise<void>;
  saveReview: (header: ReviewHeader, items: ReviewLineItem[], version: number) => Promise<void>;
  loadReview: (documentId: number) => Promise<void>;
  createLots: (payload: CreateLotsRequest) => Promise<CreateLotsResponse>;
  matchProduct: (productName: string) => { productId: number | null; name: string; unit: string } | null;
  resolveConflictOverwrite: () => Promise<void>;
  resolveConflictLoadServer: () => Promise<void>;
  reset: () => void;
  loadProducts: () => void;
}

const INITIAL_STATE: BackendDocumentReviewState = {
  documentId: null,
  status: 'idle',
  ocrResult: null,
  review: null,
  conflict: null,
  products: [],
  error: null,
  isLoading: false,
};

/** Normalizza un nome prodotto per il matching (minuscolo, trim). */
function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

export function useBackendDocumentReview(): UseBackendDocumentReviewReturn {
  const { canCreate } = useCapabilities();
  const [state, setState] = useState<BackendDocumentReviewState>(INITIAL_STATE);

  const setError = useCallback((message: string) => {
    setState((prev) => ({ ...prev, status: 'error', error: message, isLoading: false }));
  }, []);

  const reset = useCallback(() => {
    setState(INITIAL_STATE);
  }, []);

  const runOcr = useCallback(
    async (documentId: number) => {
      if (!canCreate) return;
      if (isOffline()) {
        setError('Sei offline. L\'analisi OCR richiede una connessione al server.');
        return;
      }
      setState((prev) => ({ ...prev, status: 'ocr', error: null, isLoading: true, documentId }));
      try {
        const result = (await runOcrApi(documentId)) as any;
        let headerJson: Record<string, unknown> = {};
        let itemsJson: Record<string, unknown>[] = [];
        try {
          headerJson = result.ocrHeaderJson ? JSON.parse(String(result.ocrHeaderJson)) : {};
        } catch {
          headerJson = {};
        }
        try {
          itemsJson = result.ocrItemsJson ? JSON.parse(String(result.ocrItemsJson)) : [];
        } catch {
          itemsJson = [];
        }
        setState((prev) => ({
          ...prev,
          status: 'review',
          documentId,
          ocrResult: {
            rawText: result.rawText ?? '',
            header: headerJson,
            items: itemsJson,
            engine: result.ocrEngine ?? 'paddleocr',
            processingTimeMs: result.ocrProcessingMs ?? 0,
          },
          // Inizializza la review dai risultati OCR così il pulsante "Salva revisione"
          // è abilitato subito dopo l'analisi.
          review: {
            header: headerJson,
            items: itemsJson,
            version: 0,
            reviewedAt: null,
            reviewedBy: null,
          },
          isLoading: false,
        }));
      } catch (error: any) {
        const message = apiErrorMessage(error, 'Errore durante l\'esecuzione OCR.');
        setError(message);
      }
    },
    [canCreate]
  );

  const loadReview = useCallback(
    async (documentId: number) => {
      if (!canCreate) return;
      if (isOffline()) {
        setError('Sei offline. Il caricamento della revisione richiede una connessione al server.');
        return;
      }
      setState((prev) => ({ ...prev, status: 'review', error: null, isLoading: true, documentId }));
      try {
        const review = await getReviewApi(documentId);
        setState((prev) => ({
          ...prev,
          status: 'review',
          documentId,
          review: {
            header: review.header,
            items: review.items,
            version: review.version,
            reviewedAt: review.reviewedAt,
            reviewedBy: review.reviewedBy,
          },
          isLoading: false,
        }));
      } catch (error: any) {
        const message = apiErrorMessage(error, 'Errore durante il caricamento della review.');
        setError(message);
      }
    },
    [canCreate]
  );

  const saveReview = useCallback(
    async (header: ReviewHeader, items: ReviewLineItem[], version: number) => {
      if (!canCreate) return;
      if (!state.documentId) return;
      setState((prev) => ({ ...prev, isLoading: true, error: null, conflict: null }));
      try {
        const payload: ReviewRequest = { header, items, version };
        await (saveReviewApi as any)(state.documentId, payload);
        setState((prev: any) => ({
          ...prev,
          review: {
            header,
            items,
            version: version + 1,
            reviewedAt: new Date().toISOString(),
            reviewedBy: null,
          },
          isLoading: false,
        }));
      } catch (error: any) {
        const status = error?.response?.status;
        const detail = error?.response?.data?.detail || error?.message || 'Errore durante il salvataggio della review.';
        if (status === 409) {
          // Stale version: segnala il conflitto e propone due azioni esplicite all'operatore.
          const data = error?.response?.data;
          const serverVersion =
            data && typeof data === 'object' && typeof (data as any).version === 'number'
              ? (data as any).version
              : null;
          setState((prev) => ({
            ...prev,
            isLoading: false,
            error: apiErrorMessage(error, 'Versione della review obsoleta. Scegli come risolvere.'),
            conflict: serverVersion
              ? { documentId: state.documentId!, version: serverVersion }
              : { documentId: state.documentId!, version: version },
          }));
          return;
        }
        setError(apiErrorMessage(error, 'Errore durante il salvataggio della review.'));
      }
    },
    [canCreate, state.documentId]
  );

  /** Sovrascrive con le modifiche locali usando la versione corrente del server. */
  const resolveConflictOverwrite = useCallback(async () => {
    const conflict = state.conflict;
    const documentId = state.documentId;
    const review = state.review;
    if (!conflict || !documentId || !review) return;
    setState((prev) => ({ ...prev, isLoading: true, error: null, conflict: null }));
    try {
      const payload: ReviewRequest = {
        header: review.header,
        items: review.items as unknown as ReviewLineItem[],
        version: conflict.version,
      };
      await (saveReviewApi as any)(documentId, payload);
      setState((prev: any) => ({
        ...prev,
        review: {
          header: review.header,
          items: review.items,
          version: conflict.version + 1,
          reviewedAt: new Date().toISOString(),
          reviewedBy: null,
        },
        isLoading: false,
      }));
    } catch (error: any) {
      setError(apiErrorMessage(error, 'Errore durante il sovrascrittura della review.'));
      // Ripristina il conflitto per permettere un nuovo tentativo.
      setState((prev) => ({ ...prev, conflict, isLoading: false }));
    }
  }, [state.conflict, state.documentId, state.review]);

  /** Carica la versione del server, scartando le modifiche locali non salvate. */
  const resolveConflictLoadServer = useCallback(async () => {
    const documentId = state.documentId;
    if (!documentId) return;
    setState((prev) => ({ ...prev, isLoading: true, error: null, conflict: null }));
    try {
      const review = await getReviewApi(documentId);
      setState((prev) => ({
        ...prev,
        status: 'review',
        documentId,
        review: {
          header: review.header,
          items: review.items,
          version: review.version,
          reviewedAt: review.reviewedAt,
          reviewedBy: review.reviewedBy,
        },
        isLoading: false,
      }));
    } catch (error: any) {
      const message = apiErrorMessage(error, 'Errore durante il caricamento della versione del server.');
      setState((prev) => ({ ...prev, isLoading: false, error: message }));
    }
  }, [state.documentId]);

  const matchProduct = useCallback(
    (productName: string): { productId: number | null; name: string; unit: string } | null => {
      if (!productName) return null;
      const normalized = normalizeName(productName);
      for (const product of state.products) {
        if (normalizeName(product.name) === normalized) {
          return { productId: product.id, name: product.name, unit: product.defaultUnit };
        }
      }
      // Cerca corrispondenza parziale (nome contenuto)
      for (const product of state.products) {
        if (normalizeName(product.name).includes(normalized) || normalized.includes(normalizeName(product.name))) {
          return { productId: product.id, name: product.name, unit: product.defaultUnit };
        }
      }
      return null;
    },
    [state.products]
  );

  const createLots = useCallback(
    async (payload: CreateLotsRequest): Promise<CreateLotsResponse> => {
      if (!canCreate) throw new Error('Permesso di creazione mancante.');
      if (!state.documentId) throw new Error('Nessun documento selezionato.');
      if (isOffline()) {
        const message = 'Sei offline. La creazione lotti richiede una connessione al server.';
        setState((prev) => ({ ...prev, status: 'error', error: message, isLoading: false }));
        throw new Error(message);
      }
      setState((prev) => ({ ...prev, isLoading: true, error: null }));
      try {
        const response = await createLotsApi(state.documentId!, payload);
        setState((prev) => ({ ...prev, status: 'linked', isLoading: false }));
        return response;
      } catch (error: any) {
        const message = apiErrorMessage(error, 'Errore durante la creazione dei lotti.');
        setError(message);
        throw error;
      }
    },
    [canCreate, state.documentId]
  );

  const loadProducts = useCallback(async () => {
    if (!canCreate) return;
    try {
      const products = await listProductsFromBackend();
      setState((prev) => ({ ...prev, products }));
    } catch {
      // Il caricamento prodotti non blocca il flusso; l'abbinamento per nome fallirà gentilmente.
    }
  }, [canCreate]);

  return {
    state,
    runOcr,
    saveReview,
    loadReview,
    createLots,
    matchProduct,
    resolveConflictOverwrite,
    resolveConflictLoadServer,
    reset,
    loadProducts,
  };
}
