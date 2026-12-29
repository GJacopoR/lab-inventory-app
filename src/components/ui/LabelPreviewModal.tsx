import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './Modal';
import { Button } from './Button';
import { formatDecimal } from '../../util/decimal';
import { RecipePreparation, StorageCondition } from '../../domain/recipeTypes';
import { allergenNames } from '../../domain/allergens';
import { applyAppUpdate, checkForAppUpdate, printIfCurrent, useAppUpdate } from '../../util/appUpdate';
import type { LabelCheck } from '../../hooks/useLabelPreview';

interface LabelPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  preparation: RecipePreparation | null;
  /** Preparazione annullata (D67): chi, quando e perché (`voidedText`). Avviso solo a schermo, niente stampa. */
  voided?: string | null;
  /** Rilettura dal server (D67, `useLabelPreview`): finché non riesce non si stampa. */
  check?: LabelCheck;
  /** Tocco di "Stampa etichetta": la pagina rinuncia alla stampa automatica che sta per partire (D39). */
  onPrint?: () => void;
}

// Stampa dell'etichetta (D40). A schermo il blocco .print-label è nascosto; in stampa ogni altro
// figlio di <body> (#root con pagina e modale, altri portal) è display:none, quindi non occupa
// pagine, e .print-label resta in flusso normale senza position: fixed.
export const PRINT_LABEL_CSS = `
  @media screen {
    .print-label { display: none !important; }
  }
  @media print {
    html, body { height: auto !important; overflow: visible !important; background: #fff !important; }
    body > *:not(.print-label) { display: none !important; }
    .print-none { display: none !important; }
    .print-label { display: block !important; position: static !important; break-inside: avoid; page-break-inside: avoid; }
  }
`;

// Stessi pesi con cui il server ordina gli ingredienti (LABEL_WEIGHT_G in recipes.py): qui servono
// solo per avvisare a schermo. Le unità assenti (pz) non hanno un peso noto.
const WEIGHT_G: Record<string, number> = { kg: 1000, g: 1, mg: 0.001, l: 1000, cl: 10, ml: 1 };
const weightOf = (i: { quantity: number; unit: string }): number | undefined => {
  const factor = WEIGHT_G[i.unit.trim().toLowerCase()];
  return factor === undefined ? undefined : i.quantity * factor;
};

// In cima all'anteprima: se compare dopo che si è scorsi fino al pulsante, ci si torna.
const showNotice = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' });

