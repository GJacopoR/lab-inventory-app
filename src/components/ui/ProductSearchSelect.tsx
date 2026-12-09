import React, { useEffect, useRef, useState } from 'react';
import { getProductFromBackend, listProductsFromBackend } from '../../repositories/productRepository';
import type { ProductListItem } from '../../models';

/** Attesa dopo l'ultimo tasto prima di interrogare il backend. */
export const PRODUCT_SEARCH_DEBOUNCE_MS = 300;
/** Risultati per ricerca: si raffina scrivendo, senza scaricare tutto il catalogo. */
export const PRODUCT_SEARCH_LIMIT = 20;

export interface ProductOption {
  id: number;
  name: string;
  defaultUnit: string;
}

interface ProductSearchSelectProps {
  /** Prodotto scelto (id) o null. */
  value: number | null;
  /** Nome del prodotto scelto, se già noto (evita una richiesta). */
  selectedName?: string;
  onChange: (product: ProductOption | null) => void;
  /** Etichetta accessibile del campo di ricerca. */
  label: string;
  placeholder?: string;
  /** Testo del pulsante che toglie la scelta (es. "Tutti" nei filtri). */
  clearLabel?: string;
  disabled?: boolean;
  testId?: string;
}

/**
 * Scelta di un prodotto con ricerca lato server (D31): `GET /products?search=…&limit=20`
 * dopo una pausa di digitazione, invece delle sole prime 50 righe caricate in pagina.
 * Le risposte di una ricerca superata vengono ignorate.
 */
export const ProductSearchSelect: React.FC<ProductSearchSelectProps> = ({
  value,
  selectedName,
  onChange,
  label,
  placeholder = 'Cerca prodotto…',
  clearLabel = 'Cambia',
  disabled,
  testId,
}) => {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<ProductOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resolvedName, setResolvedName] = useState<string | null>(null);
  const seq = useRef(0);

  // Nome del prodotto scelto quando arriva solo l'id (es. filtro da ?product_id=).
  useEffect(() => {
    if (value === null || selectedName) {
      setResolvedName(null);
      return;
    }
    let active = true;
    getProductFromBackend(value)
      .then((p) => active && setResolvedName(p.name))
      .catch(() => active && setResolvedName(`Prodotto #${value}`));
    return () => {
      active = false;
    };
  }, [value, selectedName]);

  // Ricerca con debounce mentre il menu è aperto.
  useEffect(() => {
    if (!open) return;
    const mySeq = ++seq.current;
    setLoading(true);
    setError(null);
    const timer = setTimeout(async () => {
      try {
        const items: ProductListItem[] = await listProductsFromBackend({
          search: query.trim() || undefined,
          limit: PRODUCT_SEARCH_LIMIT,
        });
        if (mySeq !== seq.current) return;
        setResults(items.map((p) => ({ id: p.id, name: p.name, defaultUnit: p.defaultUnit })));
      } catch (err: any) {
        if (mySeq !== seq.current) return;
        const status = err?.response?.status;
        setError(
          status === 401
            ? 'Sessione scaduta: accedi di nuovo.'
            : err?.response
              ? `Ricerca non riuscita (HTTP ${status}).`
              : 'Ricerca non riuscita: backend non raggiungibile.',
        );
        setResults([]);
      } finally {
        if (mySeq === seq.current) setLoading(false);
      }
    }, PRODUCT_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, open]);

  const choose = (p: ProductOption | null) => {
    onChange(p);
    setOpen(false);
    setQuery('');
  };

  const name = selectedName ?? resolvedName;
  if (value !== null && !open) {
    return (
      <div className="flex items-center gap-2" data-testid={testId}>
        <span className="flex-1 px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-gray-50 dark:bg-brand-700 text-gray-900 dark:text-white text-sm" data-testid={testId ? `${testId}-selected` : undefined}>
          {name ?? '…'}
        </span>
        <button
          type="button"
          disabled={disabled}
          onClick={() => choose(null)}
          className="text-xs text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50"
        >
          {clearLabel}
        </button>
      </div>
    );
  }

  return (
    <div className="relative" data-testid={testId}>
      <input
        type="search"
        aria-label={label}
        value={query}
        placeholder={placeholder}
        disabled={disabled}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
        className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 disabled:opacity-50"
      />
      {open && (
        <div className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto rounded-xl border border-gray-200 dark:border-brand-600 bg-white dark:bg-brand-800 shadow-lg">
          {loading && <p className="px-3 py-2 text-sm text-gray-500 dark:text-gray-400" role="status">Ricerca…</p>}
          {!loading && error && <p className="px-3 py-2 text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
          {!loading && !error && results.length === 0 && (
            <p className="px-3 py-2 text-sm text-gray-500 dark:text-gray-400">Nessun prodotto trovato.</p>
          )}
          {!loading && !error && results.length > 0 && (
            <ul role="listbox" aria-label={label}>
              {results.map((p) => (
                <li key={p.id} role="option" aria-selected={p.id === value}>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => choose(p)}
                    className="w-full text-left px-3 py-2 text-sm text-gray-900 dark:text-white hover:bg-gray-100 dark:hover:bg-brand-700"
                  >
                    {p.name} <span className="text-gray-500 dark:text-gray-400">({p.defaultUnit})</span>
                  </button>
                </li>
              ))}
              {results.length === PRODUCT_SEARCH_LIMIT && (
                <li className="px-3 py-2 text-xs text-gray-500 dark:text-gray-400">
                  Primi {PRODUCT_SEARCH_LIMIT} risultati: scrivi di più per restringere.
                </li>
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
