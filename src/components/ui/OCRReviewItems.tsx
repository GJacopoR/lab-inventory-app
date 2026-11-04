import React, { useMemo } from 'react';
import { Button } from './Button';
import { ConfidenceBadge, NeedsReviewBadge, ModifiedBadge } from './ConfidenceBadge';
import type { ReviewLineItem, DocumentLineItem } from '../../../docs/ocr-api-types';

interface OCRReviewItemsProps {
  items: ReviewLineItem[];
  onUpdateItem: (itemId: string, field: keyof ReviewLineItem, value: ReviewLineItem[keyof ReviewLineItem]) => void;
  onRemoveItem: (itemId: string) => void;
  onApplySuggestedLotCode: (itemId: string) => void;
  onApplyGlobalLotCode?: (lotCode: string, eligibleItemIds: string[]) => void;
  disabled?: boolean;
}

const UNIT_OPTIONS = [
  { value: '', label: 'Unità' },
  { value: 'kg', label: 'kg' },
  { value: 'g', label: 'g' },
  { value: 'l', label: 'l' },
  { value: 'ml', label: 'ml' },
  { value: 'pz', label: 'pz' },
] as const;

const getLotCodeSourceLabel = (source: string | null) => {
  switch (source) {
    case 'item':
      return 'Lotto letto nel documento';
    case 'document':
      return 'Lotto generale del documento — da verificare';
    case 'missing':
      return 'Lotto non rilevato';
    default:
      return null;
  }
};

/** Check if item has unit_inferred_or_uncertain review code */
const hasUnitUncertainty = (item: ReviewLineItem): boolean => {
  return item.reviewCodes?.includes('unit_inferred_or_uncertain') ?? false;
};

/** Compute global lot proposal: items with same suggestedLotCode, no lotCode, lotCodeSource !== 'item' */
const getGlobalLotProposal = (items: ReviewLineItem[]): { lotCode: string; eligibleItems: ReviewLineItem[]; count: number } | null => {
  // Group items by suggestedLotCode
  const groups = new Map<string, ReviewLineItem[]>();

  for (const item of items) {
    if (
      item.suggestedLotCode &&
      item.lotCode === null &&
      item.lotCodeSource !== 'item'
    ) {
      const existing = groups.get(item.suggestedLotCode) || [];
      existing.push(item);
      groups.set(item.suggestedLotCode, existing);
    }
  }

  // Find group with most items (at least 2 for global proposal)
  let bestGroup: { lotCode: string; items: ReviewLineItem[] } | null = null;
  for (const [lotCode, groupItems] of groups.entries()) {
    if (groupItems.length >= 2 && (!bestGroup || groupItems.length > bestGroup.items.length)) {
      bestGroup = { lotCode, items: groupItems };
    }
  }

  if (!bestGroup) return null;

  return {
    lotCode: bestGroup.lotCode,
    eligibleItems: bestGroup.items,
    count: bestGroup.items.length,
  };
};

/** Filter review messages to show only active (unresolved) issues */
const getActiveReviewMessages = (item: ReviewLineItem): string[] => {
  if (!item.reviewMessages || item.reviewMessages.length === 0) return [];

  const activeMessages: string[] = [];

  for (const message of item.reviewMessages) {
    // Skip lot-related messages if lotCode has been applied from suggestion
    const isLotMessage = message.toLowerCase().includes('lotto');
    const lotCodeAppliedFromSuggestion = item.lotCode !== null &&
      item.lotCode !== '' &&
      item.suggestedLotCode !== null &&
      item.lotCode === item.suggestedLotCode &&
      item.isModified;

    if (isLotMessage && lotCodeAppliedFromSuggestion) {
      continue; // Skip resolved lot messages
    }

    // Skip unit messages if unit has been modified from original
    const isUnitMessage = message.toLowerCase().includes('unità') || message.toLowerCase().includes('unità');
    const unitModified = item.isModified && item.originalValues?.unit !== undefined && item.unit !== item.originalValues.unit;

    if (isUnitMessage && unitModified) {
      continue; // Skip resolved unit messages
    }

    // Skip quantity messages if quantity has been modified from original
    const isQuantityMessage = message.toLowerCase().includes('quantità');
    const quantityModified = item.isModified && item.originalValues?.quantity !== undefined && item.quantity !== item.originalValues.quantity;

    if (isQuantityMessage && quantityModified) {
      continue; // Skip resolved quantity messages
    }

    activeMessages.push(message);
  }

  return activeMessages;
};

