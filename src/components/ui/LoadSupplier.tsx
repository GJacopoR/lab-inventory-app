import React, { useEffect, useId, useState } from 'react';
import { Button } from './Button';
import { NeedsReviewBadge } from './ConfidenceBadge';
import { SupplierSearchSelect } from './ProductSearchSelect';
import { apiErrorMessage } from '../../util/online';
import { createSupplierBackend, listSuppliersFromBackend } from '../../repositories/supplierRepository';

/** Fornitore del carico, salvato nell'intestazione della revisione: vale per tutti i lotti del documento. */
export interface LoadSupplierChoice {
  lotSupplierId: number | null;
  lotSupplierName: string | null;
  /** Scelta esplicita: il documento non indica il fornitore. */
  noSupplier: boolean;
}

export const NO_SUPPLIER_CHOICE: LoadSupplierChoice = { lotSupplierId: null, lotSupplierName: null, noSupplier: false };

export const hasSupplierChoice = (c: LoadSupplierChoice) => c.lotSupplierId !== null || c.noSupplier;

const MAX_SIMILAR = 3;
/** Lunghezza massima accettata dal server. */
const MAX_NAME = 200;
/** Parole che da sole non distinguono un fornitore da un altro. */
const GENERIC_WORD = new RegExp(
  `^(${[
    's\\.?r\\.?l\\.?s?\\.?', 's\\.?p\\.?a\\.?', 's\\.?n\\.?c\\.?', 's\\.?a\\.?s\\.?', 'soc\\.?', 'coop\\.?', 'agr\\.?', 'az\\.?', 'f\\.?lli',
    'società', 'societa', 'cooperativa', 'ditta', 'azienda', 'impresa', 'gruppo', 'fratelli', 'eredi', 'agricol[ao]', 'alimentari?',
    'forniture', 'ingrosso', 'distribuzione', 'commerciale', 'prodotti', 'caseificio', 'molino', 'mulino', 'salumificio',
    'panificio', 'pastificio', 'macelleria', 'latteria', 'cantina', 'oleificio', 'frantoio', 'ortofrutta', 'ittica', 'pescheria',
  ].join('|')})$`,
  'i',
);

const normal = (s: string) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase('it-IT');

/** Fornitori con lo stesso nome letto dall'OCR o, se non ce ne sono, con la sua prima parola significativa. */
async function findSimilar(name: string): Promise<{ id: number; name: string }[]> {
  const byName = await listSuppliersFromBackend({ search: name, limit: 20 });
  if (byName.length > 0) {
    // Quello con lo stesso identico nome per primo: il server ordina per id.
    const same = byName.filter((s) => normal(s.name) === normal(name));
    return [...same, ...byName.filter((s) => !same.includes(s))].slice(0, MAX_SIMILAR);
  }
  const word = name.split(/\s+/).find((w) => w.length >= 4 && !GENERIC_WORD.test(w));
  if (!word || normal(word) === normal(name)) return [];
  return (await listSuppliersFromBackend({ search: word, limit: 20 })).slice(0, MAX_SIMILAR);
}

/**
 * Da chi arriva la merce (D66). Il nome letto dall'OCR è solo una proposta: si sceglie sempre con un
 * tocco, perché l'OCR può sbagliare e un fornitore sbagliato falsa la tracciabilità di tutti i lotti.
 */
