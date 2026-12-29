/**
 * DocumentReviewPanel - Flusso OCR → Review → Create Lots (backend).
 * Si attiva per documenti già caricati sul backend (id numerico).
 * Il flusso legacy (IndexedDB) resta invariato in Documents.tsx.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import { canonicalUnit, convertQuantity, isKnownUnit } from '../../util/units';
import { ProductSearchSelect, PRODUCT_SEARCH_LIMIT } from './ProductSearchSelect';
import { LoadSupplier, NO_SUPPLIER_CHOICE, hasSupplierChoice, type LoadSupplierChoice } from './LoadSupplier';

const VALID_UNITS = ['kg', 'g', 'l', 'ml', 'pz'] as const;

// Campi delle schede di abbinamento (D51): alti 44 px per il dito e, sul telefono, con testo da
// 16 px, altrimenti iOS ingrandisce la pagina quando si tocca un campo.
const FIELD_CLASS =
  'w-full min-w-0 min-h-[44px] border border-gray-300 dark:border-brand-600 rounded-xl px-3 py-2 text-base md:text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50';
const LABEL_CLASS = 'block font-medium mb-1 text-sm text-gray-700 dark:text-gray-300';
// La ricerca è un componente comune: qui si alzano il campo, i risultati e i pulsanti del blocco.
const SEARCH_TOUCH_CLASS = '[&_input]:min-h-[44px] [&_button]:min-h-[44px]';

/** Prodotto scelto (o da creare) per una riga: l'unico dato che non sta nella revisione. */
interface ProductLink {
  productId: number | null;
  productUnit: string | null;
  newProductName: string | null;
  newProductUnit: string | null;
  error: string | null;
}

const NO_LINK: ProductLink = { productId: null, productUnit: null, newProductName: null, newProductUnit: null, error: null };

/** Riga della revisione più il suo prodotto: calcolata, mai salvata a parte. */
interface MatchedItem extends ProductLink {
  id: string;
  /** Posizione attuale (da 0), usata dal backend per indicare la riga in errore. */
  lineIndex: number;
  productName: string;
  lotNumber: string;
  quantity: number | null;
  unit: string;
  expiryDate: string;
  /** Scelta esplicita "Senza scadenza", alternativa alla data (D66). */
  noExpiry: boolean;
  needsReview: boolean;
}

type ReviewItem = Record<string, unknown> & { id: string };

/** Ogni riga ha un id univoco: collega la revisione al prodotto scelto. */
function withIds(items: Record<string, unknown>[]): ReviewItem[] {
  const seen = new Set<string>();
  return items.map((item, idx) => {
    let id = typeof item.id === 'string' && item.id && !seen.has(item.id) ? item.id : `line-${idx}`;
    while (seen.has(id)) id = `${id}-bis`;
    seen.add(id);
    return { ...item, id };
  });
}

const formatQuantity = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 3 });

/** Data nella forma del campo data; altrimenti vuota, com'è il campo: va indicata a mano. */
const asDay = (value: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '')) ? String(value) : '');

/** Il giorno di oggi sul dispositivo, AAAA-MM-GG come il campo data. */
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Quantità non esprimibile nell'unità del prodotto: si mostra subito, prima dell'invio. */
function unitProblem(i: MatchedItem): string | null {
  if (i.newProductName && i.newProductUnit && !isKnownUnit(i.newProductUnit)) {
    return `Unità del nuovo prodotto non valida «${i.newProductUnit}»: usa kg, g, l, ml o pz.`;
  }
  const target = i.productId ? i.productUnit : i.newProductUnit;
  if (!target || !i.quantity || !i.unit) return null;
  const converted = convertQuantity(i.quantity, i.unit, target);
  if (converted.ok) return null;
  return converted.reason === 'unit'
    ? `Il prodotto si misura in ${target}: una quantità in ${i.unit} non si può convertire. Scrivi la quantità in ${target} o scegli un altro prodotto.`
    : `${formatQuantity(i.quantity)} ${i.unit} in ${target} ha più di 3 decimali: arrotonda la quantità.`;
}

