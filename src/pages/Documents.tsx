import React, { useEffect, useState } from 'react';
import {
  documentRepo,
  listDocumentsFromBackend,
  uploadDocumentBackend,
} from '../repositories/documentRepository';
import { db } from '../repositories/db';
import { createLot, createItem, createMovement, listMovementsByDocument, getStockByDocument } from '../repositories/inventoryRepository';
import { listProductsFromBackend } from '../repositories/productRepository';
import { apiUrl } from '../api/client';
import { InventoryMovement } from '../domain/inventoryTypes';
import type { ProductListItem, DocumentListItem } from '../models';
import type { StockByDocument } from '../repositories/inventoryRepository';
import { Button } from '../components/ui/Button';
import { StatusBadge } from '../components/ui/StatusBadge';
import { NumberStepper } from '../components/ui/NumberStepper';
import { ReviewHeader } from '../components/ui/ReviewHeader';
import { OCRReviewItems } from '../components/ui/OCRReviewItems';
import { ConfidenceBadge, NeedsReviewBadge } from '../components/ui/ConfidenceBadge';
import { DocumentReviewPanel } from '../components/ui/DocumentReviewPanel';
import { AnimatedPage } from '../components/ui/PageHeader';
import { useCapabilities } from '../auth/AuthContext';
import { useOCRReview } from '../hooks/useOCRReview';
import type { OCRReviewState, DocumentLineItem, ReviewLineItem } from '../../docs/ocr-api-types';
import type { UnitOfMeasure } from '../domain/inventoryTypes';
import { validateHeader, validateLineItem } from '../util/ocr';

/**
 * Documents page – OCR workflow with backend API integration.
 * Create operations are restricted by role-based permissions.
 * Lettura users can only view history, cannot process OCR or create inventory.
 */
