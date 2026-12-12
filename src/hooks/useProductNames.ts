import { useEffect, useRef, useState } from 'react';
import { getProductFromBackend } from '../repositories/productRepository';

/**
 * Nomi dei prodotti per gli id indicati (D31): quelli già noti (es. prima pagina caricata)
 * più quelli mancanti, chiesti al backend una volta sola per id (`GET /products/{id}`, in
 * parallelo). Un id non trovato resta assente: la pagina mostra "Prodotto #id".
 */
export function useProductNames(ids: number[], known: Record<number, string>): Record<number, string> {
  const [fetched, setFetched] = useState<Record<number, string>>({});
  const requested = useRef(new Set<number>());
  const key = Array.from(new Set(ids)).sort((a, b) => a - b).join(',');

  useEffect(() => {
    const missing = key
      .split(',')
      .filter(Boolean)
      .map(Number)
      .filter((id) => !(id in known) && !requested.current.has(id));
    if (missing.length === 0) return;
    missing.forEach((id) => requested.current.add(id));
    let active = true;
    Promise.allSettled(missing.map((id) => getProductFromBackend(id))).then((results) => {
      if (!active) return;
      const names: Record<number, string> = {};
      results.forEach((r, i) => {
        if (r.status === 'fulfilled' && typeof r.value?.name === 'string') names[missing[i]] = r.value.name;
        else requested.current.delete(missing[i]); // si riprova al prossimo cambio
      });
      if (Object.keys(names).length) setFetched((prev) => ({ ...prev, ...names }));
    });
    return () => {
      active = false;
    };
    // `known` cambia a ogni caricamento: conta solo l'insieme degli id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { ...fetched, ...known };
}
