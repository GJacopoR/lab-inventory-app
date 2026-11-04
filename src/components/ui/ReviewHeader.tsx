import React from 'react';
import { Button } from './Button';
import { ConfidenceBadge, NeedsReviewBadge } from './ConfidenceBadge';
import type { ReviewHeader as ReviewHeaderType } from '../../../docs/ocr-api-types';

interface ReviewHeaderProps {
  header: ReviewHeaderType;
  onChange: <K extends keyof ReviewHeaderType>(field: K, value: ReviewHeaderType[K]) => void;
  disabled?: boolean;
  /** Anomaly breakdown from hook for consistent counting */
  anomalyBreakdown?: Array<{ field: string; label: string }>;
}

const getSourceLabel = (source: string | null) => {
  switch (source) {
    case 'explicit':
      return 'letto esplicitamente';
    case 'role_inferred':
      return 'dedotto dal ruolo';
    case 'entity_detected':
      return 'entità rilevata';
    case 'inferred':
      return 'dedotto';
    default:
      return null;
  }
};

const renderSourceInfo = (source: string | null, label: string) => {
  const sourceLabel = getSourceLabel(source);
  if (!sourceLabel) return null;
  return (
    <span className="ml-2 text-xs text-gray-500 dark:text-gray-400 italic" aria-label={label}>
      ({sourceLabel})
    </span>
  );
};

/** Render confidence as secondary info with explicit label */
const renderConfidenceInfo = (confidence: string | null) => {
  if (!confidence) return null;
  const labels: Record<string, string> = {
    high: 'Riconoscimento alto',
    medium: 'Riconoscimento medio',
    low: 'Riconoscimento basso',
  };
  return (
    <span className="ml-2 text-xs text-gray-500 dark:text-gray-400 italic" aria-label={labels[confidence] || confidence}>
      ({labels[confidence] || confidence})
    </span>
  );
};

/** Render field status: primary "Da controllare" or "Nessuna verifica richiesta" */
const renderFieldStatus = (needsReview: boolean, fieldLabel: string) => {
  if (needsReview) {
    return (
      <span className="text-sm text-amber-700 dark:text-amber-300 font-medium" role="status">
        Da controllare
      </span>
    );
  }
  return (
    <span className="text-sm text-emerald-700 dark:text-emerald-300 font-medium" role="status">
      Nessuna verifica richiesta
    </span>
  );
};

const renderReviewMessage = (needsReview: boolean, fieldLabel: string) => {
  if (!needsReview) return null;
  return (
    <p className="mt-1 text-sm text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-xl p-2" role="alert">
      ⚠ Controlla {fieldLabel.toLowerCase()}: non è stato identificato con certezza.
    </p>
  );
};

