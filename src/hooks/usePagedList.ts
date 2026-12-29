import { useCallback, useEffect, useRef, useState } from 'react';
import { describeApiError } from '../repositories/recipeBackendRepository';

/** Righe per pagina: una pagina più corta è l'ultima. */
export const LIST_PAGE_SIZE = 50;
/** Attesa dopo l'ultimo tasto prima di cercare sul server. */
const SEARCH_DEBOUNCE_MS = 300;

/** Errore in italiano, anche quando il server non risponde. */
export const readableError = (err: any, fallback: string) =>
  err?.response
    ? describeApiError(err, fallback)
    : `${fallback}: il server non risponde. Controlla la connessione e riprova.`;

/** Testo digitato e testo da cercare, che lo segue quando la digitazione si ferma. */
export function useSearchText(): [string, (text: string) => void, string] {
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return [text, setText, search];
}

/**
 * Elenco a pagine dal server ("Carica altri"). `fetchPage` va memorizzata con i filtri: quando cambia si
 * riparte dalla prima pagina e le risposte dei filtri di prima si scartano. `reload`, dopo una modifica,
 * rilegge tutte le pagine già aperte: chi era in fondo all'elenco non torna in cima.
 */
export function usePagedList<T extends { id: number }>(fetchPage: (skip: number, limit: number) => Promise<T[]>, errorText: string) {
  /** `null` = mai letto. */
  const [rows, setRows] = useState<T[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const seq = useRef(0);
  const pages = useRef(1);

  const read = useCallback(
    async (count: number) => {
      const mine = ++seq.current;
      setLoading(true);
      setMoreError(null);
      try {
        const found = new Map<number, T>();
        let full = true;
        for (let page = 0; page < count && full; page++) {
          const got = await fetchPage(page * LIST_PAGE_SIZE, LIST_PAGE_SIZE);
          if (mine !== seq.current) return;
          got.forEach((row) => found.set(row.id, row));
          full = got.length === LIST_PAGE_SIZE;
        }
        pages.current = count;
        setRows([...found.values()]);
        setHasMore(full);
        setError(null);
      } catch (err) {
        if (mine === seq.current) setError(readableError(err, errorText));
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [fetchPage, errorText],
  );

  useEffect(() => {
    pages.current = 1;
    read(1);
    return () => {
      seq.current++; // filtro cambiato o pagina lasciata: le risposte in arrivo non contano più
    };
  }, [read]);

  const reload = useCallback(() => read(pages.current), [read]);

  const loadMore = async () => {
    if (loading) return;
    const mine = ++seq.current;
    setLoading(true);
    setMoreError(null);
    try {
      const got = await fetchPage(pages.current * LIST_PAGE_SIZE, LIST_PAGE_SIZE);
      if (mine !== seq.current) return;
      pages.current++;
      // Una riga può ripetersi se intanto un altro dispositivo ne ha aggiunta una prima.
      setRows((prev) => [...new Map([...(prev ?? []), ...got].map((row) => [row.id, row])).values()]);
      setHasMore(got.length === LIST_PAGE_SIZE);
    } catch (err) {
      if (mine === seq.current) setMoreError(readableError(err, errorText));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  };

  return { rows, hasMore, loading, error, moreError, reload, loadMore };
}
