/**
 * Cache Dexie delle entità backend (audit D05, PR-5).
 *
 * PostgreSQL è l'unica fonte di verità; le tabelle `cache_*` sono una cache in sola lettura,
 * separata dalle tabelle legacy (`products`, `suppliers`, `lots`, `movements`, `documents`)
 * che restano intatte per la migrazione e il backup.
 *
 * Regole:
 * - mai `clear()`: le righe ricevute si scrivono con upsert (`bulkPut`);
 * - solo quando si è scaricata la lista **completa e senza filtri** (`replaceCacheSnapshot`)
 *   si tolgono le righe che il backend non ha più, così la cache coincide con il backend;
 * - le liste filtrate o di una sola pagina aggiornano soltanto le righe ricevute.
 */
import type { Table } from 'dexie';
import apiClient from '../api/client';

/** Limite massimo accettato dalle liste del backend (`limit` ≤ 100). */
export const BACKEND_PAGE_SIZE = 100;

/** Riga di cache: chiave primaria numerica = id del backend. */
export interface CachedRow {
  id: number;
}

/**
 * Scarica tutte le pagine di una lista del backend (`skip`/`limit`, ordinata per id lato server).
 * Si ferma alla prima pagina più corta di `pageSize`.
 */
export async function fetchAllPages<T>(
  path: string,
  params: Record<string, string | number> = {},
  pageSize: number = BACKEND_PAGE_SIZE,
): Promise<T[]> {
  const all: T[] = [];
  let skip = 0;
  for (;;) {
    const response = await apiClient.get<T[]>(path, { params: { ...params, skip, limit: pageSize } });
    const page = response.data;
    all.push(...page);
    if (page.length < pageSize) break;
    skip += pageSize;
  }
  return all;
}

/** Upsert delle righe ricevute; le altre righe della cache non vengono toccate. */
export async function upsertCache<R extends CachedRow>(table: Table<R, number>, rows: R[]): Promise<void> {
  if (rows.length === 0) return;
  await table.bulkPut(rows);
}

/**
 * Allinea la cache alla lista completa del backend: upsert delle righe ricevute e cancellazione
 * delle sole righe di cache il cui id non esiste più nel backend. Da usare solo con una lista
 * completa e senza filtri, altrimenti si cancellerebbero righe valide.
 */
export async function replaceCacheSnapshot<R extends CachedRow>(table: Table<R, number>, rows: R[]): Promise<void> {
  await table.db.transaction('rw', table, async () => {
    const keep = new Set(rows.map((r) => r.id));
    const cachedIds = (await table.toCollection().primaryKeys()) as number[];
    const stale = cachedIds.filter((id) => !keep.has(id));
    if (stale.length > 0) await table.bulkDelete(stale);
    if (rows.length > 0) await table.bulkPut(rows);
  });
}
