import React, { useEffect, useState } from 'react';
import {
  deleteDocumentBackend,
  fetchDocumentFileBackend,
  listDocumentsFromBackend,
  uploadDocumentBackend,
} from '../repositories/documentRepository';
import { openBlobInNewTab } from '../util/openBlob';
import { prepareImageForUpload } from '../util/imageResize';
import { apiErrorMessage } from '../util/online';
import type { DocumentListItem } from '../models';
import { Button } from '../components/ui/Button';
import { StatusBadge } from '../components/ui/StatusBadge';
import { DocumentReviewPanel } from '../components/ui/DocumentReviewPanel';
import { AnimatedPage } from '../components/ui/PageHeader';
import { useCapabilities } from '../auth/AuthContext';

/**
 * Pagina Documenti: flusso unico backend-first (decisione Q2, PostgreSQL fonte di verità).
 *
 *   Carica documento (POST /documents/upload) → DocumentReviewPanel
 *   (OCR via backend → review → crea lotti).
 *
 * Il flusso legacy "Esegui OCR" (OCR diretto, salvataggio in IndexedDB, lotti e movimenti
 * Dexie) è stato rimosso (audit D07). Le operazioni di creazione richiedono canCreate;
 * il ruolo lettura vede solo la cronologia.
 */
// Messaggio per un file che non si apre. Con responseType 'blob' il dettaglio JSON dell'errore
// non è leggibile: si usa solo lo stato HTTP.
export function documentFileErrorMessage(err: any): string {
  const status: number | undefined = err?.response?.status;
  if (status === 401) return 'Sessione scaduta: accedi di nuovo per aprire il documento.';
  if (status === 403) return 'Non hai i permessi per aprire questo documento.';
  if (status === 404) return 'File del documento non trovato sul server.';
  if (status !== undefined) return `Impossibile aprire il documento (errore ${status}).`;
  return 'Impossibile aprire il documento: server non raggiungibile.';
}