/** Problemi che impediscono di creare il lotto della riga; elenco vuoto = riga pronta. */
function lineProblems(i: MatchedItem): string[] {
  const problems: string[] = [];
  if (!i.productId && !i.newProductName) problems.push('Seleziona un prodotto esistente o creane uno nuovo.');
  if (!i.quantity || i.quantity <= 0) problems.push('Quantità deve essere maggiore di zero.');
  if (!VALID_UNITS.includes(i.unit as (typeof VALID_UNITS)[number])) problems.push('Scegli l\'unità.');
  if (!i.lotNumber) problems.push('Lotto mancante.');
  if (!i.expiryDate && !i.noExpiry) problems.push('Indica la scadenza o scegli «Senza scadenza».');
  const unit = unitProblem(i);
  if (unit) problems.push(unit);
  return problems;
}

/** "500 g = 0,5 kg in magazzino", solo quando l'unità della riga è diversa da quella del prodotto. */
function stockHint(i: MatchedItem): string | null {
  const target = i.productId ? i.productUnit : i.newProductUnit;
  if (!target || !i.quantity || !i.unit || canonicalUnit(target) === canonicalUnit(i.unit)) return null;
  const converted = convertQuantity(i.quantity, i.unit, target);
  return converted.ok ? `${formatQuantity(i.quantity)} ${i.unit} = ${formatQuantity(converted.quantity)} ${target} in magazzino` : null;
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
  // Prodotto scelto per ogni riga (chiave: id della riga). Quantità, unità, lotto e scadenza stanno
  // solo in review.items: i due blocchi della pagina mostrano e modificano gli stessi valori.
  const [links, setLinks] = useState<Record<string, ProductLink>>({});
  // Abbinamento OCR → prodotto con ricerca lato server (D31), un risultato per nome normalizzato:
  // undefined = da cercare, null = nessuna corrispondenza.
  const [suggestions, setSuggestions] = useState<Record<string, { productId: number; name: string; unit: string } | null>>({});
  const [matching, setMatching] = useState(false);
  // Nomi (normalizzati) con ricerca non riuscita: non sono "nessuna corrispondenza" (D57).
  const [failedNames, setFailedNames] = useState<string[]>([]);
  const [matchError, setMatchError] = useState('');
  // Nomi dei prodotti scelti, per mostrarli nella riga.
  const [productNames, setProductNames] = useState<Record<number, string>>({});
  const [isCreatingLots, setIsCreatingLots] = useState(false);
  // Salvataggio e rilettura in corso: niente tocchi né modifiche, partirebbero dalla versione vecchia (D64).
  const [savingReview, setSavingReview] = useState(false);
  // Fornitore in creazione: un salvataggio adesso, con la sua rilettura, cancellerebbe la scelta.
  const [addingSupplier, setAddingSupplier] = useState(false);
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
  // Modifiche non ancora salvate: "Conferma e crea lotti" le salva prima di creare i lotti.
  const [dirty, setDirty] = useState(false);
  const [conflictVersion, setConflictVersion] = useState<{ documentId: number; version: number } | null>(null);

  const clearMessages = useCallback(() => {
    setError(null);
    setGlobalMessage(null);
    setLinks((prev) => Object.fromEntries(Object.entries(prev).map(([id, l]) => [id, { ...l, error: null }])));
  }, []);

  const reviewItems = review?.items;
  const matchedItems = useMemo<MatchedItem[]>(
    () => ((reviewItems ?? []) as ReviewItem[]).map((item, idx) => ({
      ...(links[item.id] ?? NO_LINK),
      id: item.id,
      lineIndex: idx,
      productName: String(item.productName ?? ''),
      lotNumber: String(item.lotCode ?? ''),
      quantity: typeof item.quantity === 'number' ? item.quantity : null,
      unit: String(item.unit ?? ''),
      expiryDate: asDay(item.expiryDate),
      noExpiry: !asDay(item.expiryDate) && item.noExpiry === true,
      needsReview: Boolean(item.needsReview),
    })),
    [reviewItems, links]
  );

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
  // Solo i nomi: modificare lotto, quantità o scadenza di una riga non rilancia le ricerche.
  const productNamesKey = JSON.stringify(Array.from(new Set(matchedItems.map((i) => i.productName))).sort());
  useEffect(() => {
    const names: string[] = JSON.parse(productNamesKey);
    const pending = names.filter((n) => n && !(normalizeName(n) in suggestions) && !failedNames.includes(normalizeName(n)));
    if (pending.length === 0) {
      setMatching(false);
      return;
    }
    let active = true;
    // Subito dopo l'OCR; con un nome corretto a mano, solo quando la digitazione si ferma (anche se
    // la prima ricerca non è riuscita: dopo un 429 una ricerca per lettera peggiorerebbe le cose).
    const delay = Object.keys(suggestions).length === 0 && failedNames.length === 0 ? 0 : 500;
    const timer = setTimeout(async () => {
      setMatching(true);
      const found: Record<string, { productId: number; name: string; unit: string } | null> = {};
      let failure: any = null;
      for (const rawName of pending) {
        const normalized = normalizeName(rawName);
        try {
          const results = await listProductsFromBackend({ search: rawName.trim(), limit: PRODUCT_SEARCH_LIMIT });
          const best =
            results.find((p) => normalizeName(p.name) === normalized) ??
            results.find((p) => normalizeName(p.name).includes(normalized)) ??
            null;
          found[normalized] = best ? { productId: best.id, name: best.name, unit: best.defaultUnit } : null;
        } catch (err: any) {
          failure = err; // non blocca: si può riprovare, cercare a mano o creare il prodotto
          // Troppe richieste o rete assente: le ricerche che restano fallirebbero allo stesso modo.
          if (!err?.response || err.response.status === 429) break;
        }
      }
      if (!active) return;
      if (failure) {
        setMatchError(apiErrorMessage(failure, 'Il server non ha risposto alla ricerca.'));
        setFailedNames((prev) => [...prev, ...pending.map(normalizeName).filter((n) => !(n in found))]);
      }
      setSuggestions((prev) => ({ ...prev, ...found }));
      setMatching(false);
    }, delay);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [productNamesKey, suggestions, failedNames]);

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
      const itemsJson = withIds(result.ocrItemsJson ? JSON.parse(result.ocrItemsJson) : []);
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
      setLinks({});
      setDirty(false);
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

  const loadServerReview = (data: Awaited<ReturnType<typeof getReview>>) => {
    setReview({ ...data, items: withIds(data.items ?? []) } as typeof review);
    setDirty(false);
  };

  const handleLoadReview = useCallback(async () => {
    clearMessages();
    setStatus('review');
    try {
      loadServerReview(await getReview(documentId));
      setLinks({});
      setStatus('review');
    } catch (err: any) {
      setError(apiErrorMessage(err, 'Errore durante il caricamento della review.'));
      setErrorSource('other');
      setStatus('error');
    }
  }, [documentId, clearMessages]);

  /** Salva la revisione; false se non è riuscita (messaggio già mostrato). */
  const handleSaveReview = useCallback(async (): Promise<boolean> => {
    if (!review) return false;
    clearMessages();
    setSavingReview(true);
    try {
      const header: ReviewHeader = review.header as ReviewHeader;
      const items: ReviewLineItem[] = (review.items as unknown as ReviewLineItem[]).map((item, idx) => ({
        ...item,
        id: item.id ?? `line-${idx}`,
      }));
      await saveReview(documentId, { header, items, version: review.version });
      // Il messaggio solo dopo la rilettura: chi toccava subito "Conferma e crea lotti" rimandava la
      // versione vecchia e riceveva un conflitto con sé stesso (D64).
      const fresh = await getReview(documentId).catch(() => null);
      if (fresh) loadServerReview(fresh);
      else {
        // Salvata ma non riletta (rete): i dati a schermo sono quelli salvati, la versione è la successiva.
        setReview((prev: any) => ({ ...prev, version: review.version + 1 }));
        setDirty(false);
      }
      setGlobalMessage({
        text: 'Revisione salvata con successo.',
        type: 'success',
      });
      return true;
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
        return false;
      }
      setError(apiErrorMessage(err, 'Errore durante il salvataggio della review.'));
      return false;
    } finally {
      setSavingReview(false);
    }
  }, [documentId, review, clearMessages, setConflictVersion]);

  /** Sovrascrive la review sul server con le modifiche locali e la versione corrente. */
  const handleResolveConflictOverwrite = useCallback(async () => {
    if (!review || !conflictVersion) return;
    clearMessages();
    setSavingReview(true); // come il salvataggio normale: la rilettura cancellerebbe le modifiche (D64)
    try {
      const header: ReviewHeader = review.header as ReviewHeader;
      const items: ReviewLineItem[] = (review.items as unknown as ReviewLineItem[]).map((item, idx) => ({
        ...item,
        id: item.id ?? `line-${idx}`,
      }));
      await saveReview(documentId, { header, items, version: conflictVersion.version });
      loadServerReview(await getReview(documentId));
      setConflictVersion(null);
      setGlobalMessage({
        text: 'Revisione salvata con successo (sovrascrittura).',
        type: 'success',
      });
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
    } finally {
      setSavingReview(false);
    }
  }, [documentId, review, conflictVersion, clearMessages, saveReview, getReview]);

  /** Carica la versione del server, scartando le modifiche locali non salvate. */
  const handleResolveConflictLoadServer = useCallback(async () => {
    if (!documentId) return;
    clearMessages();
    setError(null);
    setSavingReview(true);
    try {
      loadServerReview(await getReview(documentId));
      setConflictVersion(null);
    } catch (err: any) {
      setError(apiErrorMessage(err, 'Errore durante il caricamento della versione del server.'));
    } finally {
      setSavingReview(false);
    }
  }, [documentId, clearMessages, getReview]);

  const patchLine = useCallback(
    (id: string, change: Record<string, unknown>) => {
      clearMessages();
      setDirty(true);
      setReview((prev) => prev && {
        ...prev,
        items: prev.items.map((it) => (it.id === id ? { ...it, ...change } : it)),
      });
    },
    [clearMessages]
  );

  /** Modifica una riga della revisione, da uno qualsiasi dei due blocchi. */
  const updateLine = useCallback(
    // Una data scritta, anche nel primo blocco, toglie "Senza scadenza".
    (id: string, field: string, value: unknown) =>
      patchLine(id, field === 'expiryDate' && value ? { expiryDate: value, noExpiry: false } : { [field]: value }),
    [patchLine]
  );

  // Fornitore del carico (D66): sta nell'intestazione della revisione, quindi si salva con lei.
  const supplier: LoadSupplierChoice = {
    lotSupplierId: typeof review?.header.lotSupplierId === 'number' ? review.header.lotSupplierId : null,
    lotSupplierName: typeof review?.header.lotSupplierName === 'string' ? review.header.lotSupplierName : null,
    noSupplier: review?.header.noSupplier === true,
  };
  const supplierMissing = !hasSupplierChoice(supplier);
  const updateSupplier = useCallback(
    (choice: LoadSupplierChoice) => {
      clearMessages();
      setDirty(true);
      setReview((prev) => prev && { ...prev, header: { ...prev.header, ...choice } });
    },
    [clearMessages]
  );

  /** Toglie la riga: non viene salvata e non crea nessun lotto. */
  const removeLine = useCallback(
    (id: string) => {
      clearMessages();
      setDirty(true);
      setReview((prev) => prev && { ...prev, items: prev.items.filter((it) => it.id !== id) });
      setLinks(({ [id]: _removed, ...rest }) => rest);
    },
    [clearMessages]
  );

  /** Riga aggiunta a mano (l'OCR non l'ha letta): entra nella revisione come le altre. */
  const addLine = useCallback(() => {
    clearMessages();
    setDirty(true);
    setReview((prev) => {
      if (!prev) return prev;
      const used = new Set(prev.items.map((it) => it.id));
      let n = 1;
      while (used.has(`manual-${n}`)) n += 1;
      return {
        ...prev,
        items: [...prev.items, {
          id: `manual-${n}`, productName: '', quantity: null, unit: null, lotCode: null, expiryDate: null,
          notes: null, confidence: 'high', needsReview: false,
        }],
      };
    });
  }, [clearMessages]);

  const updateLink = useCallback(
    (id: string, change: Partial<ProductLink>) => {
      clearMessages();
      setLinks((prev) => ({ ...prev, [id]: { ...(prev[id] ?? NO_LINK), ...change, error: null } }));
    },
    [clearMessages]
  );

  const handleSelectProduct = useCallback(
    (id: string, match: { productId: number; name: string; unit: string }) => {
      setProductNames((prev) => ({ ...prev, [match.productId]: match.name }));
      updateLink(id, { productId: match.productId, productUnit: match.unit, newProductName: null, newProductUnit: null });
    },
    [updateLink]
  );

  const setLineErrors = useCallback((errors: Record<string, string>) => {
    setLinks((prev) => {
      const next = { ...prev };
      for (const [id, error] of Object.entries(errors)) next[id] = { ...(next[id] ?? NO_LINK), error };
      return next;
    });
  }, []);

  const validateAllItems = useCallback((): boolean => {
    const errors: Record<string, string> = {};
    for (const item of matchedItems) {
      const problems = lineProblems(item);
      if (problems.length > 0) errors[item.id] = problems.join(' ');
    }
    setLineErrors(errors);
    return Object.keys(errors).length === 0;
  }, [matchedItems, setLineErrors]);

  const handleCreateLots = useCallback(async () => {
    clearMessages();
    if (!validateAllItems()) {
      setError('Correggi gli errori evidenziati nelle righe.');
      return;
    }
    if (supplierMissing) {
      setError('Scegli il fornitore della merce.');
      return;
    }
    setIsCreatingLots(true);
    // I lotti nascono sempre dalla revisione salvata: prima le modifiche ancora aperte.
    if ((dirty || !review?.version) && !(await handleSaveReview())) {
      setIsCreatingLots(false);
      return;
    }
    try {
      const itemsPayload: Array<{
        lineIndex: number;
        productId?: number;
        newProduct?: { name: string; unit: string };
        lotNumber?: string;
        quantity: number;
        unit: string;
        expiryDate?: string;
        noExpiry?: boolean;
      }> = matchedItems.map((i) => ({
        lineIndex: i.lineIndex,
        productId: i.productId ?? undefined,
        newProduct: i.newProductName
          ? { name: i.newProductName, unit: i.newProductUnit ?? i.unit }
          : undefined,
        lotNumber: i.lotNumber || undefined,
        quantity: i.quantity ?? 0,
        unit: i.unit as 'kg' | 'g' | 'l' | 'ml' | 'pz',
        expiryDate: i.expiryDate || undefined,
        noExpiry: i.noExpiry || undefined,
      }));
      await createLots(documentId, { supplierId: supplier.lotSupplierId ?? undefined, items: itemsPayload });
      setStatus('linked');
      // Ricarica catalogo prodotti dal backend per includere i nuovi prodotti creati (cache prodotti aggiornata).
      refreshMatches();
      setGlobalMessage({
        text: 'I lotti sono stati creati: li trovi in Inventario.',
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
        const errors: Record<string, string> = {};
        for (const re of rowErrors as any[]) {
          const line = matchedItems.find((i) => i.lineIndex === re.lineIndex);
          if (line) errors[line.id] = String(re.msg ?? re.message ?? re.detail ?? JSON.stringify(re));
        }
        setLineErrors(errors);
        setError('Correggi gli errori evidenziati nelle righe.');
      } else {
        setError(apiErrorMessage(err, 'Errore durante la creazione dei lotti.'));
      }
    }
  }, [documentId, matchedItems, validateAllItems, clearMessages, refreshMatches, dirty, review, handleSaveReview, setLineErrors, supplierMissing, supplier.lotSupplierId]);

  // ---------- Render item row ----------
  // Una scheda per riga (D51): prima la ricerca del prodotto a tutta larghezza, poi il prodotto
  // nuovo, poi i dati del lotto. Una colonna sul telefono, due da md dove i campi restano leggibili.
  const renderItemRow = (item: MatchedItem) => {
    const match = matchProduct(item.productName);
    const hint = stockHint(item);
    const unitError = item.error ? null : unitProblem(item);
    const lineNumber = item.lineIndex + 1;
    const fieldId = `review-line-${item.lineIndex}`;
    // Senza una scelta il prodotto nuovo prende l'unità della riga: il campo mostra quella.
    const newUnit = item.newProductUnit ?? (VALID_UNITS.find((u) => u === item.unit) ?? '');
    return (
      <div
        key={item.id}
        data-testid="review-line"
        role="group"
        aria-labelledby={`${fieldId}-title`}
        className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-3 md:p-4 mb-3 space-y-4"
      >
        <div>
          <div className="flex items-center gap-2">
            <h3 id={`${fieldId}-title`} className="font-semibold text-gray-900 dark:text-white">Riga {lineNumber}</h3>
            <NeedsReviewBadge needsReview={item.needsReview} size="sm" />
          </div>
          <p className="text-sm text-gray-600 dark:text-gray-300 break-words">
            {item.productName ? <>Nel documento: <strong>{item.productName}</strong></> : 'Nessuna descrizione nel documento.'}
          </p>
        </div>

        <div role="group" aria-labelledby={`${fieldId}-product`} className={SEARCH_TOUCH_CLASS}>
          <p id={`${fieldId}-product`} className={LABEL_CLASS}>Prodotto in magazzino</p>
          {item.productId ? (
            <div
              data-testid={`review-product-${item.lineIndex}`}
              className="flex items-center justify-between gap-2 pl-3 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-900/30 text-sm text-emerald-700 dark:text-emerald-300"
            >
              <span className="min-w-0 break-words font-medium">{productNames[item.productId] ?? match?.name ?? item.productName}</span>
              <button
                type="button"
                onClick={() => updateLink(item.id, { productId: null, productUnit: null })}
                disabled={isCreatingLots}
                className="shrink-0 px-3 text-gray-600 dark:text-gray-300 underline disabled:opacity-50"
              >
                Modifica
              </button>
            </div>
          ) : (
            <>
              <ProductSearchSelect
                label={`Cerca prodotto esistente, riga ${lineNumber}`}
                placeholder="Cerca prodotto esistente…"
                testId={`review-search-${item.lineIndex}`}
                value={null}
                disabled={isCreatingLots}
                onChange={(p) =>
                  p && handleSelectProduct(item.id, { productId: p.id, name: p.name, unit: p.defaultUnit })
                }
              />
              {match && match.productId !== null && (
                <button
                  type="button"
                  onClick={() => handleSelectProduct(item.id, { productId: match.productId as number, name: match.name, unit: match.unit })}
                  className="mt-2 w-full px-3 py-2 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/30 text-left text-sm text-blue-700 dark:text-blue-300 break-words disabled:opacity-50"
                  disabled={isCreatingLots}
                >
                  Usa prodotto esistente: {match.name}
                </button>
              )}
            </>
          )}
        </div>

        {!item.productId && (
          <div className="border-t border-gray-200 dark:border-brand-700 pt-3">
            <p className="font-medium text-sm text-gray-700 dark:text-gray-300">oppure crea un prodotto nuovo</p>
            <p className="mb-2 text-xs text-gray-600 dark:text-gray-400">
              Solo se non lo trovi qui sopra: un prodotto nuovo ha gli allergeni ancora da confermare.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label htmlFor={`${fieldId}-new-name`} className={LABEL_CLASS}>Nome del prodotto nuovo</label>
                <input
                  id={`${fieldId}-new-name`}
                  type="text"
                  value={item.newProductName ?? ''}
                  onChange={(e) => updateLink(item.id, { newProductName: e.target.value || null })}
                  disabled={isCreatingLots}
                  className={FIELD_CLASS}
                  placeholder="Nome nuovo prodotto"
                />
              </div>
              <div>
                <label htmlFor={`${fieldId}-new-unit`} className={LABEL_CLASS}>Unità del prodotto nuovo</label>
                <select
                  id={`${fieldId}-new-unit`}
                  value={newUnit}
                  onChange={(e) => updateLink(item.id, { newProductUnit: e.target.value || null })}
                  disabled={isCreatingLots}
                  className={FIELD_CLASS}
                >
                  {!newUnit && <option value="">Unità</option>}
                  {VALID_UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        )}

        <div className="border-t border-gray-200 dark:border-brand-700 pt-3 grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${fieldId}-quantity`} className={LABEL_CLASS}>Quantità</label>
            <input
              id={`${fieldId}-quantity`}
              type="number"
              value={item.quantity ?? ''}
              onChange={(e) => updateLine(item.id, 'quantity', e.target.value ? Number(e.target.value) : null)}
              min="0"
              step="0.001"
              disabled={isCreatingLots}
              className={FIELD_CLASS}
              placeholder="Quantità"
            />
          </div>
          <div>
            <label htmlFor={`${fieldId}-unit`} className={LABEL_CLASS}>Unità</label>
            <select
              id={`${fieldId}-unit`}
              value={item.unit}
              onChange={(e) => updateLine(item.id, 'unit', e.target.value || null)}
              disabled={isCreatingLots}
              className={FIELD_CLASS}
            >
              <option value="">Unità</option>
              {VALID_UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${fieldId}-lot`} className={LABEL_CLASS}>Lotto</label>
            <input
              id={`${fieldId}-lot`}
              type="text"
              value={item.lotNumber}
              onChange={(e) => updateLine(item.id, 'lotCode', e.target.value || null)}
              disabled={isCreatingLots}
              className={FIELD_CLASS}
              placeholder="Lotto"
            />
          </div>
          <div>
            <label htmlFor={`${fieldId}-expiry`} className={LABEL_CLASS}>Scadenza</label>
            <input
              id={`${fieldId}-expiry`}
              type="date"
              value={item.expiryDate}
              onChange={(e) => updateLine(item.id, 'expiryDate', e.target.value || null)}
              disabled={isCreatingLots || item.noExpiry}
              className={FIELD_CLASS}
              placeholder="Scadenza"
            />
            <label className="mt-1 flex items-center gap-2 min-h-[44px] text-sm text-gray-700 dark:text-gray-300">
              <input
                type="checkbox"
                className="h-5 w-5 shrink-0"
                checked={item.noExpiry}
                disabled={isCreatingLots}
                onChange={(e) => patchLine(item.id, e.target.checked ? { noExpiry: true, expiryDate: null } : { noExpiry: false })}
              />
              Senza scadenza
            </label>
            {item.expiryDate && item.expiryDate < today() && (
              <p data-testid="review-expired" className="text-sm text-amber-700 dark:text-amber-300">
                Questa data è già passata: controllala. Puoi caricare lo stesso il lotto.
              </p>
            )}
          </div>
        </div>

        {item.error && (
          <p className="text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-xl p-2 break-words" role="alert">
            ⚠ {item.error}
          </p>
        )}
        <div className="flex items-center justify-between gap-2">
          {unitError ? (
            <p role="alert" data-testid="review-unit-error" className="min-w-0 text-sm text-red-600 dark:text-red-400">{unitError}</p>
          ) : (
            <span className="min-w-0 text-sm text-gray-600 dark:text-gray-300" data-testid="review-stock-hint">{hint}</span>
          )}
          <button
            type="button"
            onClick={() => removeLine(item.id)}
            disabled={isCreatingLots}
            aria-label={`Togli dal carico la riga ${lineNumber}`}
            className="shrink-0 min-h-[44px] text-sm px-2 text-red-700 dark:text-red-300 hover:underline disabled:opacity-50"
          >
            Togli riga
          </button>
        </div>
      </div>
    );
  };

  const unsearched = matchedItems.filter((i) => !i.productId && failedNames.includes(normalizeName(i.productName)));
  const allValid = matchedItems.every((i) => lineProblems(i).length === 0);
  const createLotsDisabled =
    isCreatingLots ||
    status === 'linked' ||
    !allValid ||
    supplierMissing ||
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
      <fieldset disabled={savingReview} aria-busy={savingReview} className="min-w-0 space-y-6">
        <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
            Review documento
          </h2>
          <ReviewHeaderComponent
            header={header as any}
            onChange={(field: any, value: any) => {
              clearMessages();
              setDirty(true);
              // Fornitore del documento corretto dopo la scelta: va scelto di nuovo, altrimenti la
              // revisione direbbe un nome e i lotti ne porterebbero un altro (D66).
              const again = field === 'supplierName' && value !== header.supplierName ? NO_SUPPLIER_CHOICE : {};
              setReview((prev: any) => ({
                ...prev,
                header: { ...prev.header, [field]: value, ...again },
              }));
            }}
          />
          <OCRReviewItems
            items={items as any}
            onUpdateItem={updateLine}
            onRemoveItem={removeLine}
            onApplySuggestedLotCode={(itemId: string) => {
              const suggested = reviewItems?.find((it) => it.id === itemId)?.suggestedLotCode;
              if (suggested) updateLine(itemId, 'lotCode', suggested);
            }}
            disabled={isCreatingLots}
          />
        </div>
        <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-4 md:p-6 mt-6">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
            Abbinamento prodotti
          </h2>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
            Scegli il fornitore, poi assegna ogni riga a un prodotto esistente o creane uno nuovo.
          </p>
          <LoadSupplier
            ocrName={typeof header.supplierName === 'string' ? header.supplierName : ''}
            needsReview={header.supplierNeedsReview === true}
            value={supplier}
            disabled={isCreatingLots || !review}
            onChange={updateSupplier}
            onBusyChange={setAddingSupplier}
          />
          {matching && (
            <div className="flex items-center gap-2 mb-4" role="status">
              <div className="animate-spin rounded-full h-4 w-4 border-2 border-primary-600 border-t-transparent" />
              <span className="text-gray-700 dark:text-gray-300">Ricerca dei prodotti corrispondenti…</span>
            </div>
          )}
          {!matching && unsearched.length > 0 && (
            <div className="mb-4 p-3 text-sm text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-xl" role="alert" data-testid="review-match-error">
              <p>
                Ricerca dei prodotti non riuscita per {unsearched.length === 1 ? 'la riga' : 'le righe'}{' '}
                {unsearched.map((i) => i.lineIndex + 1).join(', ')}: potrebbero essere già in catalogo. {matchError}
              </p>
              <button type="button" onClick={() => setFailedNames([])} disabled={isCreatingLots} className="min-h-[44px] font-medium underline disabled:opacity-50">
                Riprova la ricerca
              </button>
            </div>
          )}
          {matchedItems.map((item) => renderItemRow(item))}
          {matchedItems.length === 0 && <div className="p-4">Nessuna riga: aggiungi i prodotti a mano.</div>}
          <Button type="button" variant="secondary" onClick={addLine} disabled={isCreatingLots || !review} className="h-11 w-full sm:w-auto mb-4">
            + Aggiungi riga prodotto
          </Button>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button
            onClick={handleSaveReview}
            variant="secondary"
            disabled={isCreatingLots || addingSupplier || !review}
            className="w-full sm:w-auto"
          >
            {savingReview ? 'Salvataggio…' : 'Salva revisione'}
          </Button>
          <Button
            onClick={handleCreateLots}
            variant="primary"
            disabled={createLotsDisabled}
            className="w-full sm:w-auto"
          >
            {isCreatingLots ? 'Creazione…' : 'Conferma e crea lotti'}
          </Button>
          {(!allValid || (supplierMissing && matchedItems.length > 0)) && (
            <span data-testid="review-incomplete" className="text-xs text-gray-600 dark:text-gray-300 self-center">
              {supplierMissing && 'Per creare i lotti scegli il fornitore della merce. '}
              {!allValid && (
                <>
                  Per creare i lotti completa prodotto, quantità, unità, lotto e scadenza. Righe da completare:{' '}
                  {matchedItems.filter((i) => lineProblems(i).length > 0).map((i) => i.lineIndex + 1).join(', ')}.
                </>
              )}
            </span>
          )}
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
      </fieldset>
    );
  };

  return (
    <div className="space-y-6">
      {renderStatusContent()}
    </div>
  );
};
