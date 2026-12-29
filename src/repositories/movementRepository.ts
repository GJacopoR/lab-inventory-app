/**
 * Repository for Movement entity.
 * Backend-first: PostgreSQL is source of truth, IndexedDB is a read-only cache.
 * All write operations go through the REST API and update the local cache only on success.
 * The cache lives in the Dexie table `cache_movements` (upsert, never `clear()`, audit D05);
 * the legacy local table `movements` is never touched by this repository.
 */
import apiClient from '../api/client';
import { db } from './db';
import { fetchAllPages, replaceCacheSnapshot, upsertCache } from './cacheSync';
import type { MovementDto, MovementListItem, MovementCreateInput } from '../models';

const API_BASE = '/movements';

/** Map backend MovementResponse to frontend MovementDto. */
function mapMovement(data: any): MovementDto {
  return {
    id: data.id,
    product_id: data.product_id,
    supplier_id: data.supplier_id ?? undefined,
    lot_id: data.lot_id ?? undefined,
    type: data.type,
    quantity: data.quantity,
    note: data.note ?? undefined,
    created_at: data.created_at,
    updated_at: data.updated_at,
  };
}

/** Map backend MovementListItem to frontend MovementListItem. */
function mapMovementListItem(data: any): MovementListItem {
  return {
    id: data.id,
    product_id: data.product_id,
    supplier_id: data.supplier_id ?? undefined,
    lot_id: data.lot_id ?? undefined,
    type: data.type,
    quantity: data.quantity,
    note: data.note ?? undefined,
    created_at: data.created_at,
    product_name: data.product_name,
    product_unit: data.product_unit,
    lot_number: data.lot_number ?? undefined,
    supplier_name: data.supplier_name ?? undefined,
    created_by_name: data.created_by_name ?? undefined,
    voided_at: data.voided_at ?? undefined,
    voided_by_name: data.voided_by_name ?? undefined,
    void_reason: data.void_reason ?? undefined,
  };
}

/** Cache row = the movement itself, without the names joined by the backend list. */
function toCacheRow(movement: MovementListItem): MovementListItem {
  return {
    id: movement.id,
    product_id: movement.product_id,
    supplier_id: movement.supplier_id,
    lot_id: movement.lot_id,
    type: movement.type,
    quantity: movement.quantity,
    note: movement.note,
    created_at: movement.created_at,
    voided_at: movement.voided_at,
    void_reason: movement.void_reason,
  };
}

/** Upsert a single movement into the cache. */
async function cacheMovement(movement: MovementListItem): Promise<void> {
  await upsertCache(db.cache_movements, [toCacheRow(movement)]);
}

/**
 * List movements from backend, newest first, and refresh the local cache (never `clear()`).
 * - default: one request with the given filters/`skip`/`limit` (backend default 50), cache upsert only;
 *   `before_id` (id of the last row received) reads the next page without repeated rows (D52);
 * - `fetchAll`: every page (`limit` 100, the backend maximum); without other filters the
 *   cache is aligned to the full backend list, with filters it is upserted only.
 */
export async function listMovementsFromBackend(
  filter?: {
    search?: string;
    product_id?: number;
    supplier_id?: number;
    lot_id?: number;
    skip?: number;
    limit?: number;
    before_id?: number;
    fetchAll?: boolean;
  }
): Promise<MovementListItem[]> {
  const params: Record<string, string | number> = {};
  if (filter?.search) params.search = filter.search;
  if (filter?.product_id !== undefined) params.product_id = filter.product_id;
  if (filter?.supplier_id !== undefined) params.supplier_id = filter.supplier_id;
  if (filter?.lot_id !== undefined) params.lot_id = filter.lot_id;

  if (!filter?.fetchAll) {
    if (filter?.skip !== undefined) params.skip = filter.skip;
    if (filter?.limit !== undefined) params.limit = filter.limit;
    if (filter?.before_id !== undefined) params.before_id = filter.before_id;
    const response = await apiClient.get<MovementListItem[]>(API_BASE, { params });
    const items = response.data.map(mapMovementListItem);
    await upsertCache(db.cache_movements, items.map(toCacheRow));
    return items;
  }

  const items = (await fetchAllPages<unknown>(API_BASE, params)).map(mapMovementListItem);
  if (Object.keys(params).length === 0) {
    await replaceCacheSnapshot(db.cache_movements, items.map(toCacheRow));
  } else {
    await upsertCache(db.cache_movements, items.map(toCacheRow));
  }
  return items;
}

