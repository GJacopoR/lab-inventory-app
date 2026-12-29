import React, { useEffect, useRef, useState } from 'react';
import { TOO_MANY_REQUESTS_MESSAGE } from '../../util/online';

/** Attesa dopo l'ultimo tasto prima di interrogare il backend. */
export const REMOTE_SEARCH_DEBOUNCE_MS = 300;
/** Risultati per ricerca: si raffina scrivendo, senza scaricare tutto. */
export const REMOTE_SEARCH_LIMIT = 20;
/** Caratteri minimi per proporre la creazione di ciò che manca. */
export const REMOTE_CREATE_MIN_CHARS = 2;

/** Stesso nome senza badare a maiuscole e spazi in più. */
export function sameName(a: string, b: string): boolean {
  const normal = (s: string) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase('it-IT');
  return normal(a) === normal(b);
}

export interface RemoteOption<T = unknown> {
  id: number;
  label: string;
  /** Testo secondario (unità, scadenza…). */
  hint?: string;
  data: T;
}

export interface RemoteSearchSelectProps<T> {
  value: number | null;
  /** Etichetta del valore scelto, se già nota (evita una richiesta). */
  selectedLabel?: string;
  onChange: (option: RemoteOption<T> | null) => void;
  /** Ricerca lato server: al massimo REMOTE_SEARCH_LIMIT risultati. */
  search: (query: string) => Promise<RemoteOption<T>[]>;
  /** Etichetta di un id quando arriva solo l'id (es. filtro da URL). */
  resolveLabel?: (id: number) => Promise<string>;
  /** Etichetta accessibile del campo di ricerca. */
  label: string;
  placeholder?: string;
  clearLabel?: string;
  emptyText?: string;
  disabled?: boolean;
  testId?: string;
  /** Cambia per rilanciare la ricerca con un altro filtro (es. prodotto dei lotti). */
  scopeKey?: string | number;
  /** Testo digitato e non ancora scelto (es. per citarlo in un errore di validazione). */
  onQueryChange?: (query: string) => void;
  /** Campo segnato come non valido (bordo rosso, aria-invalid). */
  invalid?: boolean;
  /**
   * Ultima voce dei risultati per creare ciò che manca (D53), se nessun risultato ha già quel
   * nome. `onCreate` riceve il testo digitato e la funzione che sceglie l'elemento creato.
   */
  create?: {
    label: (query: string) => string;
    onCreate: (query: string, choose: (option: RemoteOption<T>) => void) => void;
  };
}

/**
 * Scelta con ricerca lato server (D31): richiesta dopo una pausa di digitazione, stato di
 * caricamento, errore e avviso di risultati troncati; le risposte superate vengono ignorate.
 */
