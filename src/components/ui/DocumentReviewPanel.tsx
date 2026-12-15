/**
 * DocumentReviewPanel - Flusso OCR → Review → Create Lots (backend).
 * Si attiva per documenti già caricati sul backend (id numerico).
 * Il flusso legacy (IndexedDB) resta invariato in Documents.tsx.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Button } from './Button';
import { ConfidenceBadge, NeedsReviewBadge } from './ConfidenceBadge';
import { OCRReviewItems } from './OCRReviewItems';
import { ReviewHeader as ReviewHeaderComponent } from './ReviewHeader';
import { isOffline, apiErrorMessage } from '../../util/online';
import {
  runOcr,
  saveReview,
  getReview,
  createLots,
  type ReviewHeader,
  type ReviewLineItem,
} from '../../repositories/documentOcrRepository';
import { listProductsFromBackend } from '../../repositories/productRepository';
import { deleteDocumentBackend } from '../../repositories/documentRepository';
import { describeOcrError } from '../../util/ocrErrors';
import { ProductSearchSelect, PRODUCT_SEARCH_LIMIT } from './ProductSearchSelect';

const VALID_UNITS = ['kg', 'g', 'l', 'ml', 'pz'] as const;

interface MatchedItem {
  lineIndex: number;
  productName: string;
  productId: number | null;
  newProductName: string | null;
  newProductUnit: string | null;
  lotNumber: string | null;
  quantity: number;
  unit: string;
  expiryDate: string | null;
  needsReview: boolean;
  error: string | null;
}

interface DocumentReviewPanelProps {
  documentId: number;
  // Nome del file, per la conferma di eliminazione.
  fileName?: string;
  // Documento eliminato dopo un errore OCR (D42): la pagina aggiorna la cronologia.
  onDeleted?: () => void;
}

export const DocumentReviewPanel: React.FC<DocumentReviewPanelProps> = ({
  documentId,
  fileName,
  onDeleted,
}) => {
  const [matchedItems, setMatchedItems] = useState<MatchedItem[]>([]);
  // Abbinamento OCR → prodotto con ricerca lato server (D31), un risultato per nome normalizzato:
  // undefined = da cercare, null = nessuna corrispondenza.
  const [suggestions, setSuggestions] = useState<Record<string, { productId: number; name: string; unit: string } | null>>({});
  const [matching, setMatching] = useState(false);
  // Nomi dei prodotti scelti, per mostrarli nella riga.
  const [productNames, setProductNames] = useState<Record<number, string>>({});
  const [isCreatingLots, setIsCreatingLots] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [globalMessage, setGlobalMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  const [status, setStatus] = useState<'idle' | 'ocr' | 'review' | 'linked' | 'error'>('idle');
  // Origine dell'errore mostrato: con 'ocr' "Riprova" rilancia davvero l'OCR (D42).
  const [errorSource, setErrorSource] = useState<'ocr' | 'other'>('other');
  const [deleting, setDeleting] = useState(false);
  const [ocrResult, setOcrResult] = useState<{
    rawText: string;
    header: Record<string, unknown>;
    items: Record<string, unknown>[];
    engine: string;
    processingTimeMs: number;
  } | null>(null);
  const [review, setReview] = useState<{
    header: Record<string, unknown>;
    items: Record<string, unknown>[];
    version: number;
    reviewedAt: string | null;
    reviewedBy: number | null;
  } | null>(null);
  const [conflictVersion, setConflictVersion] = useState<{ documentId: number; version: number } | null>(null);

  const clearMessages = useCallback(() => {
    setError(null);
    setGlobalMessage(null);
    setMatchedItems((items) => items.map((i) => ({ ...i, error: null })));
  }, []);

  const normalizeName = (name: string) => name.trim().toLowerCase();

  const matchProduct = useCallback(
    (productName: string): { productId: number | null; name: string; unit: string } | null => {
      if (!productName) return null;
      return suggestions[normalizeName(productName)] ?? null;
    },
    [suggestions]
  );

  // Per ogni nome OCR non ancora cercato: GET /products?search=<nome> (tutto il catalogo, non
  // solo le prime 50 righe). Prima il nome identico, poi il primo che lo contiene.
  // Solo i nomi OCR: modificare lotto, quantità o scadenza di una riga non rilancia le ricerche.
  const productNamesKey = JSON.stringify(Array.from(new Set(matchedItems.map((i) => i.productName))).sort());
  useEffect(() => {
    const names: string[] = JSON.parse(productNamesKey);
    const pending = names.filter((n) => n && !(normalizeName(n) in suggestions));
    if (pending.length === 0) return;
    let active = true;
    setMatching(true);
    (async () => {
      const found: Record<string, { productId: number; name: string; unit: string } | null> = {};
      for (const rawName of pending) {
        const normalized = normalizeName(rawName);
        try {
          const results = await listProductsFromBackend({ search: rawName.trim(), limit: PRODUCT_SEARCH_LIMIT });
          const best =
            results.find((p) => normalizeName(p.name) === normalized) ??
            results.find((p) => normalizeName(p.name).includes(normalized)) ??
            null;
          found[normalized] = best ? { productId: best.id, name: best.name, unit: best.defaultUnit } : null;
        } catch {
          found[normalized] = null; // non blocca: si può cercare a mano o creare il prodotto
        }
      }
      if (!active) return;
      setSuggestions((prev) => ({ ...prev, ...found }));
      setMatching(false);
    })();
    return () => {
      active = false;
    };
  }, [productNamesKey, suggestions]);

  /** Dopo la creazione dei lotti (nuovi prodotti) gli abbinamenti si ricalcolano. */
  const refreshMatches = useCallback(() => setSuggestions({}), []);

  const handleRunOcr = useCallback(async () => {
    clearMessages();
    if (isOffline()) {
      setError('Sei offline. L\'analisi OCR richiede una connessione al server.');
      setErrorSource('ocr');
      setStatus('error');
      return;
    }
    setStatus('ocr');
    try {
      const result = await runOcr(documentId);
      const headerJson = result.ocrHeaderJson ? JSON.parse(result.ocrHeaderJson) : {};
      const itemsJson = result.ocrItemsJson ? JSON.parse(result.ocrItemsJson) : [];
      setOcrResult({
        rawText: result.rawText ?? '',
        header: headerJson as Record<string, unknown>,
        items: itemsJson as Record<string, unknown>[],
        engine: result.ocrEngine ?? 'paddleocr',
        processingTimeMs: result.ocrProcessingMs ?? 0,
      });
      setReview({
        header: headerJson,
        items: itemsJson,
        version: 0,
        reviewedAt: null,
        reviewedBy: null,
      });
      const matched: MatchedItem[] = itemsJson.map((item: Record<string, unknown>, idx: number) => ({
        lineIndex: idx,
        productName: String((item as Record<string, unknown>).productName ?? ''),
        productId: null,
        newProductName: null,
        newProductUnit: null,
        lotNumber: String((item as Record<string, unknown>).lotCode ?? ''),
        quantity: typeof (item as Record<string, unknown>).quantity === 'number' ? (item as Record<string, unknown>).quantity : 0,
        unit: String((item as Record<string, unknown>).unit ?? 'pz') as 'kg' | 'g' | 'l' | 'ml' | 'pz',
        expiryDate: String((item as Record<string, unknown>).expiryDate ?? ''),
        needsReview: Boolean((item as Record<string, unknown>).needsReview),
        error: null,
      }));
      setMatchedItems(matched);
      setStatus('review');
    } catch (err: any) {
      setError(describeOcrError(err).message);
      setErrorSource('ocr');
      setStatus('error');
    }
  }, [documentId, clearMessages]);

  // Documento con OCR non riuscito (D42): senza lotti, si può eliminare (file compreso).
  const handleDeleteDocument = async () => {
    const name = fileName ? `«${fileName}»` : 'questo documento';
    if (!window.confirm(`Eliminare ${name}? Il file viene cancellato dal server.`)) return;
    setDeleting(true);
    try {
      await deleteDocumentBackend(documentId);
      onDeleted?.();
    } catch (err: any) {
      setError(apiErrorMessage(err, 'Impossibile eliminare il documento.'));
    } finally {
      setDeleting(false);
    }
  };

  const handleLoadReview = useCallback(async () => {
    clearMessages();
    setStatus('review');
    try {
      const data = await getReview(documentId);
      setReview(data);
      const items = data.items ?? [];
      const matched: MatchedItem[] = items.map((item: Record<string, unknown>, idx: number) => ({
        lineIndex: idx,
        productName: String(item.productName ?? ''),
        productId: null,
        newProductName: null,
        newProductUnit: null,
        lotNumber: String((item as Record<string, unknown>).lotCode ?? ''),
        quantity: typeof item.quantity === 'number' ? item.quantity : 0,
        unit: (item.unit ?? 'pz') as string,
        expiryDate: String((item as Record<string, unknown>).expiryDate ?? ''),
        needsReview: Boolean(item.needsReview),
        error: null,
      }));
      setMatchedItems(matched);
      setStatus('review');
    } catch (err: any) {
      setError(apiErrorMessage(err, 'Errore durante il caricamento della review.'));
      setErrorSource('other');
      setStatus('error');
    }
  }, [documentId, clearMessages]);

  const handleSaveReview = useCallback(async () => {
    if (!review) return;
    clearMessages();
    try {
      const header: ReviewHeader = review.header as ReviewHeader;
      const items: ReviewLineItem[] = (review.items as unknown as ReviewLineItem[]).map((item, idx) => ({
        ...item,
        id: item.id ?? `line-${idx}`,
      }));
      await saveReview(documentId, { header, items, version: review.version });
      setGlobalMessage({
        text: 'Revisione salvata con successo.',
        type: 'success',
      });
      const data = await getReview(documentId);
      setReview(data);
    } catch (err: any) {
      const status = err?.response?.status;
      const detail =
        err?.response?.data?.detail ||
        err?.message ||
        'Errore durante il salvataggio della review.';
      if (status === 409) {
        // Versione obsoleta: la review locale mantiene le modifiche non salvate.
        // L'operatore sceglie tra sovrascrivere con le proprie modifiche o caricare quella del server.
        const data = err?.response?.data;
        setConflictVersion({
          documentId,
          version: typeof data === 'object' && data && typeof (data as any).version === 'number'
            ? (data as any).version
            : review.version,
        });
        setError(apiErrorMessage(err, 'Versione della review obsoleta. Scegli come risolvere.'));
        return;
      }
      setError(apiErrorMessage(err, 'Errore durante il salvataggio della review.'));
    }
  }, [documentId, review, clearMessages, setConflictVersion]);

  /** Sovrascrive la review sul server con le modifiche locali e la versione corrente. */
  const handleResolveConflictOverwrite = useCallback(async () => {
    if (!review || !conflictVersion) return;
    clearMessages();
    try {
      const header: ReviewHeader = review.header as ReviewHeader;
      const items: ReviewLineItem[] = (review.items as unknown as ReviewLineItem[]).map((item, idx) => ({
        ...item,
        id: item.id ?? `line-${idx}`,
      }));
      await saveReview(documentId, { header, items, version: conflictVersion.version });
      setGlobalMessage({
        text: 'Revisione salvata con successo (sovrascrittura).',
        type: 'success',
      });
      const data = await getReview(documentId);
      setReview(data);
      setConflictVersion(null);
    } catch (err: any) {
      const s = err?.response?.status;
      if (s === 409) {
        // Ancora obsoleta: aggiorna la versione e lascia l'operatore decidere di nuovo.
        const detail = err?.response?.data?.detail;
        setConflictVersion({
          documentId,
          version: typeof detail === 'object' && detail && typeof (detail as any).version === 'number'
            ? (detail as any).version
            : conflictVersion.version + 1,
        });
        setError(apiErrorMessage(err, 'Versione ancora obsoleta. Riprova la sovrascrittura.'));
        return;
      }
      setError(apiErrorMessage(err, 'Errore durante la sovrascrittura della review.'));
    }
  }, [documentId, review, conflictVersion, clearMessages, saveReview, getReview]);

  /** Carica la versione del server, scartando le modifiche locali non salvate. */
  const handleResolveConflictLoadServer = useCallback(async () => {
    if (!documentId) return;
    clearMessages();
    setError(null);
    try {
      const data = await getReview(documentId);
      setReview(data);
      setConflictVersion(null);
    } catch (err: any) {
      setError(apiErrorMessage(err, 'Errore durante il caricamento della versione del server.'));
    }
  }, [documentId, clearMessages, getReview]);

  const handleUpdateItem = useCallback(
    (lineIndex: number, field: keyof MatchedItem, value: any) => {
      clearMessages();
      setMatchedItems((items) => {
        const idx = items.findIndex((i) => i.lineIndex === lineIndex);
        if (idx === -1) return items;
        const next = { ...items[idx], [field]: value, error: null };
        return items.map((i, i2) => (i2 === idx ? next : i));
      });
    },
    [clearMessages]
  );

  const handleSelectProduct = useCallback(
    (lineIndex: number, match: { productId: number; name: string; unit: string }) => {
      clearMessages();
      setProductNames((prev) => ({ ...prev, [match.productId]: match.name }));
      setMatchedItems((items) =>
        items.map((i) =>
          i.lineIndex === lineIndex
            ? { ...i, productId: match.productId, newProductName: null, newProductUnit: null, error: null }
            : i
        )
      );
    },
    [clearMessages]
  );

  const handleCreateNewProduct = useCallback(
    (lineIndex: number, name: string, unit: string) => {
      clearMessages();
      setMatchedItems((items) =>
        items.map((i) =>
          i.lineIndex === lineIndex
            ? { ...i, productId: null, newProductName: name, newProductUnit: unit, error: null }
            : i
        )
      );
    },
    [clearMessages]
  );

  const handleUpdateLotNumber = useCallback(
    (lineIndex: number, lotNumber: string) => {
      clearMessages();
      setMatchedItems((items) =>
        items.map((i) => (i.lineIndex === lineIndex ? { ...i, lotNumber, error: null } : i))
      );
    },
    [clearMessages]
  );

  const handleUpdateQuantity = useCallback(
    (lineIndex: number, quantity: number) => {
      clearMessages();
      setMatchedItems((items) =>
        items.map((i) => (i.lineIndex === lineIndex ? { ...i, quantity, error: null } : i))
      );
    },
    [clearMessages]
  );

  const handleUpdateUnit = useCallback(
    (lineIndex: number, unit: string) => {
      clearMessages();
      setMatchedItems((items) =>
        items.map((i) => (i.lineIndex === lineIndex ? { ...i, unit, error: null } : i))
      );
    },
    [clearMessages]
  );

  const handleUpdateExpiryDate = useCallback(
    (lineIndex: number, expiryDate: string | null) => {
      clearMessages();
      setMatchedItems((items) =>
        items.map((i) => (i.lineIndex === lineIndex ? { ...i, expiryDate, error: null } : i))
      );
    },
    [clearMessages]
  );

  const validateAllItems = useCallback((): boolean => {
    let allValid = true;
    setMatchedItems((items) =>
      items.map((i) => {
        const errors: string[] = [];
        if (!i.productId && !i.newProductName) {
          errors.push('Seleziona un prodotto esistente o creane uno nuovo.');
        }
        if (!i.quantity || i.quantity <= 0) {
          errors.push('Quantità deve essere maggiore di zero.');
        }
        if (!VALID_UNITS.includes(i.unit as 'kg' | 'g' | 'l' | 'ml' | 'pz')) {
          errors.push('Unità non valida.');
        }
        if (!i.lotNumber) {
          errors.push('Lotto mancante.');
        }
        if (errors.length > 0) {
          allValid = false;
        }
        return { ...i, error: errors.length > 0 ? errors.join(' ') : null };
      })
    );
    return allValid;
  }, []);

  const handleCreateLots = useCallback(async () => {
    clearMessages();
    if (!validateAllItems()) {
      setError('Correggi gli errori evidenziati nelle righe.');
      return;
    }
    setIsCreatingLots(true);
    try {
      const itemsPayload: Array<{
        lineIndex: number;
        productId?: number;
        newProduct?: { name: string; unit: string };
        lotNumber?: string;
        quantity: number;
        unit: string;
        expiryDate?: string;
      }> = matchedItems.map((i) => ({
        lineIndex: i.lineIndex,
        productId: i.productId ?? undefined,
        newProduct: i.newProductName
          ? { name: i.newProductName, unit: i.newProductUnit ?? i.unit }
          : undefined,
        lotNumber: i.lotNumber ?? undefined,
        quantity: i.quantity,
        unit: i.unit as 'kg' | 'g' | 'l' | 'ml' | 'pz',
        expiryDate: i.expiryDate ?? undefined,
      }));
      await createLots(documentId, { items: itemsPayload });
      setStatus('linked');
      // Ricarica catalogo prodotti dal backend per includere i nuovi prodotti creati (cache prodotti aggiornata).
      refreshMatches();
      setGlobalMessage({
        text: 'I lotti sono stati creati sul server. La vista Inventario locale si allineerà con la sincronizzazione (task successivo).',
        type: 'success',
      });
      setIsCreatingLots(false);
    } catch (err: any) {
      setIsCreatingLots(false);
      // Se il backend riporta errori per riga (lineIndex), li associa alle righe corrispondenti.
      const rawDetail = err?.response?.data?.detail;
      const rowErrors =
        rawDetail && typeof rawDetail === 'object'
          ? Array.isArray(rawDetail)
            ? rawDetail
            : 'lineIndex' in rawDetail
              ? [rawDetail]
              : null
          : null;
      if (rowErrors) {
        setMatchedItems((items) =>
          items.map((i) => {
            const rowErr = (rowErrors as any[]).find((re: any) => re.lineIndex === i.lineIndex);
            return rowErr
              ? {
                  ...i,
                  error: String(
                    rowErr.msg ?? rowErr.message ?? rowErr.detail ?? JSON.stringify(rowErr)
                  ),
                }
              : i;
          })
        );
        setError('Correggi gli errori evidenziati nelle righe.');
      } else {
        setError(apiErrorMessage(err, 'Errore durante la creazione dei lotti.'));
      }
    }
  }, [documentId, matchedItems, validateAllItems, clearMessages, refreshMatches]);

  // ---------- Render item row ----------
  const renderItemRow = (item: MatchedItem) => {
    const match = matchProduct(item.productName);
    return (
      <div key={item.lineIndex} className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-4 mb-3">
        <div className="flex items-start justify-between gap-2 mb-2">
          <div className="flex-1 min-w-0">
            <label className="block font-medium mb-1 text-xs text-gray-700 dark:text-gray-300 flex items-center gap-1">
              Prodotto
              {item.needsReview && <span className="text-red-500" aria-hidden="true">*</span>}
            </label>
            <div className="flex items-center gap-2">
              {item.productId ? (
                <span className="bg-emerald-50 dark:bg-emerald-900/30 border border-emerald-200 dark:border-emerald-800 rounded px-2 py-1 text-xs text-emerald-700 dark:text-emerald-300" data-testid={`review-product-${item.lineIndex}`}>
                  {productNames[item.productId] ?? match?.name ?? item.productName}
                  <button
                    type="button"
                    onClick={() => handleUpdateItem(item.lineIndex, 'productId', null)}
                    disabled={isCreatingLots}
                    className="ml-2 text-xs text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
                  >
                    Modifica
                  </button>
                </span>
              ) : (
                <>
                  {!item.newProductName && (
                    <div className="w-full mb-2">
                      <ProductSearchSelect
                        label={`Cerca prodotto esistente, riga ${item.lineIndex + 1}`}
                        placeholder="Cerca prodotto esistente…"
                        testId={`review-search-${item.lineIndex}`}
                        value={null}
                        disabled={isCreatingLots}
                        onChange={(p) =>
                          p && handleSelectProduct(item.lineIndex, { productId: p.id, name: p.name, unit: p.defaultUnit })
                        }
                      />
                    </div>
                  )}
                  <input
                    type="text"
                    value={item.newProductName ?? ''}
                    onChange={(e) =>
                      handleUpdateItem(item.lineIndex, 'newProductName', e.target.value || null)
                    }
                    disabled={isCreatingLots}
                    className="w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50"
                    placeholder="Nome nuovo prodotto"
                  />
                  <input
                    type="text"
                    value={item.newProductUnit ?? ''}
                    onChange={(e) =>
                      handleUpdateItem(item.lineIndex, 'newProductUnit', e.target.value || null)
                    }
                    disabled={isCreatingLots}
                    className="mt-2 w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50"
                    placeholder="Unità (es. kg)"
                  />
                  <Button
                    onClick={() =>
                      handleCreateNewProduct(
                        item.lineIndex,
                        item.newProductName ?? '',
                        item.newProductUnit ?? item.unit
                      )
                    }
                    variant="secondary"
                    disabled={
                      isCreatingLots ||
                      !item.newProductName ||
                      !item.newProductUnit
                    }
                    className="mt-2 text-sm"
                  >
                    Crea nuovo prodotto
                  </Button>
                </>
              )}
              {!item.productId && !item.newProductName && match && (
                <button
                  type="button"
                  onClick={() => {
                    const m = matchProduct(item.productName);
                    if (m && m.productId !== null) {
                      handleSelectProduct(item.lineIndex, {
                        productId: m.productId,
                        name: m.name,
                        unit: m.unit,
                      });
                    }
                  }}
                  className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                  disabled={isCreatingLots}
                >
                  Usa prodotto esistente: {match?.name}
                </button>
              )}
              {item.error && (
                <p className="mt-1 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-xl p-2" role="alert">
                  ⚠ {item.error}
                </p>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-medium mb-1 text-xs text-gray-700 dark:text-gray-300">
                Quantità
              </label>
              <input
                type="number"
                value={item.quantity}
                onChange={(e) =>
                  handleUpdateItem(item.lineIndex, 'quantity', Number(e.target.value) || 0)
                }
                min="0"
                step="0.01"
                disabled={isCreatingLots}
                className="w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50"
                placeholder="Quantità"
              />
            </div>
            <div>
              <label className="block font-medium mb-1 text-xs text-gray-700 dark:text-gray-300">
                Unità
              </label>
              <select
                value={item.unit}
                onChange={(e) => handleUpdateUnit(item.lineIndex, e.target.value)}
                disabled={isCreatingLots}
                className="w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50"
              >
                {VALID_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-medium mb-1 text-xs text-gray-700 dark:text-gray-300">
                Lotto
              </label>
              <input
                type="text"
                value={item.lotNumber ?? ''}
                onChange={(e) => handleUpdateLotNumber(item.lineIndex, e.target.value)}
                disabled={isCreatingLots}
                className="w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50"
                placeholder="Lotto"
              />
            </div>
            <div>
              <label className="block font-medium mb-1 text-xs text-gray-700 dark:text-gray-300">
                Scadenza
              </label>
              <input
                type="date"
                value={item.expiryDate ?? ''}
                onChange={(e) => handleUpdateExpiryDate(item.lineIndex, e.target.value || null)}
                disabled={isCreatingLots}
                className="w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50"
                placeholder="Scadenza"
              />
            </div>
          </div>
        </div>
      </div>
    );
  };

  const allValid = matchedItems.every(
    (i) =>
      (i.productId || i.newProductName) &&
      i.quantity > 0 &&
      VALID_UNITS.includes(i.unit as 'kg' | 'g' | 'l' | 'ml' | 'pz') &&
      i.lotNumber
  );
  const createLotsDisabled =
    isCreatingLots ||
    status === 'linked' ||
    !allValid ||
    matchedItems.length === 0;

  const renderStatusContent = () => {
    if (status === 'idle') {
      return (
        <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
          <Button onClick={() => handleRunOcr()} variant="primary" disabled={isCreatingLots} className="w-full">
            Analizza con OCR
          </Button>
        </div>
      );
    }

    if (status === 'ocr') {
      return (
        <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
          <div className="flex items-center gap-2">
            <div className="animate-spin rounded-full h-5 w-5 border-2 border-primary-600 border-t-transparent" />
            <span className="text-gray-700 dark:text-gray-300">Elaborazione OCR in corso…</span>
          </div>
          <Button onClick={() => setStatus('idle')} variant="ghost" className="ml-auto">
            Annulla
          </Button>
        </div>
      );
    }

    if (status === 'error') {
      return (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-xl p-6">
          <div className="flex items-center gap-2 mb-2">
            <span className="text-red-600 dark:text-red-400" aria-hidden="true">⚠</span>
            <span className="text-red-600 dark:text-red-400 font-medium">
              Errore durante l'elaborazione
            </span>
          </div>
          <p className="text-red-600 dark:text-red-400 text-sm mb-3" data-testid="document-ocr-error">{error}</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setStatus('idle')} variant="secondary">
              Nuovo documento
            </Button>
            {errorSource === 'ocr' ? (
              // Rilancia l'OCR sul server: il documento in "ocr_error" si può rielaborare.
              <Button onClick={() => handleRunOcr()} variant="ghost" disabled={deleting}>
                Riprova OCR
              </Button>
            ) : (
              <Button
                onClick={() => {
                  setStatus('review');
                  setError(null);
                }}
                variant="ghost"
              >
                Riprova
              </Button>
            )}
            {errorSource === 'ocr' && onDeleted && (
              <Button onClick={handleDeleteDocument} variant="ghost" disabled={deleting} className="text-red-700 dark:text-red-300">
                {deleting ? 'Eliminazione…' : 'Elimina documento'}
              </Button>
            )}
          </div>
        </div>
      );
    }

    if (status === 'linked') {
      return (
        <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
          <div className="flex items-center gap-2 mb-4">
            <span aria-hidden="true" className="text-emerald-600 dark:text-emerald-400">✓</span>
            <span className="text-emerald-700 dark:text-emerald-400 font-medium">
              Documento collegato e lotti creati.
            </span>
          </div>
          {globalMessage?.type === 'success' && (
            <p className="text-sm text-emerald-700 dark:text-emerald-300 mb-4">
              {globalMessage.text}
            </p>
          )}
          <Button onClick={() => setStatus('idle')} variant="ghost">
            Nuovo documento
          </Button>
        </div>
      );
    }

    // status === 'review'
    const header = review?.header ?? ocrResult?.header ?? {};
    const items = review?.items ?? ocrResult?.items ?? [];

    return (
      <>
        <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
            Review documento
          </h2>
          <ReviewHeaderComponent
            header={header as any}
            onChange={(field: any, value: any) => {
              clearMessages();
              setReview((prev: any) => ({
                ...prev,
                header: { ...prev.header, [field]: value },
              }));
            }}
          />
          <OCRReviewItems
            items={items as any}
            onUpdateItem={(itemId: string, field: string, value: any) => {
              clearMessages();
              const newItems = (review?.items ?? []).map((it: any) =>
                it.id === itemId ? { ...it, [field]: value } : it
              );
              setReview({ ...review, items: newItems } as any);
            }}
            onRemoveItem={(itemId: string) => {
              clearMessages();
              const newItems = (review?.items ?? []).filter((it: any) => it.id !== itemId);
              setReview({ ...review, items: newItems } as any);
            }}
            onApplySuggestedLotCode={(itemId: string) => {
              const item = matchedItems.find((i) => i.lineIndex === Number(itemId));
              if (item) {
                const match = matchProduct(item.productName);
                if (match && match.productId !== null) {
                  handleSelectProduct(item.lineIndex, {
                    productId: match.productId,
                    name: match.name,
                    unit: match.unit,
                  });
                }
              }
            }}
            disabled={isCreatingLots}
          />
        </div>
        <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6 mt-6">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
            Abbinamento prodotti
          </h2>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
            Assegna ogni riga a un prodotto esistente o creane uno nuovo.
          </p>
          {matching && (
            <div className="flex items-center gap-2 mb-4" role="status">
              <div className="animate-spin rounded-full h-4 w-4 border-2 border-primary-600 border-t-transparent" />
              <span className="text-gray-700 dark:text-gray-300">Ricerca dei prodotti corrispondenti…</span>
            </div>
          )}
          {matchedItems.map((item) => renderItemRow(item))}
          {matchedItems.length === 0 && (
            <>
              <div className="p-4">Nessun prodotto estratto dall'OCR.</div>
              <button
                onClick={() => {
                  setMatchedItems((prev) => [
                    ...prev,
                    {
                      lineIndex: prev.length,
                      productName: '',
                      productId: null,
                      newProductName: null,
                      newProductUnit: null,
                      lotNumber: '',
                      quantity: 0,
                      unit: 'pz',
                      expiryDate: null,
                      needsReview: false,
                      error: null,
                    },
                  ]);
                }}
                disabled={isCreatingLots}
                className="px-4 py-2 bg-primary-600 text-white rounded-xl hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed w-full sm:w-auto mb-4"
              >
                + Aggiungi riga prodotto
              </button>
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-3">
          <Button
            onClick={handleSaveReview}
            variant="secondary"
            disabled={isCreatingLots || !review}
            className="w-full sm:w-auto"
          >
            Salva revisione
          </Button>
          <Button
            onClick={handleCreateLots}
            variant="primary"
            disabled={createLotsDisabled}
            className="w-full sm:w-auto"
          >
            {isCreatingLots ? 'Creazione…' : 'Conferma e crea lotti'}
          </Button>
          {globalMessage?.type === 'success' && (
            <span className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-900/30 border border-emerald-200 dark:border-emerald-800 rounded-xl px-3 py-2 mt-3">
              {globalMessage.text}
            </span>
          )}
          {error && (
            <span className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-xl px-3 py-2 mt-3">
              ⚠ {error}
            </span>
          )}
          {conflictVersion && (
            <div className="mt-3 p-3 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-xl">
              <p className="text-xs text-amber-700 dark:text-amber-300 mb-2">
                La review è stata modificata da un altro utente. Scegli come risolvere:
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={handleResolveConflictOverwrite}
                  variant="secondary"
                  disabled={isCreatingLots}
                  className="text-sm w-full sm:w-auto"
                >
                  Sovrascrivi con le mie modifiche
                </Button>
                <Button
                  onClick={handleResolveConflictLoadServer}
                  variant="ghost"
                  className="text-sm w-full sm:w-auto"
                >
                  Carica la versione del server
                </Button>
              </div>
            </div>
          )}
        </div>
      </>
    );
  };

  return (
    <div className="space-y-6">
      {renderStatusContent()}
    </div>
  );
};