const renderReviewMessages = (item: ReviewLineItem) => {
  const activeMessages = getActiveReviewMessages(item);
  if (activeMessages.length === 0) return null;

  return (
    <div className="mt-2">
      <p className="text-xs font-medium text-amber-700 dark:text-amber-300 mb-1.5">Da verificare:</p>
      <div className="space-y-1">
        {activeMessages.map((message, idx) => (
          <p key={idx} className="text-sm text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-xl p-2" role="alert">
            {message}
          </p>
        ))}
      </div>
    </div>
  );
};

const renderReviewReasons = (item: ReviewLineItem) => {
  if (!item.reviewReasons || item.reviewReasons.length === 0) return null;
  return (
    <details className="mt-1">
      <summary className="text-xs text-gray-500 dark:text-gray-400 cursor-pointer hover:underline">
        Dettagli tecnici ({item.reviewReasons.length})
      </summary>
      <div className="mt-1 text-xs text-gray-600 dark:text-gray-400 flex flex-wrap gap-1">
        {item.reviewReasons.map((reason: string, idx: number) => (
          <span key={idx} className="bg-gray-100 dark:bg-gray-800 px-1.5 py-0.5 rounded border border-gray-200 dark:border-gray-700">
            {reason}
          </span>
        ))}
      </div>
    </details>
  );
};

const renderModifiedIndicator = (item: ReviewLineItem, field: keyof DocumentLineItem) => {
  const originalValue = item.originalValues?.[field];
  if (originalValue === undefined) return null;
  const currentValue = item[field] as DocumentLineItem[keyof DocumentLineItem];
  if (originalValue === currentValue) return null;
  return (
    <p className="mt-1 text-xs text-blue-600 dark:text-blue-400" aria-live="polite">
      Originale: {originalValue ?? '(vuoto)'}
    </p>
  );
};

/** Global lot proposal banner */
const GlobalLotProposalBanner: React.FC<{
  proposal: { lotCode: string; eligibleItems: ReviewLineItem[]; count: number };
  onApplyAll: () => void;
  onDismiss: () => void;
}> = ({ proposal, onApplyAll, onDismiss }) => {
  return (
    <div className="mb-4 p-4 bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-800 rounded-xl" role="region" aria-label="Proposta lotto globale">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-blue-700 dark:text-blue-300">
            Nessun lotto specifico rilevato in {proposal.count} righe.
          </p>
          <p className="text-sm text-blue-700 dark:text-blue-300 mt-0.5">
            Il numero documento <strong>{proposal.lotCode}</strong> può essere usato come lotto provvisorio.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={onApplyAll}
            variant="primary"
            className="text-sm"
          >
            Applica a tutte le {proposal.count} righe
          </Button>
          <Button
            onClick={onDismiss}
            variant="ghost"
            className="text-sm"
          >
            Rivedi singolarmente
          </Button>
        </div>
      </div>
    </div>
  );
};