export function LoadSupplier({
  ocrName,
  needsReview,
  value,
  disabled,
  onChange,
  onBusyChange,
}: {
  ocrName: string;
  needsReview: boolean;
  value: LoadSupplierChoice;
  disabled: boolean;
  onChange: (choice: LoadSupplierChoice) => void;
  /** Vero mentre si aggiunge un fornitore: la pagina non deve salvare. */
  onBusyChange: (busy: boolean) => void;
}) {
  const id = useId();
  const [similar, setSimilar] = useState<{ id: number; name: string }[]>([]);
  /** Nome del fornitore da aggiungere; null = quello letto nel documento. */
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const name = ocrName.trim();
  useEffect(() => {
    setSimilar([]);
    if (!name) return;
    let active = true;
    // Il nome si può correggere nel primo blocco: si cerca quando la digitazione si ferma.
    const timer = setTimeout(() => {
      findSimilar(name)
        .then((found) => active && setSimilar(found))
        .catch(() => undefined); // resta la ricerca a mano, che mostra il suo errore
    }, 500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [name]);

  const choose = (s: { id: number; name: string }) => {
    setError(null);
    onChange({ lotSupplierId: s.id, lotSupplierName: s.name, noSupplier: false });
  };

  const newName = typed ?? name.slice(0, MAX_NAME);
  const handleAdd = async () => {
    const wanted = newName.trim().replace(/\s+/g, ' ');
    if (!wanted || busy) return;
    setBusy(true);
    onBusyChange(true);
    setError(null);
    try {
      // Stesso nome già in elenco (maiuscole a parte): si usa quello, senza doppioni.
      const same = (await listSuppliersFromBackend({ search: wanted, limit: 100 })).find((s) => normal(s.name) === normal(wanted));
      choose(same ?? (await createSupplierBackend({ name: wanted })));
      setTyped(null);
    } catch (err) {
      setError(apiErrorMessage(err, 'Impossibile aggiungere il fornitore. Riprova.'));
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  };

  const locked = disabled || busy;
  return (
    <div
      role="group"
      aria-labelledby={`${id}-title`}
      data-testid="review-supplier"
      className="rounded-xl border border-gray-200 dark:border-brand-700 p-3 md:p-4 mb-4 space-y-3 [&_input[type=search]]:min-h-[44px] [&_button]:min-h-[44px]"
    >
      <div>
        <div className="flex items-center gap-2">
          <h3 id={`${id}-title`} className="font-semibold text-gray-900 dark:text-white">Fornitore della merce</h3>
          <NeedsReviewBadge needsReview={needsReview && !hasSupplierChoice(value)} size="sm" />
        </div>
        <p className="text-sm text-gray-600 dark:text-gray-300 break-words">
          {name ? <>Nel documento: <strong>{name}</strong>. </> : 'Nel documento non è stato letto nessun fornitore. '}
          Vale per tutte le righe.
        </p>
      </div>

      {value.lotSupplierId !== null ? (
        <div
          data-testid="review-supplier-selected"
          className="flex items-center justify-between gap-2 pl-3 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-900/30 text-sm text-emerald-700 dark:text-emerald-300"
        >
          <span className="min-w-0 break-words font-medium">{value.lotSupplierName ?? `Fornitore #${value.lotSupplierId}`}</span>
          <button
            type="button"
            onClick={() => onChange(NO_SUPPLIER_CHOICE)}
            disabled={locked}
            className="shrink-0 px-3 text-gray-600 dark:text-gray-300 underline disabled:opacity-50"
          >
            Cambia fornitore
          </button>
        </div>
      ) : (
        <>
          {!value.noSupplier && (
            <>
              {similar.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => choose(s)}
                  disabled={locked}
                  className="w-full px-3 py-2 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/30 text-left text-sm text-blue-700 dark:text-blue-300 break-words disabled:opacity-50"
                >
                  Usa fornitore esistente: {s.name}
                </button>
              ))}
              <SupplierSearchSelect
                label="Cerca fornitore esistente"
                placeholder="Cerca fornitore esistente…"
                testId="review-supplier-search"
                value={null}
                disabled={locked}
                onChange={(s) => s && choose(s)}
              />
              <div className="border-t border-gray-200 dark:border-brand-700 pt-3">
                <label htmlFor={`${id}-new`} className="block font-medium mb-1 text-sm text-gray-700 dark:text-gray-300">
                  oppure aggiungi un fornitore nuovo
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id={`${id}-new`}
                    type="text"
                    value={newName}
                    onChange={(e) => setTyped(e.target.value)}
                    maxLength={MAX_NAME}
                    disabled={locked}
                    placeholder="Nome del fornitore"
                    className="w-full min-w-0 min-h-[44px] border border-gray-300 dark:border-brand-600 rounded-xl px-3 py-2 text-base md:text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50"
                  />
                  <Button type="button" variant="secondary" onClick={handleAdd} disabled={locked || !newName.trim()} className="shrink-0">
                    {busy ? 'Aggiunta…' : 'Aggiungi fornitore'}
                  </Button>
                </div>
              </div>
              {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
            </>
          )}
          <label className="flex items-center gap-2 min-h-[44px] text-sm text-gray-700 dark:text-gray-300">
            <input
              type="checkbox"
              className="h-5 w-5 shrink-0"
              checked={value.noSupplier}
              disabled={locked}
              onChange={(e) => onChange({ ...NO_SUPPLIER_CHOICE, noSupplier: e.target.checked })}
            />
            Il documento non indica il fornitore: carica senza
          </label>
        </>
      )}
    </div>
  );
}
