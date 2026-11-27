/**
 * Repository for Supplier entity.
 * Backend-first: PostgreSQL is source of truth, IndexedDB is read-through cache.
 * All write operations go through the REST API and update the local cache only on success.
 */
import apiClient from '../api/client';
import { db } from './db';
import type { SupplierDto, SupplierListItem } from '../models';

const API_BASE = '/api/v1/suppliers';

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
function mapSupplierListItem(data: any): SupplierListItem {
  return {
    id: data.id,
    name: data.name,
    contact: data.contact ?? undefined,
  };
}

/** Sync a single supplier from backend into IndexedDB cache. */
async function cacheSupplier(supplier: SupplierListItem): Promise<void> {
  await db.suppliers.put({
    id: String(supplier.id),
    name: supplier.name,
    contact: supplier.contact ?? undefined,
  });
}

/** Sync multiple suppliers from backend into IndexedDB cache. */
async function cacheSuppliers(suppliers: SupplierListItem[]): Promise<void> {
  await db.transaction('rw', db.suppliers, async () => {
    await db.suppliers.clear();
    await db.suppliers.bulkAdd(
      suppliers.map((s) => ({
        id: String(s.id),
        name: s.name,
        contact: s.contact ?? undefined,
      }))
    );
  });
}

/** List suppliers from backend and refresh the local cache. */
export async function listSuppliersFromBackend(): Promise<SupplierListItem[]> {
  const response = await apiClient.get<SupplierListItem[]>(API_BASE);
  const items = response.data.map(mapSupplierListItem);
  await cacheSuppliers(items);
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

/** Update a supplier via backend, then update the local cache. */
export async function updateSupplierBackend(
  id: number,
  data: { name?: string; contact?: string }
): Promise<SupplierDto> {
  const response = await apiClient.patch<SupplierDto>(`${API_BASE}/${id}`, data);
  const supplier = mapSupplier(response.data);
  await cacheSupplier(supplier);
  return supplier;
}

/** Delete a supplier via backend, then remove from local cache. */
export async function deleteSupplierBackend(id: number): Promise<void> {
  await apiClient.delete(`${API_BASE}/${id}`);
  await db.suppliers.delete(String(id));
}

/** Read suppliers from IndexedDB cache (read-only, no backend call). */
export async function listSuppliersFromCache(): Promise<SupplierListItem[]> {
  const rows = await db.suppliers.toArray();
  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    contact: r.contact ?? undefined,
  }));
}

/** Read a single supplier from IndexedDB cache. */
export async function getSupplierFromCache(id: number): Promise<SupplierDto | undefined> {
  const row = await db.suppliers.get(String(id));
  if (!row) return undefined;
  return {
    id: Number(row.id),
    name: row.name,
    contact: row.contact ?? undefined,
  };
}