/** Derived stock row returned by GET /movements/stock (IN − OUT per product/lot). */
export interface StockRow {
  product_id: number;
  lot_id: number | null;
  quantity: number;
  movements_count: number;
  last_movement_at: string | null;
}

/**
 * Derived stock from the backend ledger (read-only, not cached).
 * Goes through apiClient so the access token and the refresh-on-401 flow apply.
 */
export async function getStockFromBackend(filter?: {
  product_id?: number;
  lot_id?: number;
}): Promise<StockRow[]> {
  const params: Record<string, number> = {};
  if (filter?.product_id !== undefined) params.product_id = filter.product_id;
  if (filter?.lot_id !== undefined) params.lot_id = filter.lot_id;
  const response = await apiClient.get<StockRow[]>(`${API_BASE}/stock`, { params });
  return response.data;
}

/** Get a single movement from backend and update the local cache. */
export async function getMovementFromBackend(id: number): Promise<MovementDto> {
  const response = await apiClient.get<MovementDto>(`${API_BASE}/${id}`);
  const movement = mapMovement(response.data);
  await cacheMovement({
    id: movement.id,
    product_id: movement.product_id,
    supplier_id: movement.supplier_id,
    lot_id: movement.lot_id,
    type: movement.type,
    quantity: movement.quantity,
    note: movement.note,
    created_at: movement.created_at,
  } as MovementListItem);
  return movement;
}

/** Create a movement via backend, then update the local cache. */
export async function createMovementBackend(data: MovementCreateInput): Promise<MovementDto> {
  const response = await apiClient.post<MovementDto>(API_BASE, {
    product_id: data.product_id,
    supplier_id: data.supplier_id,
    lot_id: data.lot_id,
    type: data.type,
    quantity: data.quantity,
    unit: data.unit,
    note: data.note,
  });
  const movement = mapMovement(response.data);
  await cacheMovement({
    id: movement.id,
    product_id: movement.product_id,
    supplier_id: movement.supplier_id,
    lot_id: movement.lot_id,
    type: movement.type,
    quantity: movement.quantity,
    note: movement.note,
    created_at: movement.created_at,
  } as MovementListItem);
  return movement;
}

/** Update a movement via backend, then update the local cache. */
export async function updateMovementBackend(
  id: number,
  data: {
    product_id?: number;
    supplier_id?: number;
    lot_id?: number;
    type?: string;
    quantity?: number;
    note?: string;
  }
): Promise<MovementDto> {
  const response = await apiClient.patch<MovementDto>(`${API_BASE}/${id}`, {
    product_id: data.product_id,
    supplier_id: data.supplier_id,
    lot_id: data.lot_id,
    type: data.type,
    quantity: data.quantity,
    note: data.note,
  });
  const movement = mapMovement(response.data);
  await cacheMovement({
    id: movement.id,
    product_id: movement.product_id,
    supplier_id: movement.supplier_id,
    lot_id: movement.lot_id,
    type: movement.type,
    quantity: movement.quantity,
    note: movement.note,
    created_at: movement.created_at,
  } as MovementListItem);
  return movement;
}

/** Void a movement via backend (it stays in the list, D67), then update the local cache. Returns who, when and why. */
export async function voidMovementBackend(
  id: number,
  reason: string,
): Promise<Pick<MovementListItem, 'voided_at' | 'voided_by_name' | 'void_reason'>> {
  const response = await apiClient.post(`${API_BASE}/${id}/void`, { reason });
  const movement = mapMovementListItem(response.data);
  await cacheMovement(movement);
  return { voided_at: movement.voided_at, voided_by_name: movement.voided_by_name, void_reason: movement.void_reason };
}

/** Read movements from the IndexedDB cache (read-only, no backend call). */
export async function listMovementsFromCache(): Promise<MovementListItem[]> {
  return db.cache_movements.orderBy('id').toArray();
}

/** Read a single movement from the IndexedDB cache. */
export async function getMovementFromCache(id: number): Promise<MovementDto | undefined> {
  const row = await db.cache_movements.get(id);
  if (!row) return undefined;
  return { ...row };
}
