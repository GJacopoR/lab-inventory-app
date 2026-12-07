import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ExpiryFilter,
  INVENTORY_PAGE_SIZE,
  InventoryDetailDto,
  InventoryItemDto,
  getInventoryDetailFromBackend,
  listInventoryFromBackend,
} from '../repositories/inventoryBackendRepository';
import { apiErrorMessage } from '../util/online';

/** Attesa dopo l'ultima battuta prima di cercare sul backend. */
const SEARCH_DEBOUNCE_MS = 300;

/**
 * Stato della pagina Inventario (PR-6, audit D06): sola lettura dal backend.
 * Ricerca e filtro di scadenza sono applicati lato server; la lista è paginata
 * (`loadMore` carica la pagina successiva).
 */
export function useInventory() {
  const [items, setItems] = useState<InventoryItemDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [expiryFilter, setExpiryFilter] = useState<ExpiryFilter>('all');
  const [hasMore, setHasMore] = useState(false);
  // Scarta le risposte di richieste superate da una più recente (ricerca veloce).
  const requestSeq = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [search]);

  const loadPage = useCallback(
    async (skip: number) => {
      const seq = ++requestSeq.current;
      setLoading(true);
      setError(null);
      try {
        const page = await listInventoryFromBackend({
          search: debouncedSearch || undefined,
          expiry: expiryFilter,
          skip,
          limit: INVENTORY_PAGE_SIZE,
        });
        if (seq !== requestSeq.current) return;
        setItems((prev) => (skip === 0 ? page : [...prev, ...page]));
        setHasMore(page.length === INVENTORY_PAGE_SIZE);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        if (skip === 0) setItems([]);
        setHasMore(false);
        setError(apiErrorMessage(err, "Impossibile caricare l'inventario dal server. Riprova."));
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [debouncedSearch, expiryFilter],
  );

  useEffect(() => {
    loadPage(0);
  }, [loadPage]);

  const refresh = useCallback(() => loadPage(0), [loadPage]);
  const loadMore = useCallback(() => loadPage(items.length), [loadPage, items.length]);

  const fetchItemDetails = useCallback(
    (productId: number): Promise<InventoryDetailDto> => getInventoryDetailFromBackend(productId),
    [],
  );

  return {
    items,
    loading,
    error,
    search,
    setSearch,
    expiryFilter,
    setExpiryFilter,
    hasMore,
    loadMore,
    refresh,
    fetchItemDetails,
  };
}
