/**
 * Repository for Lot entity.
 * Backend-first: PostgreSQL is source of truth, IndexedDB is a read-only cache.
 * All write operations go through the REST API and update the local cache only on success.
 * The cache lives in the Dexie table `cache_lots` (upsert, never `clear()`, audit D05);
 * the legacy local table `lots` is never touched by this repository.
 */
import apiClient from '../api/client';
import { db } from './db';
import { fetchAllPages, replaceCacheSnapshot, upsertCache } from './cacheSync';
import type { LotDto, LotListItem, LotCreateInput } from '../models';

const API_BASE = '/lots';

/** Map backend LotResponse to frontend LotDto. */
function mapLot(data: any): LotDto {
  return {
    id: data.id,
    product_id: data.product_id,
    supplier_id: data.supplier_id ?? undefined,
    quantity: data.quantity,
    expiry_date: data.expiry_date ?? undefined,
    lot_number: data.lot_number,
    created_at: data.createdAt,
    updated_at: data.updatedAt,
  };
}

/** Map backend LotListItem to frontend LotListItem. */
function mapLotListItem(data: any): LotListItem {
  return {
    id: data.id,
    product_id: data.product_id,
    supplier_id: data.supplier_id ?? undefined,
    quantity: data.quantity,
    expiry_date: data.expiry_date ?? undefined,
    lot_number: data.lot_number,
    no_expiry: data.no_expiry ?? undefined,
    supplier_name: data.supplier_name ?? undefined,
  };
}

/** Cache row = backend list shape. */
function toCacheRow(lot: LotListItem): LotListItem {
  return {
    id: lot.id,
    product_id: lot.product_id,
    supplier_id: lot.supplier_id,
    quantity: lot.quantity,
    expiry_date: lot.expiry_date,
    lot_number: lot.lot_number,
  };
}

/** Upsert a single lot into the cache. */
async function cacheLot(lot: LotListItem): Promise<void> {
  await upsertCache(db.cache_lots, [toCacheRow(lot)]);
}

/**
 * List lots from backend and refresh the local cache (never `clear()`).
 * - default: one request with the given filters/`skip`/`limit` (backend default 50), cache upsert only;
 * - `fetchAll`: every page (`limit` 100, the backend maximum); without other filters the
 *   cache is aligned to the full backend list, with filters it is upserted only.
 */
export async function listLotsFromBackend(
  filter?: { search?: string; product_id?: number; supplier_id?: number; order?: 'newest'; usable?: boolean; skip?: number; limit?: number; fetchAll?: boolean }
): Promise<LotListItem[]> {
  const params: Record<string, string | number> = {};
  if (filter?.search) params.search = filter.search;
  if (filter?.product_id !== undefined) params.product_id = filter.product_id;
  if (filter?.supplier_id !== undefined) params.supplier_id = filter.supplier_id;
  if (filter?.order) params.order = filter.order;
  if (filter?.usable) params.usable = 'true'; // senza i lotti mai arrivati (D69)

  if (!filter?.fetchAll) {
    if (filter?.skip !== undefined) params.skip = filter.skip;
    if (filter?.limit !== undefined) params.limit = filter.limit;
    const response = await apiClient.get<LotListItem[]>(API_BASE, { params });
    const items = response.data.map(mapLotListItem);
    await upsertCache(db.cache_lots, items.map(toCacheRow));
    return items;
  }

  const items = (await fetchAllPages<unknown>(API_BASE, params)).map(mapLotListItem);
  if (Object.keys(params).length === 0) {
    await replaceCacheSnapshot(db.cache_lots, items.map(toCacheRow));
  } else {
    await upsertCache(db.cache_lots, items.map(toCacheRow));
  }
  return items;
}

/** Get a single lot from backend and update the local cache. */
export async function getLotFromBackend(id: number): Promise<LotDto> {
  const response = await apiClient.get<LotDto>(`${API_BASE}/${id}`);
  const lot = mapLot(response.data);
  await cacheLot({
    id: lot.id,
    product_id: lot.product_id,
    supplier_id: lot.supplier_id,
    quantity: lot.quantity,
    expiry_date: lot.expiry_date,
    lot_number: lot.lot_number,
  } as LotListItem);
  return lot;
}

/** Create a lot via backend, then update the local cache. */
export async function createLotBackend(data: LotCreateInput): Promise<LotDto> {
  const response = await apiClient.post<LotDto>(API_BASE, {
    product_id: data.product_id,
    supplier_id: data.supplier_id,
    quantity: data.quantity,
    expiry_date: data.expiry_date,
    lot_number: data.lot_number,
  });
  const lot = mapLot(response.data);
  await cacheLot({
    id: lot.id,
    product_id: lot.product_id,
    supplier_id: lot.supplier_id,
    quantity: lot.quantity,
    expiry_date: lot.expiry_date,
    lot_number: lot.lot_number,
  } as LotListItem);
  return lot;
}

/**
 * Update a lot via backend, then update the local cache. Campi assenti = invariati, `null` = tolto.
 * La data toglie "senza scadenza" e viceversa (D66): si invia solo la scelta nuova.
 */
export async function updateLotBackend(
  id: number,
  data: {
    product_id?: number;
    supplier_id?: number | null;
    quantity?: number;
    expiry_date?: string;
    no_expiry?: boolean;
    lot_number?: string;
  }
): Promise<LotDto> {
  const response = await apiClient.patch<LotDto>(`${API_BASE}/${id}`, {
    product_id: data.product_id,
    supplier_id: data.supplier_id,
    quantity: data.quantity,
    expiry_date: data.expiry_date,
    no_expiry: data.no_expiry,
    lot_number: data.lot_number,
  });
  const lot = mapLot(response.data);
  await cacheLot({
    id: lot.id,
    product_id: lot.product_id,
    supplier_id: lot.supplier_id,
    quantity: lot.quantity,
    expiry_date: lot.expiry_date,
    lot_number: lot.lot_number,
  } as LotListItem);
  return lot;
}

/** Delete a lot via backend, then remove from local cache. */
export async function deleteLotBackend(id: number): Promise<void> {
  await apiClient.delete(`${API_BASE}/${id}`);
  await db.cache_lots.delete(id);
}

/** Read lots from the IndexedDB cache (read-only, no backend call). */
export async function listLotsFromCache(): Promise<LotListItem[]> {
  return db.cache_lots.orderBy('id').toArray();
}

/** Read a single lot from the IndexedDB cache. */
export async function getLotFromCache(id: number): Promise<LotDto | undefined> {
  const row = await db.cache_lots.get(id);
  if (!row) return undefined;
  return { ...row };
}