const Documents: React.FC = () => {
  const { canCreate } = useCapabilities();

  const [history, setHistory] = useState<DocumentListItem[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [uploadLoading, setUploadLoading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadedDocument, setUploadedDocument] = useState<DocumentListItem | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [uploadNote, setUploadNote] = useState<string | null>(null);

  const loadHistory = async (fetchAll = false) => {
    try {
      const docs: DocumentListItem[] = await listDocumentsFromBackend(fetchAll ? { fetchAll: true } : undefined);
      setHistory(docs);
      setHistoryError(null);
    } catch (err: any) {
      setHistoryError(err?.response?.data?.detail || err?.message || 'Impossibile caricare la cronologia documenti.');
    }
  };

  useEffect(() => {
    loadHistory(true);
  }, []);

  /** Upload backend-first: il file è salvato solo sul backend, non in IndexedDB. */
  const handleUploadDocument = async (file: File) => {
    if (!canCreate) return;
    setUploadLoading(true);
    setUploadError(null);
    setUploadNote(null);
    try {
      // D42: foto dei telefoni ridotte (lato massimo 4000 px) e raddrizzate (EXIF) nel browser:
      // l'OCR rifiuta oltre ~179 megapixel e non applica l'orientamento.
      const prepared = await prepareImageForUpload(file);
      if (prepared.changed) {
        const [fw, fh] = prepared.changed.from;
        const [tw, th] = prepared.changed.to;
        setUploadNote(
          `Foto ${prepared.changed.rotated ? 'raddrizzata e ' : ''}ridotta da ${fw}×${fh} a ${tw}×${th} pixel prima del caricamento.`,
        );
      }
      const doc = await uploadDocumentBackend(prepared.file);
      setUploadedDocument(doc);
      setUploadError(null);
      // Aggiorna la cronologia così il documento appena caricato è visibile.
      await loadHistory();
    } catch (err: any) {
      const message = err?.response?.data?.detail || err?.message || 'Errore durante il caricamento del documento.';
      setUploadError(message);
      // Solo il codice HTTP: l'errore axios completo contiene gli header (token) e i dati inviati.
      console.error('Upload documento fallito', err?.response?.status ?? 'senza risposta');
    } finally {
      setUploadLoading(false);
    }
  };

  /** Apre il file di un documento dal backend (stesso endpoint di "Apri file"). */
  // Con fetch + Bearer + blob (D41): una navigazione a /api/... non porta l'Authorization e,
  // con il service worker attivo, riceveva index.html invece del file.
  const openDocumentFile = async (id: number, fileName?: string) => {
    setFileError(null);
    try {
      await openBlobInNewTab(() => fetchDocumentFileBackend(id), fileName);
    } catch (err: any) {
      setFileError(documentFileErrorMessage(err));
    }
  };

  // D42: un documento con OCR non riuscito non ha lotti; chi carica documenti può eliminarlo.
  const deleteFailedDocument = async (doc: DocumentListItem) => {
    if (!window.confirm(`Eliminare «${doc.file_name}»? Il file viene cancellato dal server.`)) return;
    setHistoryError(null);
    try {
      await deleteDocumentBackend(doc.id);
      if (uploadedDocument?.id === doc.id) setUploadedDocument(null);
      await loadHistory();
    } catch (err: any) {
      setHistoryError(apiErrorMessage(err, 'Impossibile eliminare il documento.'));
    }
  };

  const deleteButton = (doc: DocumentListItem) =>
    canCreate && doc.status === 'ocr_error' ? (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          deleteFailedDocument(doc);
        }}
        className="text-xs text-red-700 dark:text-red-300 hover:underline"
        aria-label={`Elimina ${doc.file_name}`}
      >
        Elimina
      </button>
    ) : null;

  return (
    <AnimatedPage>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Documenti</h1>
        </div>

        {/* Upload documento (backend-first) */}
        {canCreate && (
          <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
            <h2 className="text-lg font-semibold mb-3 text-gray-900 dark:text-white">Carica documento</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
              Carica un file PDF, PNG o JPEG. Il file viene salvato sul backend; non viene memorizzato in locale.
              Dopo il caricamento puoi eseguire l'OCR, rivedere i dati e creare i lotti.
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
                    onClick={() => openDocumentFile(uploadedDocument.id, uploadedDocument.file_name)}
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
            {uploadNote && (
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-2" data-testid="document-upload-note">{uploadNote}</p>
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

        {/* Flusso OCR → Review → Crea lotti per il documento caricato */}
        {uploadedDocument && (
          <DocumentReviewPanel
            key={uploadedDocument.id}
            documentId={uploadedDocument.id}
            fileName={uploadedDocument.file_name}
            onDeleted={() => {
              setUploadedDocument(null);
              setUploadNote(null);
              loadHistory();
            }}
          />
        )}

        {/* Avviso ruolo lettura */}
        {!canCreate && (
          <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-700 rounded-xl p-4">
            <p className="text-blue-700 dark:text-blue-300 text-sm">
              Modalità di sola lettura. Contatta l'amministratore per caricare documenti o aggiornare l'inventario.
            </p>
          </div>
        )}

        {/* Cronologia: visibile a tutti; click apre il file dal backend */}
        <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
          <h2 className="text-lg font-semibold mb-4 text-gray-900 dark:text-white">Cronologia Documenti</h2>
          {historyError && (
            <p role="alert" className="mb-3 text-sm text-red-600 dark:text-red-400">
              {historyError}
            </p>
          )}
          {fileError && (
            <p role="alert" data-testid="document-file-error" className="mb-3 text-sm text-red-600 dark:text-red-400">
              {fileError}
            </p>
          )}
          {history.length === 0 ? (
            <p className="text-gray-600 dark:text-gray-400">Nessun documento ancora.</p>
          ) : (
            <>
              {/* Vista mobile a schede */}
              <div className="md:hidden space-y-3">
                {history.map((doc) => (
                  <div
                    key={doc.id}
                    onClick={() => openDocumentFile(doc.id, doc.file_name)}
                    className="bg-gray-50 dark:bg-brand-900/30 rounded-lg p-3 border border-gray-200 dark:border-brand-700 cursor-pointer hover:shadow-md transition-shadow"
                  >
                    <div className="font-medium text-gray-900 dark:text-white break-all">{doc.file_name}</div>
                    <div className="text-sm text-gray-600 dark:text-gray-300 mt-1">
                      {doc.created_at ? new Date(doc.created_at).toLocaleString() : '-'}
                    </div>
                    <div className="mt-2 flex items-center gap-3"><StatusBadge status={doc.status} />{deleteButton(doc)}</div>
                  </div>
                ))}
              </div>
              {/* Vista desktop a tabella */}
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
                        onClick={() => openDocumentFile(doc.id, doc.file_name)}
                        className="border-t border-gray-200 dark:border-brand-700 cursor-pointer hover:bg-gray-50/50 dark:hover:bg-brand-700/50"
                      >
                        <td className="p-2 text-gray-900 dark:text-white">{doc.file_name}</td>
                        <td className="p-2 text-gray-600 dark:text-gray-300">
                          {doc.created_at ? new Date(doc.created_at).toLocaleString() : '-'}
                        </td>
                        <td className="p-2"><div className="flex items-center gap-3"><StatusBadge status={doc.status} />{deleteButton(doc)}</div></td>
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