export const ReviewHeader: React.FC<ReviewHeaderProps> = ({ header, onChange, disabled = false, anomalyBreakdown = [] }) => {
  const totalHeaderAnomalies = anomalyBreakdown.length;

  return (
    <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Intestazione documento</h2>
        <div className="flex items-center gap-2">
          {totalHeaderAnomalies > 0 && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-xl">
              <span aria-hidden="true" className="text-amber-600 dark:text-amber-400">⚠</span>
              <span className="text-sm font-medium text-amber-700 dark:text-amber-300">
                {totalHeaderAnomalies} anomal{'ià' + (totalHeaderAnomalies > 1 ? 'e' : '')} da verificare
              </span>
            </div>
          )}
          {header.isModified && (
            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
              Modificato
            </span>
          )}
        </div>
      </div>

      {totalHeaderAnomalies > 0 && (
        <div className="mb-4 p-3 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-xl">
          <p className="text-xs font-medium text-amber-700 dark:text-amber-300 mb-1.5">Dettaglio anomalie intestazione:</p>
          <div className="flex flex-wrap gap-1.5">
            {anomalyBreakdown.map((anomaly, idx) => (
              <span key={idx} className="text-xs text-amber-700 dark:text-amber-400 bg-white dark:bg-brand-800 px-2 py-1 rounded border border-amber-200 dark:border-amber-800">
                {anomaly.label}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-6">
        {/* Document Number & Date */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block font-medium text-gray-700 dark:text-gray-300 flex items-center gap-1">
                Numero documento
                {header.needsReview && <span className="text-red-500" aria-hidden="true">*</span>}
                {renderFieldStatus(header.needsReview, 'Numero documento')}
              </label>
              <div className="flex items-center gap-2">
                {header.isModified && header.originalValues.documentNumber !== undefined && (
                  <span className="text-xs text-blue-600 dark:text-blue-400">(modificato)</span>
                )}
              </div>
            </div>
            <input
              name="documentNumber"
              type="text"
              value={header.documentNumber ?? ''}
              onChange={(e) => onChange('documentNumber', e.target.value)}
              disabled={disabled}
              placeholder="Es. DDT-2024-001"
              className={`w-full border rounded-xl p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
                header.needsReview ? 'border-amber-400' : 'border-gray-300 dark:border-brand-600'
              }`}
            />
            {header.isModified && header.originalValues.documentNumber !== undefined && (
              <p className="mt-1 text-xs text-blue-600 dark:text-blue-400" aria-live="polite">
                Valore originale: {header.originalValues.documentNumber ?? '(vuoto)'}
              </p>
            )}
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block font-medium text-gray-700 dark:text-gray-300 flex items-center gap-1">
                Data documento
                {header.needsReview && <span className="text-red-500" aria-hidden="true">*</span>}
                {renderFieldStatus(header.needsReview, 'Data documento')}
              </label>
              <div className="flex items-center gap-2">
                {header.isModified && header.originalValues.documentDate !== undefined && (
                  <span className="text-xs text-blue-600 dark:text-blue-400">(modificato)</span>
                )}
              </div>
            </div>
            <input
              name="documentDate"
              type="date"
              value={header.documentDate ?? ''}
              onChange={(e) => onChange('documentDate', e.target.value)}
              disabled={disabled}
              className={`w-full border rounded-xl p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
                header.needsReview ? 'border-amber-400' : 'border-gray-300 dark:border-brand-600'
              }`}
            />
            {header.isModified && header.originalValues.documentDate !== undefined && (
              <p className="mt-1 text-xs text-blue-600 dark:text-blue-400" aria-live="polite">
                Valore originale: {header.originalValues.documentDate ?? '(vuoto)'}
              </p>
            )}
          </div>
        </div>

        {/* Supplier / Fornitore */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="block font-medium text-gray-700 dark:text-gray-300 flex items-center gap-1">
              Fornitore
              {header.supplierNeedsReview && <span className="text-red-500" aria-hidden="true">*</span>}
              {renderFieldStatus(header.supplierNeedsReview, 'Fornitore')}
            </label>
            <div className="flex items-center gap-2">
              {renderConfidenceInfo(header.supplierConfidence)}
              {renderSourceInfo(header.supplierSource, 'Origine fornitore')}
              {header.isModified && header.originalValues.supplierName !== undefined && (
                <span className="text-xs text-blue-600 dark:text-blue-400">(modificato)</span>
              )}
            </div>
          </div>
          <input
            name="supplierName"
            type="text"
            value={header.supplierName ?? ''}
            onChange={(e) => onChange('supplierName', e.target.value)}
            disabled={disabled}
            placeholder="Nome fornitore"
            className={`w-full border rounded-xl p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
              header.supplierNeedsReview ? 'border-amber-400' : 'border-gray-300 dark:border-brand-600'
            }`}
          />
          {renderReviewMessage(header.supplierNeedsReview, 'il fornitore')}
          {header.isModified && header.originalValues.supplierName !== undefined && (
            <p className="mt-1 text-xs text-blue-600 dark:text-blue-400" aria-live="polite">
              Valore originale: {header.originalValues.supplierName ?? '(vuoto)'}
            </p>
          )}
        </div>

        {/* Recipient / Destinatario */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="block font-medium text-gray-700 dark:text-gray-300 flex items-center gap-1">
              Destinatario
              {renderFieldStatus(false, 'Destinatario')}
            </label>
            <div className="flex items-center gap-2">
              {renderConfidenceInfo(header.recipientConfidence)}
              {renderSourceInfo(header.supplierSource, 'Origine destinatario')}
              {header.isModified && header.originalValues.recipientName !== undefined && (
                <span className="text-xs text-blue-600 dark:text-blue-400">(modificato)</span>
              )}
            </div>
          </div>
          <input
            name="recipientName"
            type="text"
            value={header.recipientName ?? ''}
            onChange={(e) => onChange('recipientName', e.target.value)}
            disabled={disabled}
            placeholder="Nome destinatario"
            className="w-full border border-gray-300 dark:border-brand-600 rounded-xl p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 disabled:cursor-not-allowed focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
          />
          {header.isModified && header.originalValues.recipientName !== undefined && (
            <p className="mt-1 text-xs text-blue-600 dark:text-blue-400" aria-live="polite">
              Valore originale: {header.originalValues.recipientName ?? '(vuoto)'}
            </p>
          )}
        </div>

        {/* Document Lot Code / Lotto documento */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="block font-medium text-gray-700 dark:text-gray-300 flex items-center gap-1">
              Lotto documento
              {header.documentLotCodeNeedsReview && <span className="text-red-500" aria-hidden="true">*</span>}
              {renderFieldStatus(header.documentLotCodeNeedsReview, 'Lotto documento')}
            </label>
            <div className="flex items-center gap-2">
              {renderSourceInfo(header.documentLotCodeSource, 'Origine lotto documento')}
              {header.isModified && header.originalValues.documentLotCode !== undefined && (
                <span className="text-xs text-blue-600 dark:text-blue-400">(modificato)</span>
              )}
            </div>
          </div>
          <input
            name="documentLotCode"
            type="text"
            value={header.documentLotCode ?? ''}
            onChange={(e) => onChange('documentLotCode', e.target.value)}
            disabled={disabled}
            placeholder="Lotto generale del documento"
            className={`w-full border rounded-xl p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
              header.documentLotCodeNeedsReview ? 'border-amber-400' : 'border-gray-300 dark:border-brand-600'
            }`}
          />
          {renderReviewMessage(header.documentLotCodeNeedsReview, 'il lotto del documento')}
          {header.isModified && header.originalValues.documentLotCode !== undefined && (
            <p className="mt-1 text-xs text-blue-600 dark:text-blue-400" aria-live="polite">
              Valore originale: {header.originalValues.documentLotCode ?? '(vuoto)'}
            </p>
          )}
        </div>

        {/* Notes */}
        <div>
          <label className="block font-medium mb-1 text-gray-700 dark:text-gray-300 flex items-center gap-1">
            Note documento
            {header.isModified && header.originalValues.notes !== undefined && (
              <span className="text-xs text-blue-600 dark:text-blue-400">(modificato)</span>
            )}
          </label>
          <textarea
            name="notes"
            value={header.notes ?? ''}
            onChange={(e) => onChange('notes', e.target.value)}
            rows={3}
            disabled={disabled}
            placeholder="Note aggiuntive"
            className="w-full border border-gray-300 dark:border-brand-600 rounded-xl p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 disabled:cursor-not-allowed focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
          />
          {header.isModified && header.originalValues.notes !== undefined && (
            <p className="mt-1 text-xs text-blue-600 dark:text-blue-400" aria-live="polite">
              Valore originale: {header.originalValues.notes ?? '(vuoto)'}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};