const renderLotCodeSection = (
  item: ReviewLineItem,
  disabled: boolean,
  onUpdateItem: (itemId: string, field: keyof ReviewLineItem, value: ReviewLineItem[keyof ReviewLineItem]) => void,
  onApplySuggestedLotCode: (itemId: string) => void
) => {
  const hasLotCode = item.lotCode !== null && item.lotCode !== '';
  const hasSuggestedLotCode = item.suggestedLotCode !== null && item.suggestedLotCode !== '';
  const lotCodeSourceLabel = getLotCodeSourceLabel(item.lotCodeSource);
  // Check if lotCode was applied from suggestedLotCode (local modification)
  const lotCodeAppliedFromSuggestion = hasLotCode && hasSuggestedLotCode && item.lotCode === item.suggestedLotCode && item.isModified;

  return (
    <div>
      <label className="block font-medium mb-1 text-xs text-gray-700 dark:text-gray-300 flex items-center gap-1">
        Lotto
        {item.isModified && item.originalValues?.lotCode !== undefined && (
          <span className="text-xs text-blue-600 dark:text-blue-400">(modificato)</span>
        )}
      </label>

      {/* Show applied lot code with "da confermare" status */}
      {lotCodeAppliedFromSuggestion && (
        <div className="mb-2">
          <span className="inline-flex items-center gap-1 px-2 py-1 bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-800 rounded-xl text-sm text-blue-700 dark:text-blue-300">
            <span aria-hidden="true">✓</span>
            <span>Lotto proposto dal numero documento — da confermare:</span>
            <strong> {item.lotCode}</strong>
          </span>
        </div>
      )}

      {/* Show originally detected lot code (not from suggestion) */}
      {hasLotCode && !lotCodeAppliedFromSuggestion && (
        <div className="mb-2">
          <span className="inline-flex items-center gap-1 px-2 py-1 bg-emerald-50 dark:bg-emerald-900/30 border border-emerald-200 dark:border-emerald-800 rounded-xl text-sm text-emerald-700 dark:text-emerald-300">
            <span aria-hidden="true">✓</span>
            <span>Lotto rilevato:</span>
            <strong>{item.lotCode}</strong>
          </span>
          {lotCodeSourceLabel && (
            <span className="ml-2 text-xs text-gray-500 dark:text-gray-400 italic">({lotCodeSourceLabel})</span>
          )}
        </div>
      )}

      <input
        value={item.lotCode ?? ''}
        onChange={(e) => onUpdateItem(item.id, 'lotCode', e.target.value || null)}
        disabled={disabled}
        className={`w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
          item.needsReview || item.lotCodeNeedsReview ? 'border-amber-400' : 'border-gray-300 dark:border-brand-600'
        }`}
        placeholder="Lotto"
      />

      {/* Show suggestion only if not already applied and different from current lotCode */}
      {hasSuggestedLotCode && item.lotCode !== item.suggestedLotCode && (
        <div className="mt-2 p-3 bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-800 rounded-xl">
          <p className="text-sm text-blue-700 dark:text-blue-300 flex items-center gap-1">
            <span aria-hidden="true">💡</span>
            Proposto dal numero documento: <strong>{item.suggestedLotCode}</strong>
          </p>
          <Button
            onClick={() => onApplySuggestedLotCode(item.id)}
            variant="secondary"
            disabled={disabled}
            className="mt-2 text-sm"
          >
            Usa come lotto
          </Button>
        </div>
      )}

      {/* Show "Lotto mancante" only when no lotCode AND no suggestedLotCode available */}
      {item.lotCodeNeedsReview && !hasLotCode && !hasSuggestedLotCode && (
        <p className="mt-1 text-sm text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-xl p-2" role="alert">
          ⚠ Lotto non rilevato. Inserisci manualmente.
        </p>
      )}

      {renderModifiedIndicator(item, 'lotCode')}
    </div>
  );
};