export const LabelPreviewModal: React.FC<LabelPreviewModalProps> = ({
  isOpen,
  onClose,
  preparation,
  voided,
  check,
  onPrint,
}) => {
  // D62: con una versione nuova dell'app in attesa non si stampa con il modello vecchio. Il controllo
  // parte all'apertura, così al tocco di "Stampa etichetta" la risposta di solito c'è già.
  const outdated = useAppUpdate() !== 'none';
  const [updating, setUpdating] = useState(false);
  // Download fallito: l'avviso sparisce e al prossimo tentativo si riparte da "Aggiorna ora".
  useEffect(() => {
    if (!outdated) setUpdating(false);
  }, [outdated]);
  // Una per apertura: una stampa in attesa del controllo non parte se intanto l'anteprima si chiude.
  const preview = useRef({ open: false });
  useEffect(() => {
    if (!isOpen) return;
    const current = { open: true };
    preview.current = current;
    checkForAppUpdate();
    return () => {
      current.open = false;
    };
  }, [isOpen]);

  const handlePrint = async () => {
    const current = preview.current;
    onPrint?.();
    // Un altro telefono può averla annullata: con una lettura recente si stampa dentro il tocco, altrimenti si rilegge.
    if (check && !check.isFresh() && !((await check.read()) && current.open)) return;
    printIfCurrent(() => current.open);
  };

  const formatDate = (date?: string | null): string => {
    if (!date) return 'N/A';
    return new Date(date).toLocaleDateString('it-IT');
  };

  const getDateLabel = (prep: RecipePreparation): string => {
    const dateStr = formatDate(prep.expiresAt);
    if (prep.dateType === 'best_before') {
      return `Da consumarsi preferibilmente entro il ${dateStr}`;
    }
    return `Da consumarsi entro il ${dateStr}`;
  };

  const getStorageLabel = (condition: StorageCondition): string => {
    if (condition === 'refrigerated') return 'Conservare refrigerato';
    return 'Conservare in luogo fresco e asciutto';
  };

  if (!preparation) return null;

  // Le etichette importate dai browser (PR-12c) non hanno mayContainSnapshot.
  const mayContain = preparation.mayContainSnapshot ?? [];
  const ingredients = preparation.ingredientSnapshot;
  const unweighed = ingredients.length > 1 ? ingredients.filter((i) => weightOf(i) === undefined) : [];
  // Etichette create prima della correzione: snapshot immutabile, ordinato senza guardare l'unità.
  const weights = ingredients.map(weightOf).filter((w): w is number => w !== undefined);
  const wrongOrder = weights.some((w, i) => i > 0 && w > weights[i - 1]);
  // Etichette create prima della migrazione 014 (D49): allergeni mai confermati da nessuno.
  const unverified = ingredients.some((i) => !i.allergensVerifiedAt);
  // Etichette nate da una ricetta senza righe, oggi rifiutate dal server (D60): nulla da verificare,
  // ma l'elenco e gli allergeni mancano.
  const noIngredients = ingredients.length === 0;

  return (
    <>
      {/* Modal preview - not printed */}
      <Modal isOpen={isOpen} onClose={onClose} title="Anteprima etichetta" size="sm">
        {outdated && (
          <div ref={showNotice} role="alert" data-testid="label-update-needed" className="mb-3 p-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 text-sm text-amber-800 dark:text-amber-200 text-center print-none">
            <p>C'è una versione nuova dell'app: aggiorna prima di stampare.</p>
            <Button
              variant="primary"
              className="mt-2 h-11"
              onClick={() => {
                setUpdating(true);
                applyAppUpdate();
              }}
            >
              {updating ? 'Aggiornamento in corso…' : 'Aggiorna ora'}
            </Button>
          </div>
        )}
        {voided && (
          <div ref={showNotice} role="alert" data-testid="label-voided" className="mb-3 p-3 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20 text-sm text-red-800 dark:text-red-200 print-none">
            <p className="font-semibold">Preparazione annullata: non usare questa etichetta.</p>
            <p className="mt-1 break-words">Annullata {voided}</p>
          </div>
        )}
        <div className="border-2 border-black p-6 text-center print-none">
          {/* Food Name - PRIMARY */}
          <h2 className="text-2xl font-bold mb-3 text-gray-900 dark:text-white print-title">
            {preparation.foodNameSnapshot}
          </h2>

          {/* Lot Code - SECONDARY */}
          <div className="text-xl font-mono mb-2 text-primary-700 dark:text-primary-300 print-lot">
            {preparation.lotCode}
          </div>

          {/* Net Quantity */}
          <div className="text-lg text-gray-700 dark:text-gray-300 mb-3 print-qty">
            Quantità netta: {formatDecimal(preparation.producedQuantity)} {preparation.producedUnit}
          </div>

          {/* Ingredients with allergens highlighted */}
          <div className="text-left border-t border-b border-gray-300 py-3 mb-3">
            <p className="text-sm font-semibold text-gray-900 dark:text-white mb-1">Ingredienti:</p>
            <p className="text-sm text-gray-700 dark:text-gray-300 leading-relaxed">
              {preparation.ingredientSnapshot.map((ing, idx) => {
                const isAllergen = preparation.allergenSnapshot.some(t => ing.allergenTags.includes(t));
                return (
                  <span key={ing.itemId}>
                    {idx > 0 && ', '}
                    <span className={isAllergen ? 'font-bold text-red-700 dark:text-red-400' : ''}>
                      {ing.labelName}
                    </span>
                    {isAllergen && ing.allergenTags.length > 0 && (
                      <span className="text-2xs italic text-red-600 dark:text-red-500">
                        {' '}({allergenNames(ing.allergenTags)})
                      </span>
                    )}
                  </span>
                );
              })}
            </p>
            {mayContain.length > 0 && (
              <p className="text-sm text-gray-700 dark:text-gray-300 leading-relaxed mt-1 print-may-contain">
                <span className="font-semibold">Può contenere:</span> {allergenNames(mayContain)}
              </p>
            )}
          </div>

          {/* Date marking */}
          <div className="text-lg text-gray-700 dark:text-gray-300 mb-2 print-date">{getDateLabel(preparation)}</div>

          {/* Storage conditions */}
          <div className="text-sm text-gray-600 dark:text-gray-400 mb-2 print-storage">{getStorageLabel(preparation.storageCondition)}</div>

          {/* Stabilimento, se configurato. L'operatore non va in etichetta: resta nella preparazione. */}
          {preparation.plantCode && (
            <div className="text-xs text-gray-500 dark:text-gray-500 print-info">{preparation.plantCode}</div>
          )}
        </div>

        {/* Note solo a schermo, fuori dal riquadro dell'etichetta */}
        <div className="mt-3 space-y-2 text-xs text-gray-500 dark:text-gray-400 print-none" data-testid="label-screen-notes">
          {noIngredients && (
            <p role="alert" data-testid="label-no-ingredients" className="text-red-700 dark:text-red-300">
              Etichetta senza ingredienti e senza allergeni: non usarla. Crea una nuova preparazione da una ricetta completa.
            </p>
          )}
          {unverified && (
            <p role="alert" data-testid="label-unverified" className="text-red-700 dark:text-red-300">
              Allergeni di questa etichetta mai verificati. Controlla l'elenco prima di stamparla, oppure crea una nuova preparazione.
            </p>
          )}
          {wrongOrder && (
            <p role="alert" data-testid="label-wrong-order" className="text-red-700 dark:text-red-300">
              Gli ingredienti di questa etichetta non sono in ordine di peso. Per averla corretta crea una nuova preparazione.
            </p>
          )}
          {unweighed.length > 0 && (
            <p role="note" data-testid="label-order-warning" className="text-amber-700 dark:text-amber-300">
              Controlla l'ordine degli ingredienti. In fondo all'elenco perché senza un peso noto:{' '}
              {unweighed.map((i) => `${i.labelName} (${i.unit})`).join(', ')}.
            </p>
          )}
          {preparation.operatorName && <p>Preparata da {preparation.operatorName} (non stampato in etichetta).</p>}
        </div>

        <div className="p-4 flex justify-center gap-3 print-none">
          <Button variant="primary" disabled={outdated || !!voided || !!check?.reading} onClick={handlePrint}>Stampa etichetta</Button>
          <Button variant="secondary" onClick={onClose}>Chiudi</Button>
        </div>
        {/* Sotto i pulsanti: comparendo e sparendo non li sposta mentre si tocca. */}
        {check?.reading && (
          <p role="status" className="text-center text-sm text-gray-600 dark:text-gray-400 print-none">
            Controllo che l'etichetta sia ancora valida…
          </p>
        )}
        {check?.error && (
          <p ref={showNotice} role="alert" data-testid="label-check-failed" className="p-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 text-sm text-amber-800 dark:text-amber-200 print-none">
            {check.error}
          </p>
        )}
      </Modal>

      {/* Blocco di sola stampa (D40): in un portal su <body>, fuori da #root. A schermo è
          nascosto; in stampa si vede solo lui, in flusso normale: una sola etichetta, una pagina.
          Prima la pagina era nascosta con visibility (occupava ancora spazio) e l'etichetta era
          position: fixed, che il browser ripete su ogni pagina stampata. */}
      {isOpen && createPortal(
        <>
          <style>{PRINT_LABEL_CSS}</style>
          <div className="print-label">
          <div className="p-8 max-w-sm mx-auto">
            <div className="border-2 border-black p-6 text-center">
              <h2 className="text-2xl font-bold mb-2 print-title">{preparation.foodNameSnapshot}</h2>
              <div className="text-xl font-mono mb-2 print-lot">{preparation.lotCode}</div>
              <div className="text-lg print-qty mb-3">Quantità netta: {formatDecimal(preparation.producedQuantity)} {preparation.producedUnit}</div>

              <div className="text-left border-t border-b border-gray-300 py-3 mb-3">
                <p className="text-sm font-semibold mb-1">Ingredienti:</p>
                <p className="text-sm leading-relaxed">
                  {preparation.ingredientSnapshot.map((ing, idx) => {
                    const isAllergen = preparation.allergenSnapshot.some(t => ing.allergenTags.includes(t));
                    return (
                      <span key={ing.itemId}>
                        {idx > 0 && ', '}
                        <span className={isAllergen ? 'font-bold text-red-700' : ''}>
                          {ing.labelName}
                        </span>
                        {isAllergen && ing.allergenTags.length > 0 && (
                          <span className="text-2xs italic">
                            {' '}({allergenNames(ing.allergenTags)})
                          </span>
                        )}
                      </span>
                    );
                  })}
                </p>
                {mayContain.length > 0 && (
                  <p className="text-sm leading-relaxed mt-1 print-may-contain">
                    <span className="font-semibold">Può contenere:</span> {allergenNames(mayContain)}
                  </p>
                )}
              </div>

              <div className="text-lg mb-2 print-date">{getDateLabel(preparation)}</div>
              <div className="text-sm mb-2 print-storage">{getStorageLabel(preparation.storageCondition)}</div>
              {preparation.plantCode && <div className="text-xs print-info">{preparation.plantCode}</div>}
            </div>
          </div>
          </div>
        </>,
        document.body,
      )}
    </>
  );
};