export function RemoteSearchSelect<T>({
  value,
  selectedLabel,
  onChange,
  search,
  resolveLabel,
  label,
  placeholder = 'Cerca…',
  clearLabel = 'Cambia',
  emptyText = 'Nessun risultato.',
  disabled,
  testId,
  scopeKey,
  onQueryChange,
  invalid,
  create,
}: RemoteSearchSelectProps<T>) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<RemoteOption<T>[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0); // "Riprova" dopo una ricerca non riuscita (D57)
  const [resolvedLabel, setResolvedLabel] = useState<string | null>(null);
  const seq = useRef(0);
  const searchRef = useRef(search);
  searchRef.current = search;

  useEffect(() => {
    if (value === null || selectedLabel || !resolveLabel) {
      setResolvedLabel(null);
      return;
    }
    let active = true;
    resolveLabel(value)
      .then((l) => active && setResolvedLabel(l))
      .catch(() => active && setResolvedLabel(`#${value}`));
    return () => {
      active = false;
    };
  }, [value, selectedLabel, resolveLabel]);

  useEffect(() => {
    if (!open) return;
    const mySeq = ++seq.current;
    setLoading(true);
    setError(null);
    const timer = setTimeout(async () => {
      try {
        const items = await searchRef.current(query.trim());
        if (mySeq !== seq.current) return;
        setResults(items);
      } catch (err: any) {
        if (mySeq !== seq.current) return;
        const status = err?.response?.status;
        setError(
          status === 401
            ? 'Sessione scaduta: accedi di nuovo.'
            : status === 429
              ? TOO_MANY_REQUESTS_MESSAGE
              : err?.response
                ? `Ricerca non riuscita (HTTP ${status}).`
                : 'Ricerca non riuscita: backend non raggiungibile.',
        );
        setResults([]);
      } finally {
        if (mySeq === seq.current) setLoading(false);
      }
    }, REMOTE_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, open, scopeKey, attempt]);

  const choose = (o: RemoteOption<T> | null) => {
    onChange(o);
    setOpen(false);
    setQuery('');
    onQueryChange?.('');
  };

  const typed = query.trim();
  const missing = typed.length >= REMOTE_CREATE_MIN_CHARS && !results.some((o) => sameName(o.label, typed));

  const shown = selectedLabel ?? resolvedLabel;
  if (value !== null && !open) {
    return (
      <div className="flex items-center gap-2" data-testid={testId}>
        <span className="flex-1 px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-gray-50 dark:bg-brand-700 text-gray-900 dark:text-white text-sm" data-testid={testId ? `${testId}-selected` : undefined}>
          {shown ?? '…'}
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
        aria-invalid={invalid || undefined}
        onChange={(e) => {
          setQuery(e.target.value);
          onQueryChange?.(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            // Chiude l'elenco, non anche la finestra che contiene il campo.
            e.stopPropagation();
            setOpen(false);
          }
          // Invio in un campo di ricerca non invia il modulo che lo contiene: il testo
          // digitato non è una scelta (una ricetta veniva salvata senza quella riga).
          if (e.key === 'Enter') e.preventDefault();
        }}
        className={`w-full px-3 py-2 border ${invalid ? 'border-red-500 dark:border-red-400' : 'border-gray-300 dark:border-brand-600'} rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 disabled:opacity-50`}
      />
      {open && (
        <div className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto rounded-xl border border-gray-200 dark:border-brand-600 bg-white dark:bg-brand-800 shadow-lg">
          {loading && <p className="px-3 py-2 text-sm text-gray-500 dark:text-gray-400" role="status">Ricerca…</p>}
          {!loading && error && <p className="px-3 py-2 text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
          {!loading && error && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setAttempt((n) => n + 1)}
              className="w-full min-h-[44px] px-3 py-2 text-left text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              Riprova
            </button>
          )}
          {!loading && !error && results.length === 0 && (
            <p className="px-3 py-2 text-sm text-gray-500 dark:text-gray-400">{emptyText}</p>
          )}
          {!loading && !error && results.length > 0 && (
            <ul role="listbox" aria-label={label}>
              {results.map((o) => (
                <li key={o.id} role="option" aria-selected={o.id === value}>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => choose(o)}
                    className="w-full text-left px-3 py-2 text-sm text-gray-900 dark:text-white hover:bg-gray-100 dark:hover:bg-brand-700"
                  >
                    {o.label}
                    {o.hint && <span className="text-gray-500 dark:text-gray-400"> ({o.hint})</span>}
                  </button>
                </li>
              ))}
              {results.length === REMOTE_SEARCH_LIMIT && (
                <li className="px-3 py-2 text-xs text-gray-500 dark:text-gray-400">
                  Primi {REMOTE_SEARCH_LIMIT} risultati: scrivi di più per restringere.
                </li>
              )}
            </ul>
          )}
          {!loading && !error && create && missing && (
            <button
              type="button"
              data-testid={testId ? `${testId}-create` : undefined}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setOpen(false);
                create.onCreate(typed, choose);
              }}
              className="sticky bottom-0 w-full min-h-[44px] text-left break-words px-3 py-2 text-sm font-medium border-t border-gray-200 dark:border-brand-600 bg-white dark:bg-brand-800 text-primary-700 dark:text-primary-300 hover:bg-gray-100 dark:hover:bg-brand-700"
            >
              {create.label(typed)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
