import React, { useState } from 'react';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { sameName } from '../ui/RemoteSearchSelect';
import { allergenNames } from '../../domain/allergens';
import type { AllergenTag } from '../../domain/inventoryTypes';

/** Campi alti 44 px e con testo da 16 px sul telefono, altrimenti iOS ingrandisce la pagina (D51). */
export const FIELD_CLASS =
  'w-full min-w-0 min-h-[44px] px-3 py-2 text-base border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 disabled:opacity-60';
export const LABEL_CLASS = 'block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300';
export const HINT_CLASS = 'mt-1 text-sm text-gray-600 dark:text-gray-400';
/** La ricerca è un componente comune: qui se ne alzano campo e pulsanti. */
export const SEARCH_TOUCH_CLASS = '[&_input]:min-h-[44px] [&_button]:min-h-[44px]';
export const WARNING_CLASS =
  'space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200';

/** Nome senza spazi in più, come si salva. */
export const cleanName = (name: string) => name.trim().replace(/\s+/g, ' ');

/** Il server ha rifiutato un valore che deve essere unico (codice del prodotto, numero di lotto). */
export const isDuplicate = (err: any) => err?.response?.data?.detail?.code === 'integrity_conflict';

/**
 * Voci con lo stesso nome (maiuscole e spazi in più a parte), tranne `exceptId`. Si cerca la parola più
 * lunga: il server confronta il testo così com'è e «Farina  00» non contiene «Farina 00».
 */
export async function findSameName<T extends { id: number; name: string }>(
  search: (word: string) => Promise<T[]>,
  name: string,
  exceptId?: number,
): Promise<T[]> {
  const word = cleanName(name).split(' ').reduce((a, b) => (b.length > a.length ? b : a));
  return (await search(word)).filter((item) => item.id !== exceptId && sameName(item.name, name));
}

/** Allergeni e tracce confermati, o "Da verificare" finché qualcuno non li conferma (D49). */
export const AllergensText: React.FC<{
  product: { allergens?: AllergenTag[]; mayContain?: AllergenTag[]; allergensVerifiedAt?: string };
}> = ({ product }) => {
  const traces = allergenNames(product.mayContain ?? []);
  return product.allergensVerifiedAt ? (
    <>{allergenNames(product.allergens ?? []) || 'Nessun allergene'}{traces && `. Può contenere: ${traces}`}</>
  ) : (
    <span className="font-medium text-amber-700 dark:text-amber-300">Da verificare</span>
  );
};

/**
 * Finestra con un modulo. Con dati non salvati Esc, il tocco fuori, ✕ e "Chiudi" chiedono prima di
 * chiudere, come nella ricetta (D53); durante un salvataggio non si chiude, l'esito deve restare visibile.
 */
export function FormWindow({
  title,
  dirty,
  busy,
  onClose,
  children,
}: {
  title: string;
  dirty: boolean;
  busy: boolean;
  onClose: () => void;
  children: (requestClose: () => void) => React.ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const requestClose = () => {
    if (busy) return;
    if (dirty) setAsking(true);
    else onClose();
  };
  return (
    <Modal isOpen onClose={requestClose} title={title} size="lg" view={asking}>
      {asking && (
        <div role="alertdialog" aria-label="Dati non salvati" data-testid="catalog-unsaved" className="space-y-4">
          <p className="text-gray-900 dark:text-white">Hai scritto dati non ancora salvati. Se chiudi adesso vanno persi.</p>
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button type="button" variant="primary" className="min-h-[44px]" autoFocus onClick={() => setAsking(false)}>
              Continua a modificare
            </Button>
            <Button type="button" variant="secondary" className="min-h-[44px]" onClick={onClose}>
              Chiudi senza salvare
            </Button>
          </div>
        </div>
      )}
      {/* Durante la domanda il contenuto resta montato, solo nascosto: quanto scritto non si perde. */}
      <div hidden={asking}>{children(requestClose)}</div>
    </Modal>
  );
}
