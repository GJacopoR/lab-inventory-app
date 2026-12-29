/**
 * Repository for Supplier entity.
 * Backend-first: PostgreSQL is source of truth, IndexedDB is a read-only cache.
 * All write operations go through the REST API and update the local cache only on success.
 * The cache lives in the Dexie table `cache_suppliers` (upsert, never `clear()`, audit D05);
 * the legacy local table `suppliers` is never touched by this repository.
 */
import apiClient from '../api/client';
import { db } from './db';
import { fetchAllPages, replaceCacheSnapshot, upsertCache } from './cacheSync';
import type { SupplierDto, SupplierListItem } from '../models';

const API_BASE = '/suppliers';

/** Map backend SupplierResponse to frontend SupplierDto. */
function mapSupplier(data: any): SupplierDto {
  return {
    id: data.id,
    name: data.name,
    contact: data.contact ?? undefined,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

/** Map backend SupplierListItem to frontend SupplierListItem. */
export function mapSupplierListItem(data: any): SupplierListItem {
  return {
    id: data.id,
    name: data.name,
    contact: data.contact ?? undefined,
  };
}

/** Cache row = backend list shape. */
function toCacheRow(supplier: SupplierListItem): SupplierListItem {
  return { id: supplier.id, name: supplier.name, contact: supplier.contact };
}

/** Upsert a single supplier into the cache. */
async function cacheSupplier(supplier: SupplierListItem): Promise<void> {
  await upsertCache(db.cache_suppliers, [toCacheRow(supplier)]);
}

/**
 * List suppliers from backend and refresh the local cache (never `clear()`).
 * - default: one request (backend default 50), cache upsert only;
 * - `fetchAll`: every page (`limit` 100, the backend maximum) and the cache is aligned
 *   to the full backend list.
 */
export async function listSuppliersFromBackend(
  filter?: { fetchAll?: boolean; search?: string; order?: 'name'; skip?: number; limit?: number }
): Promise<SupplierListItem[]> {
  if (!filter?.fetchAll) {
    // Ricerca lato server (D31): search e limit solo se indicati, altrimenti come prima.
    const params: Record<string, string | number> = {};
    if (filter?.search) params.search = filter.search;
    if (filter?.order) params.order = filter.order;
    if (filter?.skip !== undefined) params.skip = filter.skip;
    if (filter?.limit !== undefined) params.limit = filter.limit;
    const response = await apiClient.get<SupplierListItem[]>(
      API_BASE,
      Object.keys(params).length ? { params } : undefined,
    );
    const items = response.data.map(mapSupplierListItem);
    await upsertCache(db.cache_suppliers, items.map(toCacheRow));
    return items;
  }
  const items = (await fetchAllPages<unknown>(API_BASE)).map(mapSupplierListItem);
  await replaceCacheSnapshot(db.cache_suppliers, items.map(toCacheRow));
  return items;
}

/** Get a single supplier from backend and update the local cache. */
export async function getSupplierFromBackend(id: number): Promise<SupplierDto> {
  const response = await apiClient.get<SupplierDto>(`${API_BASE}/${id}`);
  const supplier = mapSupplier(response.data);
  await cacheSupplier(supplier);
  return supplier;
}

/** Create a supplier via backend, then update the local cache. */
export async function createSupplierBackend(data: {
  name: string;
  contact?: string;
}): Promise<SupplierDto> {
  const response = await apiClient.post<SupplierDto>(API_BASE, data);
  const supplier = mapSupplier(response.data);
  await cacheSupplier(supplier);
  return supplier;
}

/** Update a supplier via backend, then update the local cache. Campi assenti = invariati, `null` = tolti. */
export async function updateSupplierBackend(
  id: number,
  data: { name?: string; contact?: string | null }
): Promise<SupplierDto> {
  const response = await apiClient.patch<SupplierDto>(`${API_BASE}/${id}`, data);
  const supplier = mapSupplier(response.data);
  await cacheSupplier(supplier);
  return supplier;
}

/** Delete a supplier via backend, then remove from local cache. */
export async function deleteSupplierBackend(id: number): Promise<void> {
  await apiClient.delete(`${API_BASE}/${id}`);
  await db.cache_suppliers.delete(id);
}

/** Read suppliers from the IndexedDB cache (read-only, no backend call). */
export async function listSuppliersFromCache(): Promise<SupplierListItem[]> {
  return db.cache_suppliers.orderBy('id').toArray();
}

/** Read a single supplier from the IndexedDB cache. */
export async function getSupplierFromCache(id: number): Promise<SupplierDto | undefined> {
  const row = await db.cache_suppliers.get(id);
  if (!row) return undefined;
  return { ...row };
}