export const OCRReviewItems: React.FC<OCRReviewItemsProps> = ({
  items,
  onUpdateItem,
  onRemoveItem,
  onApplySuggestedLotCode,
  onApplyGlobalLotCode,
  disabled = false,
}) => {
  // Compute global lot proposal
  const globalProposal = useMemo(() => getGlobalLotProposal(items), [items]);

  const handleApplyGlobalLotCode = () => {
    if (!globalProposal || !onApplyGlobalLotCode) return;
    const eligibleItemIds = globalProposal.eligibleItems.map(item => item.id);
    onApplyGlobalLotCode(globalProposal.lotCode, eligibleItemIds);
  };

  const handleDismissGlobalLotProposal = () => {
    // No-op - just removes the banner by not rendering it
    // Parent would need to track dismissal state, for now we just don't call onApplyGlobalLotCode
  };
  // Mobile card view
  const mobileCards = (
    <div className="md:hidden space-y-4">
      {items.map((item) => (
        <div
          key={item.id}
          className={`bg-white dark:bg-brand-700 rounded-xl border border-gray-200 dark:border-brand-600 p-4 space-y-3 ${
            item.needsReview ? 'border-l-4 border-amber-400' : ''
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex-1 min-w-0">
              <label className="block font-medium mb-1 text-xs text-gray-700 dark:text-gray-300 flex items-center gap-1">
                Prodotto
                <ConfidenceBadge confidence={item.confidence} size="sm" />
                <NeedsReviewBadge needsReview={item.needsReview} size="sm" />
                {item.isModified && <ModifiedBadge isModified={true} size="sm" />}
              </label>
              <input
                value={item.productName}
                onChange={(e) => onUpdateItem(item.id, 'productName', e.target.value)}
                disabled={disabled}
                className={`w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
                  item.needsReview ? 'border-amber-400' : 'border-gray-300 dark:border-brand-600'
                }`}
                placeholder="Nome prodotto"
                aria-describedby={item.needsReview ? `${item.id}-reasons` : undefined}
              />
              {renderReviewMessages(item)}
              {renderReviewReasons(item)}
              {renderModifiedIndicator(item, 'productName')}
            </div>
            <Button
              onClick={() => onRemoveItem(item.id)}
              variant="ghost"
              disabled={disabled}
              className="px-2 py-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 shrink-0"
              aria-label={`Rimuovi ${item.productName}`}
            >
              Rimuovi
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-medium mb-1 text-xs text-gray-700 dark:text-gray-300 flex items-center gap-1">
                Quantità
                {item.isModified && item.originalValues?.quantity !== undefined && (
                  <span className="text-xs text-blue-600 dark:text-blue-400">(modificato)</span>
                )}
              </label>
              <input
                type="number"
                value={item.quantity ?? ''}
                onChange={(e) => onUpdateItem(item.id, 'quantity', e.target.value ? Number(e.target.value) : null)}
                disabled={disabled}
                min={0}
                step={0.01}
                className="w-full border border-gray-300 dark:border-brand-600 rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50"
                placeholder="Quantità"
              />
              {renderModifiedIndicator(item, 'quantity')}
            </div>
            <div>
              <label className="block font-medium mb-1 text-xs text-gray-700 dark:text-gray-300 flex items-center gap-1">
                Unità
                {item.isModified && item.originalValues?.unit !== undefined && (
                  <span className="text-xs text-blue-600 dark:text-blue-400">(modificato)</span>
                )}
                {hasUnitUncertainty(item) && (
                  <span className="text-xs text-amber-600 dark:text-amber-400" aria-label="Unità incerta">
                    (incerta)
                  </span>
                )}
              </label>
              <select
                value={item.unit ?? ''}
                onChange={(e) => onUpdateItem(item.id, 'unit', e.target.value || null)}
                disabled={disabled}
                className={`w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
                  hasUnitUncertainty(item)
                    ? 'border-amber-400 bg-amber-50 dark:bg-amber-900/20'
                    : item.needsReview
                    ? 'border-amber-400'
                    : 'border-gray-300 dark:border-brand-600'
                }`}
              >
                {UNIT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {renderModifiedIndicator(item, 'unit')}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              {renderLotCodeSection(item, disabled, onUpdateItem, onApplySuggestedLotCode)}
            </div>
            <div>
              <label className="block font-medium mb-1 text-xs text-gray-700 dark:text-gray-300 flex items-center gap-1">
                Scadenza
                {item.isModified && item.originalValues?.expiryDate !== undefined && (
                  <span className="text-xs text-blue-600 dark:text-blue-400">(modificato)</span>
                )}
              </label>
              <input
                type="date"
                value={item.expiryDate ?? ''}
                onChange={(e) => onUpdateItem(item.id, 'expiryDate', e.target.value || null)}
                disabled={disabled}
                className={`w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
                  item.needsReview ? 'border-amber-400' : 'border-gray-300 dark:border-brand-600'
                }`}
              />
              {renderModifiedIndicator(item, 'expiryDate')}
            </div>
          </div>

          <div>
            <label className="block font-medium mb-1 text-xs text-gray-700 dark:text-gray-300 flex items-center gap-1">
              Note
              {item.isModified && item.originalValues?.notes !== undefined && (
                <span className="text-xs text-blue-600 dark:text-blue-400">(modificato)</span>
              )}
            </label>
            <input
              value={item.notes ?? ''}
              onChange={(e) => onUpdateItem(item.id, 'notes', e.target.value || null)}
              disabled={disabled}
              className={`w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
                item.needsReview ? 'border-amber-400' : 'border-gray-300 dark:border-brand-600'
              }`}
              placeholder="Note"
            />
            {renderModifiedIndicator(item, 'notes')}
          </div>
        </div>
      ))}
    </div>
  );

  // Desktop table view
  const desktopTable = (
    <div className="hidden md:block overflow-x-auto">
      <table className="w-full table-auto border-collapse">
        <thead>
          <tr className="bg-gray-50 dark:bg-brand-700">
            <th className="p-2 text-left w-2/5 text-gray-900 dark:text-white">Prodotto</th>
            <th className="p-2 text-left w-1/6 text-gray-900 dark:text-white">Quantità</th>
            <th className="p-2 text-left w-1/6 text-gray-900 dark:text-white">Unità</th>
            <th className="p-2 text-left w-1/6 text-gray-900 dark:text-white">Lotto</th>
            <th className="p-2 text-left w-1/6 text-gray-900 dark:text-white">Scadenza</th>
            <th className="p-2 text-left w-1/6 text-gray-900 dark:text-white">Note</th>
            <th className="p-2 text-center w-16 text-gray-900 dark:text-white">Conf.</th>
            <th className="p-2 text-center w-20 text-gray-900 dark:text-white">Azioni</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr
              key={item.id}
              className={`${item.needsReview ? 'bg-amber-50/50 dark:bg-amber-900/20' : ''}`}
            >
              <td className="p-1">
                <input
                  value={item.productName}
                  onChange={(e) => onUpdateItem(item.id, 'productName', e.target.value)}
                  disabled={disabled}
                  className={`w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
                    item.needsReview ? 'border-amber-400' : 'border-gray-300 dark:border-brand-600'
                  }`}
                  placeholder="Nome prodotto"
                />
                {renderReviewMessages(item)}
                {renderReviewReasons(item)}
                {renderModifiedIndicator(item, 'productName')}
              </td>
              <td className="p-1">
                <input
                  type="number"
                  value={item.quantity ?? ''}
                  onChange={(e) => onUpdateItem(item.id, 'quantity', e.target.value ? Number(e.target.value) : null)}
                  disabled={disabled}
                  min={0}
                  step={0.01}
                  className="w-full border border-gray-300 dark:border-brand-600 rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50"
                  placeholder="Quantità"
                />
                {renderModifiedIndicator(item, 'quantity')}
              </td>
              <td className="p-1">
                <select
                  value={item.unit ?? ''}
                  onChange={(e) => onUpdateItem(item.id, 'unit', e.target.value || null)}
                  disabled={disabled}
                  className={`w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
                    hasUnitUncertainty(item)
                      ? 'border-amber-400 bg-amber-50 dark:bg-amber-900/20'
                      : item.needsReview
                      ? 'border-amber-400'
                      : 'border-gray-300 dark:border-brand-600'
                  }`}
                >
                  {UNIT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {hasUnitUncertainty(item) && (
                  <p className="mt-1 text-xs text-amber-600 dark:text-amber-400" aria-live="polite">
                    Unità incerta — seleziona l'unità corretta
                  </p>
                )}
                {renderModifiedIndicator(item, 'unit')}
              </td>
              <td className="p-1">
                {renderLotCodeSection(item, disabled, onUpdateItem, onApplySuggestedLotCode)}
              </td>
              <td className="p-1">
                <input
                  type="date"
                  value={item.expiryDate ?? ''}
                  onChange={(e) => onUpdateItem(item.id, 'expiryDate', e.target.value || null)}
                  disabled={disabled}
                  className={`w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
                    item.needsReview ? 'border-amber-400' : 'border-gray-300 dark:border-brand-600'
                  }`}
                />
                {renderModifiedIndicator(item, 'expiryDate')}
              </td>
              <td className="p-1">
                <input
                  value={item.notes ?? ''}
                  onChange={(e) => onUpdateItem(item.id, 'notes', e.target.value || null)}
                  disabled={disabled}
                  className={`w-full border rounded-xl p-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50 ${
                    item.needsReview ? 'border-amber-400' : 'border-gray-300 dark:border-brand-600'
                  }`}
                  placeholder="Note"
                />
                {renderModifiedIndicator(item, 'notes')}
              </td>
              <td className="p-1 text-center">
                <ConfidenceBadge confidence={item.confidence} size="sm" />
              </td>
              <td className="p-1 text-center">
                <Button
                  onClick={() => onRemoveItem(item.id)}
                  variant="ghost"
                  disabled={disabled}
                  className="px-2 py-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20"
                  aria-label={`Rimuovi ${item.productName}`}
                >
                  Rimuovi
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  if (items.length === 0) {
    return (
      <p className="text-gray-600 dark:text-gray-400 text-center py-8">
        Nessun prodotto estratto. Carica un documento per avviare l'OCR.
      </p>
    );
  }

  return (
    <>
      {globalProposal && onApplyGlobalLotCode && (
        <GlobalLotProposalBanner
          proposal={globalProposal}
          onApplyAll={handleApplyGlobalLotCode}
          onDismiss={handleDismissGlobalLotProposal}
        />
      )}
      {mobileCards}
      {desktopTable}
    </>
  );
};