const Documents: React.FC = () => {
  const { canCreate } = useCapabilities();
  const {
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
  } = useOCRReview();

  const [history, setHistory] = useState<DocumentListItem[]>([]);
  const [isDocumentSaved, setIsDocumentSaved] = useState(false);
  const [savedDocumentId, setSavedDocumentId] = useState<string | null>(null);
  const [linkedMovements, setLinkedMovements] = useState<InventoryMovement[]>([]);
  const [stockSummary, setStockSummary] = useState<StockByDocument | null>(null);
  const [outCreateOpen, setOutCreateOpen] = useState(false);
  const [outProductId, setOutProductId] = useState<number | null>(null);
  const [outQuantity, setOutQuantity] = useState<number | null>(null);
  const [outLoading, setOutLoading] = useState(false);
  const [products, setProducts] = useState<ProductListItem[]>([]);
const [uploadLoading, setUploadLoading] = useState(false);
const [uploadError, setUploadError] = useState<string | null>(null);
const [uploadedDocument, setUploadedDocument] = useState<DocumentListItem | null>(null);

  useEffect(() => {
    const load = async () => {
      const docs: DocumentListItem[] = await listDocumentsFromBackend({ fetchAll: true });
      setHistory(docs);
    };
    load();
  }, []);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canCreate) return;
    const f = e.target.files?.[0] ?? null;
    if (!f) return;
    if (!['image/', 'application/pdf'].some((type) => f.type.startsWith(type))) {
      alert('Formato file non supportato. Usa immagini o PDF.');
      return;
    }
    selectFile(f);
  };

  const handleUpload = async () => {
    if (!canCreate) return;
    await startOCR();
  };

  /** Backend-first document file upload. Does not save binary to IndexedDB. */
  const handleUploadDocument = async (file: File) => {
    if (!canCreate) return;
    setUploadLoading(true);
    setUploadError(null);
    try {
      const doc = await uploadDocumentBackend(file);
      setUploadedDocument(doc);
      setUploadError(null);
      // Refresh the document list so the newly uploaded doc is visible.
      const docs = await listDocumentsFromBackend();
      setHistory(docs);
    } catch (err: any) {
      const message = err?.response?.data?.detail || err?.message || 'Errore durante il caricamento del documento.';
      setUploadError(message);
      console.error('Upload documento fallito:', err);
    } finally {
      setUploadLoading(false);
    }
  };

  const handleCancel = () => {
    cancelOCR();
  };

  const handleReset = () => {
    const hasUnsavedChanges = state.selectedFile || state.status === 'ready';
    if (hasUnsavedChanges && !isDocumentSaved) {
      if (window.confirm('Annulla e scarta? Le modifiche non salvate andranno perse.')) {
        setIsDocumentSaved(false);
        reset();
      }
    } else {
      setIsDocumentSaved(false);
      reset();
    }
  };

  const fileToBase64 = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  const saveDocument = async () => {
    if (!canCreate || !state.selectedFile) return;
    const extractedFields = {
      header: {
        documentNumber: state.header.documentNumber ?? undefined,
        documentDate: state.header.documentDate ?? undefined,
        supplierName: state.header.supplierName ?? undefined,
        notes: state.header.notes ?? undefined,
      },
      items: state.items.map(({ originalValues, isModified, needsReview, confidence, reviewReasons, reviewCodes, reviewMessages, lotCodeSource, lotCodeNeedsReview, suggestedLotCode, suggestedLotCodeSource, ...item }: ReviewLineItem) => ({
        ...item,
        quantity: item.quantity ?? undefined,
        unit: item.unit ?? undefined,
        lotCode: item.lotCode ?? undefined,
        expiryDate: item.expiryDate ?? undefined,
        notes: item.notes ?? undefined,
      })),
    };
    const doc = {
      fileName: state.selectedFile.name,
      fileData: await fileToBase64(state.selectedFile),
      rawText: state.rawText,
      extractedFields,
      status: 'saved' as const,
      createdAt: new Date().toISOString(),
    };
    const docId = await documentRepo.add(doc);
    alert('Documento salvato.');
    const docs = await listDocumentsFromBackend();
    setHistory(docs);
    setIsDocumentSaved(true);
    setSavedDocumentId(docId);
    await loadStockSummary(docId);
    await loadProducts();
    setLinkedMovements([]);
    reset();  };

  const createInventoryFromItems = async () => {
    if (!canCreate) return;
    const validItems = state.items.filter((item: ReviewLineItem) => {
      const validation = validateLineItem(item);
      return !item.needsReview && validation.isValid;
    });

    if (validItems.length === 0) {
      alert('Nessun prodotto valido e verificato. Controlla le righe evidenziate.');
      return;
    }

    let createdCount = 0;
    for (const item of validItems) {
      const matches = await db.inventoryItems
        .where('name')
        .equals(item.productName)
        .toArray();

      if (matches.length > 1) {
        alert('Più prodotti corrispondono. Seleziona manualmente nella schermata Inventario.');
        continue;
      }

      if (matches.length === 0) {
        if (window.confirm(`Creare nuovo prodotto "${item.productName}"?`)) {
          const newItem = await createItem({
            name: item.productName,
            sku: '',
            defaultUnit: item.unit || 'pz',
            notes: '',
          });
          const itemId = newItem.id;
          const unit = (item.unit || newItem.defaultUnit) as UnitOfMeasure;
          if (window.confirm(`Creare lotto per "${item.productName}" con quantità ${item.quantity} ${unit}?`)) {
            await createLot({
              itemId,
              lotNumber: item.lotCode ?? undefined,
              quantity: item.quantity || 0,
              unit,
              expiryDate: item.expiryDate ?? undefined,
              supplier: state.header.supplierName ?? undefined,
              purchaseDocumentRef: state.header.documentNumber ?? undefined,
              documentId: savedDocumentId ?? undefined,
            });
            createdCount++;
          }
        }
        continue;
      }

      const itemId = matches[0].id;
      const unit = (item.unit || matches[0].defaultUnit) as UnitOfMeasure;
      if (window.confirm(`Creare lotto per "${matches[0].name}" con quantità ${item.quantity} ${unit}?`)) {
        await createLot({
          itemId,
          lotNumber: item.lotCode ?? undefined,
          quantity: item.quantity || 0,
          unit,
          expiryDate: item.expiryDate ?? undefined,
          supplier: state.header.supplierName ?? undefined,
          purchaseDocumentRef: state.header.documentNumber ?? undefined,
          documentId: savedDocumentId ?? undefined,
        });
        createdCount++;
      }
    }

    if (createdCount > 0) {
      alert(`${createdCount} lotto/i creato/i.`);
      await refreshLinkedMovements();
    }
  };

  /** Refresh linked movements and stock summary for the saved document. */
  async function refreshLinkedMovements() {
    if (!savedDocumentId) return;
    const movements = await listMovementsByDocument(savedDocumentId);
    setLinkedMovements(movements);
    await loadStockSummary(savedDocumentId);
  }

  /** Load stock summary for the saved document. */
  async function loadStockSummary(documentId: string) {
    try {
      const summary = await getStockByDocument(documentId);
      setStockSummary(summary);
    } catch (err) {
      console.error('Failed to load stock summary:', err);
      setStockSummary(null);
    }
  }

  /** Load available products for OUT movement creation. */
  async function loadProducts() {
    const loaded = await listProductsFromBackend();
    setProducts(loaded);
  }

  /** Create an OUT movement linked to the saved document. */
  async function createOutMovement() {
    if (!savedDocumentId || !outProductId || !outQuantity) return;
    if (outQuantity <= 0) {
      alert('La quantità deve essere maggiore di zero.');
      return;
    }
    setOutLoading(true);
    try {
      await createMovement({
        itemId: outProductId.toString(),
        lotId: null,
        type: 'OUT',
        quantityDelta: outQuantity,
        unit: 'pz',
        reason: `Movimento di uscita creato da documento ${savedDocumentId} (${state.header.documentNumber ?? 'nessun numero'})`,
        documentId: savedDocumentId,
      });
      await refreshLinkedMovements();
      setOutCreateOpen(false);
      setOutProductId(null);
      setOutQuantity(null);
      alert('Movimento di uscita creato e collegato al documento.');
    } catch (err) {
      console.error(err);
      alert('Errore durante la creazione del movimento di uscita.');
    } finally {
      setOutLoading(false);
    }
  }

  /** Create an IN movement from the saved document for a given item. */
  async function createMovementFromDocument(itemId: string, productName: string, quantity: number, unit: UnitOfMeasure, lotId?: string | null) {
    if (!savedDocumentId) return;
    await createMovement({
      itemId,
      lotId,
      type: 'create_lot',
      quantityDelta: quantity,
      unit,
      reason: `Movimento creato da documento ${savedDocumentId} (${state.header.documentNumber ?? 'nessun numero'})`,
      documentId: savedDocumentId,
    });
    await refreshLinkedMovements();
    alert(`Movimento di entrata creato per "${productName}" e collegato al documento.`);
  }

  // Open document from history - creates object URL from base64 data
  const handleViewDocument = async (docId: string) => {
    const newTab = window.open('', '_blank');
    if (!newTab) {
      alert('Impossibile aprire il documento. Il browser sta bloccando i popup.');
      return;
    }

    try {
      const doc = await documentRepo.getById(docId);
      if (!doc || !doc.fileData) {
        newTab.close();
        alert('Documento non trovato o dati non disponibili.');
        return;
      }

      const base64Data = doc.fileData;
      const mimeMatch = base64Data.match(/^data:([^;]+);base64,/);
      const mimeType = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
      const byteCharacters = atob(base64Data.split(',')[1] || base64Data);
      const byteArrays = [];
      for (let i = 0; i < byteCharacters.length; i += 512) {
        const slice = byteCharacters.slice(i, i + 512);
        const byteNumbers = new Array(slice.length);
        for (let j = 0; j < slice.length; j++) {
          byteNumbers[j] = slice.charCodeAt(j);
        }
        byteArrays.push(new Uint8Array(byteNumbers));
      }
      const blob = new Blob(byteArrays, { type: mimeType });
      const url = URL.createObjectURL(blob);

      newTab.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      console.error('Error opening document:', e);
      newTab.close();
      alert('Errore durante l\'apertura del documento.');
    }
  };

  // ----- Render -----
  const headerValidation = validateHeader(state.header);

  return (
    <AnimatedPage>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Documenti</h1>
        </div>

        {/* Upload area - only for users with create capability */}
        {canCreate && (
          <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
            <label className="block font-medium mb-2 text-gray-900 dark:text-white">Carica immagine o PDF</label>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <input
                type="file"
                accept="image/*,application/pdf"
                onChange={handleFileChange}
                id="file-upload"
                className="sr-only"
                disabled={state.status === 'uploading' || state.status === 'processing'}
              />
              <label
                htmlFor="file-upload"
                className="cursor-pointer px-4 py-2 bg-primary-600 text-white rounded-xl hover:bg-primary-700 text-center transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Scegli file...
              </label>
              {state.selectedFile && (
                <span className="text-gray-700 dark:text-gray-300 break-all text-sm flex items-center gap-2">
                  {state.selectedFile.name}
                  <Button
                    variant="ghost"
                    onClick={() => selectFile(null)}
                    disabled={state.status === 'uploading' || state.status === 'processing'}
                    className="px-2 py-1 text-red-600"
                  >
                    Rimuovi
                  </Button>
                </span>
              )}
            </div>
            {state.selectedFile && (
              <div className="flex flex-col sm:flex-row sm:items-center sm:space-x-2 space-y-2 sm:space-y-0 mt-4">
                {state.status === 'idle' && (
                  <Button onClick={handleUpload} variant="primary" className="w-full sm:w-auto">
                    Esegui OCR
                  </Button>
                )}
                {(state.status === 'uploading' || state.status === 'processing') && (
                  <>
                    <div className="flex items-center gap-2 w-full sm:w-auto">
                      <div className="animate-spin rounded-full h-5 w-5 border-2 border-primary-600 border-t-transparent" aria-hidden="true" />
                      <span className="text-gray-700 dark:text-gray-300">
                        {state.status === 'uploading' ? 'Caricamento...' : 'Elaborazione OCR in corso…'}
                      </span>
                    </div>
                    <Button
                      onClick={handleCancel}
                      variant="ghost"
                      className="w-full sm:w-auto"
                    >
                      Annulla
                    </Button>
                  </>
                )}
                {state.status === 'error' && (
                  <div className="flex flex-col sm:flex-row sm:items-center sm:space-x-2 space-y-2 sm:space-y-0 w-full">
                    <span className="text-red-600 dark:text-red-400 text-sm flex items-center gap-1">
                      ⚠ {state.error}
                    </span>
                    <Button onClick={handleUpload} variant="primary" className="w-full sm:w-auto">
                      Riprova
                    </Button>
                    <Button onClick={handleReset} variant="ghost" className="w-full sm:w-auto">
                      Annulla
                    </Button>
                  </div>
                )}
              </div>
            )}
            {(state.status === 'uploading' || state.status === 'processing') && (
              <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
                L'analisi OCR può richiedere decine di secondi. Attendere prego.
              </p>
            )}
          </div>
        )}

        {/* Backend-first document file upload */}
        {canCreate && (
          <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
            <h2 className="text-lg font-semibold mb-3 text-gray-900 dark:text-white">Carica documento</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
              Carica un file PDF, PNG o JPEG. Il file viene salvato sul backend; non viene memorizzato in locale.
            </p>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-4">
              <input
                type="file"
                accept="application/pdf,image/png,image/jpeg"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  if (!f) return;
                  setUploadError(null);
                  handleUploadDocument(f);
                }}
                id="document-file-upload"
                className="sr-only"
                disabled={uploadLoading}
              />
              <label
                htmlFor="document-file-upload"
                className="cursor-pointer px-4 py-2 bg-primary-600 text-white rounded-xl hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Carica documento
              </label>
              {uploadedDocument && (
                <span className="text-gray-700 dark:text-gray-300 break-all text-sm flex items-center gap-2">
                  {uploadedDocument.file_name}
                  <Button
                    variant="secondary"
                    onClick={() => {
                      window.open(apiUrl(`/documents/${uploadedDocument.id}/file`), '_blank');
                    }}
                    disabled={uploadLoading}
                    className="px-2 py-1"
                  >
                    Apri file
                  </Button>
                </span>
              )}
            </div>
            {uploadLoading && (
              <div className="flex items-center gap-2 w-full sm:w-auto mb-2">
                <div className="animate-spin rounded-full h-5 w-5 border-2 border-primary-600 border-t-transparent" aria-hidden="true" />
                <span className="text-gray-700 dark:text-gray-300">Caricamento in corso…</span>
              </div>
            )}
            {uploadError && (
              <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-xl p-4 mb-4">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-red-600 dark:text-red-400" aria-hidden="true">⚠</span>
                  <span className="font-medium text-red-700 dark:text-red-300">Errore durante il caricamento</span>
                </div>
                <p className="text-red-600 dark:text-red-400 text-sm">{uploadError}</p>
              </div>
            )}
          </div>
        )}

        {/* Nuovo flusso OCR → Review → Create Lots (documenti caricati sul backend) */}
        {uploadedDocument && (
          <DocumentReviewPanel documentId={uploadedDocument.id} />
        )}

        {/* Lettura user notice */}
        {!canCreate && (
          <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-700 rounded-xl p-4">
            <p className="text-blue-700 dark:text-blue-300 text-sm">
              Modalità di sola lettura. Contatta l'amministratore per caricare documenti o aggiornare l'inventario.
            </p>
          </div>
        )}

        {/* Error state (non-uploading errors) */}
        {state.status === 'error' && !state.selectedFile && (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-xl p-4">
            <div className="flex items-center gap-2 mb-2">
              <span className="text-red-600 dark:text-red-400" aria-hidden="true">⚠</span>
              <span className="font-medium text-red-700 dark:text-red-300">Errore durante l'elaborazione</span>
            </div>
            <p className="text-red-600 dark:text-red-400 text-sm mb-3">{state.error}</p>
            <Button onClick={handleReset} variant="secondary">
              Riprova con un altro file
            </Button>
          </div>
        )}

        {/* Results panel - show when we have OCR results */}
        {state.status === 'ready' && (
          <>
            {/* Raw text collapsible panel */}
            {state.rawText && (
              <details className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-4 group">
                <summary className="flex items-center justify-between cursor-pointer list-none">
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Testo estratto (OCR)</h2>
                  <span className="text-sm text-gray-500 dark:text-gray-400 group-open:rotate-180 transition-transform">▼</span>
                </summary>
                <textarea
                  readOnly
                  value={state.rawText}
                  rows={6}
                  className="mt-3 w-full p-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-gray-50 dark:bg-gray-800 font-mono text-sm text-gray-900 dark:text-gray-100"
                  aria-label="Testo grezzo estratto dall'OCR"
                />
              </details>
            )}

            {/* Header review */}
            <ReviewHeader
              header={{
                ...state.header,
                originalValues: state.header.originalValues,
                isModified: state.header.isModified,
              }}
              onChange={updateHeader}
              disabled={!canCreate}
              anomalyBreakdown={headerAnomalyBreakdown}
            />

            {/* Line items review */}
            <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                  Prodotti estratti
                  {hasItemsNeedingReview && (
                    <NeedsReviewBadge needsReview={true} size="sm" />
                  )}
                  {itemsNeedingReviewCount > 0 && (
                    <span className="text-xs bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 px-2 py-0.5 rounded">
                      {itemsNeedingReviewCount} da verificare
                    </span>
                  )}
                </h2>
                {totalReviewCount > 0 && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 px-2 py-0.5 rounded">
                      {totalReviewCount} anomalie totali
                    </span>
                  </div>
                )}
              </div>
              <OCRReviewItems
                items={state.items}
                onUpdateItem={updateItem}
                onRemoveItem={removeItem}
                onApplySuggestedLotCode={applySuggestedLotCode}
                onApplyGlobalLotCode={applyGlobalLotCode}
                disabled={!canCreate}
              />
            </div>

            {/* Diagnostic info */}
            <div className="bg-gray-50 dark:bg-brand-900/30 rounded-xl border border-gray-200 dark:border-brand-700 p-4 text-sm text-gray-600 dark:text-gray-400">
              <div className="flex flex-wrap gap-4">
                <span>Motore: <code className="font-mono">{state.engine}</code></span>
                <span>Tempo elaborazione: {state.processingTimeMs} ms</span>
                <span>Righe: {state.items.length}</span>
              </div>
            </div>

            {/* Action buttons */}
            <div className="flex flex-wrap gap-3">
              <Button onClick={saveDocument} variant="secondary" disabled={!canCreate}>
                Salva Documento
              </Button>
              <Button
                onClick={createInventoryFromItems}
                disabled={!canCreate || hasItemsNeedingReview || headerNeedsReview || !isDocumentSaved}
                variant="primary"
              >
                Crea lotti inventario
              </Button>
              {(hasItemsNeedingReview || headerNeedsReview || !isDocumentSaved) && (
                <span className="flex items-center text-sm text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-xl px-3 py-2">
                  Rivedi e salva il documento prima di creare i lotti.
                </span>
              )}
              <Button onClick={handleReset} variant="ghost" disabled={!canCreate}>
                {isDocumentSaved ? 'Nuovo documento' : 'Annulla e scarta'}
              </Button>
            </div>

            {/* Linked movements section */}
            {savedDocumentId && (
              <div className="bg-white dark:bg-brand-800 rounded-xl shadow-sm border border-gray-200 dark:border-brand-700 p-6 mt-6">
                <h2 className="text-lg font-semibold mb-4 text-gray-900 dark:text-white">Movimenti collegati al documento</h2>
                {linkedMovements.length === 0 ? (
                  <p className="text-gray-600 dark:text-gray-400">Nessun movimento ancora collegato a questo documento.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full table-auto border-collapse">
                      <thead>
                        <tr className="bg-gray-50 dark:bg-brand-700">
                          <th className="p-2 text-left text-gray-900 dark:text-white">Tipo</th>
                          <th className="p-2 text-right text-gray-900 dark:text-white">Quantità</th>
                          <th className="p-2 text-left text-gray-900 dark:text-white">Unità</th>
                          <th className="p-2 text-left text-gray-900 dark:text-white">Motivo</th>
                          <th className="p-2 text-left text-gray-900 dark:text-white">Data</th>
                        </tr>
                      </thead>
                      <tbody className="bg-white dark:bg-brand-800 divide-y divide-gray-200 dark:divide-brand-700">
                        {linkedMovements.map((m) => (
                          <tr key={m.id} className="border-t border-gray-200 dark:border-brand-700">
                            <td className="p-2 text-gray-900 dark:text-white">{m.type}</td>
                            <td className="p-2 text-right text-gray-600 dark:text-gray-300">{m.quantityDelta}</td>
                            <td className="p-2 text-gray-600 dark:text-gray-300">{m.unit}</td>
                            <td className="p-2 text-gray-600 dark:text-gray-300">{m.reason ?? '-'}</td>
                            <td className="p-2 text-gray-600 dark:text-gray-300">{new Date(m.createdAt).toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Stock summary section */}
            {savedDocumentId && stockSummary && (
              <div className="bg-white dark:bg-brand-800 rounded-xl shadow-sm border border-gray-200 dark:border-brand-700 p-6 mt-6">
                <h2 className="text-lg font-semibold mb-4 text-gray-900 dark:text-white">Giacenza per documento</h2>
                <div className="flex flex-wrap gap-6">
                  <div className="flex-1 bg-gray-50 dark:bg-brand-900/30 rounded-lg p-4">
                    <div className="text-xs font-medium text-gray-600 dark:text-gray-400">Totale IN</div>
                    <div className="text-lg font-bold text-green-600 dark:text-green-400">{stockSummary.total_in}</div>
                  </div>
                  <div className="flex-1 bg-gray-50 dark:bg-brand-900/30 rounded-lg p-4">
                    <div className="text-xs font-medium text-gray-600 dark:text-gray-400">Totale OUT</div>
                    <div className="text-lg font-bold text-red-600 dark:text-red-400">{stockSummary.total_out}</div>
                  </div>
                  <div className="flex-1 bg-gray-50 dark:bg-brand-900/30 rounded-lg p-4">
                    <div className="text-xs font-medium text-gray-600 dark:text-gray-400">Giacenza netta</div>
                    <div className={`text-lg font-bold ${stockSummary.net_quantity >= 0 ? 'text-blue-600 dark:text-blue-400' : 'text-orange-600 dark:text-orange-400'}`}>
                      {stockSummary.net_quantity}
                    </div>
                  </div>
                  <div className="flex-1 bg-gray-50 dark:bg-brand-900/30 rounded-lg p-4">
                    <div className="text-xs font-medium text-gray-600 dark:text-gray-400">Movimenti</div>
                    <div className="text-lg font-bold text-gray-900 dark:text-white">{stockSummary.movements_count}</div>
                  </div>
                </div>
                <div className="mt-4 text-xs text-gray-600 dark:text-gray-400">
                  Ultimo movimento: {stockSummary.last_movement_at ? new Date(stockSummary.last_movement_at).toLocaleString() : '-'}
                </div>
              </div>
            )}

            {/* Create OUT movement section */}

            {/* Create OUT movement section */}
            {savedDocumentId && canCreate && (
              <div className="bg-white dark:bg-brand-800 rounded-xl shadow-sm border border-gray-200 dark:border-brand-700 p-6 mt-6">
                <h2 className="text-lg font-semibold mb-4 text-gray-900 dark:text-white">Crea movimento di uscita</h2>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                  Crea un movimento di uscita collegato a questo documento. Seleziona prodotto e quantità.
                </p>
                <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                  <div className="flex-1">
                    <label className="block text-sm font-medium mb-2 text-gray-900 dark:text-white">Prodotto</label>
                    <select
                      value={outProductId ?? ''}
                      onChange={(e) => setOutProductId(e.target.value ? Number(e.target.value) : null)}
                      className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
                    >
                      <option value="">Seleziona prodotto</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex-1">
                    <label className="block text-sm font-medium mb-2 text-gray-900 dark:text-white">Quantità</label>
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={outQuantity ?? ''}
                      onChange={(e) => setOutQuantity(e.target.value ? Number(e.target.value) : null)}
                      className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
                      placeholder="0"
                    />
                  </div>
                  <Button
                    onClick={createOutMovement}
                    variant="primary"
                    disabled={!outProductId || !outQuantity || outQuantity <= 0 || outLoading}
                    className="mt-4 sm:mt-0"
                  >
                    {outLoading ? 'Creazione…' : 'Crea movimento OUT'}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}

        {/* History table - all users can view */}
        <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
          <h2 className="text-lg font-semibold mb-4 text-gray-900 dark:text-white">Cronologia Documenti</h2>
          {history.length === 0 ? (
            <p className="text-gray-600 dark:text-gray-400">Nessun documento ancora.</p>
          ) : (
            <>
              {/* Mobile card view - clickable */}
              <div className="md:hidden space-y-3">
                {history.map((doc) => (
                  <div
                    key={doc.id}
                    onClick={() => handleViewDocument(doc.id.toString())}
                    className="bg-gray-50 dark:bg-brand-900/30 rounded-lg p-3 border border-gray-200 dark:border-brand-700 cursor-pointer hover:shadow-md transition-shadow"
                  >
                    <div className="font-medium text-gray-900 dark:text-white break-all">{doc.file_name}</div>
                    <div className="text-sm text-gray-600 dark:text-gray-300 mt-1">{new Date(doc.created_at || '' || '').toLocaleString()}</div>
                    <div className="mt-2"><StatusBadge status={doc.status} /></div>
                  </div>
                ))}
              </div>
              {/* Desktop table view - clickable rows */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full table-auto border-collapse">
                  <thead>
                    <tr className="bg-gray-50 dark:bg-brand-700">
                      <th className="p-2 text-left text-gray-900 dark:text-white">Nome file</th>
                      <th className="p-2 text-left text-gray-900 dark:text-white">Data</th>
                      <th className="p-2 text-left text-gray-900 dark:text-white">Stato</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((doc) => (
                      <tr
                        key={doc.id}
                        onClick={() => handleViewDocument(doc.id.toString())}
                        className="border-t border-gray-200 dark:border-brand-700 cursor-pointer hover:bg-gray-50/50 dark:hover:bg-brand-700/50"
                      >
                        <td className="p-2 text-gray-900 dark:text-white">{doc.file_name}</td>
                        <td className="p-2 text-gray-600 dark:text-gray-300">{new Date(doc.created_at || '' || '').toLocaleString()}</td>
                        <td className="p-2"><StatusBadge status={doc.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </AnimatedPage>
  );
};

export default Documents;