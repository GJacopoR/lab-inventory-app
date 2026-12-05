/**
 * Repository for Movement entity.
 * Backend-first: PostgreSQL is source of truth, IndexedDB is read-through cache.
 * All write operations go through the REST API and update the local cache only on success.
 */
import apiClient from '../api/client';
import { db } from './db';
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
    created_at: data.createdAt,
    updated_at: data.updatedAt,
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
  };
}

/** Sync a single movement from backend into IndexedDB cache. */
async function cacheMovement(movement: MovementListItem & { created_at?: string }): Promise<void> {
  await db.movements.put({
    id: String(movement.id),
    productId: String(movement.product_id),
    supplierId: movement.supplier_id ? String(movement.supplier_id) : undefined,
    lotId: movement.lot_id ? String(movement.lot_id) : undefined,
    type: movement.type,
    quantity: movement.quantity,
    note: movement.note ?? '',
    createdAt: movement.created_at ?? '',
  } as any);
}

/** Sync multiple movements from backend into IndexedDB cache. */
async function cacheMovements(movements: MovementListItem[]): Promise<void> {
  await db.transaction('rw', db.movements, async () => {
    await db.movements.clear();
    await db.movements.bulkAdd(
      (movements as Array<MovementListItem & { created_at?: string }>).map((m) => ({
        id: String(m.id),
        productId: String(m.product_id),
        supplierId: m.supplier_id ? String(m.supplier_id) : undefined,
        lotId: m.lot_id ? String(m.lot_id) : undefined,
        type: m.type,
        quantity: m.quantity,
        note: m.note ?? '',
        createdAt: m.created_at ?? '',
      })) as any
    );
  });
}

/** List movements from backend and refresh the local cache. */
export async function listMovementsFromBackend(
  filter?: {
    search?: string;
    product_id?: number;
    supplier_id?: number;
    lot_id?: number;
    skip?: number;
    limit?: number;
  }
): Promise<MovementListItem[]> {
  const params: Record<string, string | number> = {};
  if (filter?.search) params.search = filter.search;
  if (filter?.product_id !== undefined) params.product_id = filter.product_id;
  if (filter?.supplier_id !== undefined) params.supplier_id = filter.supplier_id;
  if (filter?.lot_id !== undefined) params.lot_id = filter.lot_id;
  if (filter?.skip !== undefined) params.skip = filter.skip;
  if (filter?.limit !== undefined) params.limit = filter.limit;

  const response = await apiClient.get<MovementListItem[]>(API_BASE, { params });
  const items = response.data.map(mapMovementListItem);
  await cacheMovements(items);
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

/** Delete a movement via backend, then remove from local cache. */
export async function deleteMovementBackend(id: number): Promise<void> {
  await apiClient.delete(`${API_BASE}/${id}`);
  await db.movements.delete(String(id));
}

/** Read movements from IndexedDB cache (read-only, no backend call). */
export async function listMovementsFromCache(): Promise<MovementListItem[]> {
  const rows = await db.movements.toArray();
  return rows.map((r) => {
    const row = r as any;
    return ({
      id: Number(r.id),
      product_id: Number(r.productId),
      supplier_id: row.supplierId ? Number(row.supplierId) : undefined,
      lot_id: row.lotId ? Number(row.lotId) : undefined,
      type: r.type,
      quantity: r.quantity,
      note: row.note ?? undefined,
    }) as MovementListItem;
  });
}

/** Read a single movement from IndexedDB cache. */
export async function getMovementFromCache(id: number): Promise<MovementDto | undefined> {
  const row = await db.movements.get(String(id));
  if (!row) return undefined;
  const r = row as any;
  return {
    id: Number(row.id),
    product_id: Number(row.productId),
    supplier_id: r.supplierId ? Number(r.supplierId) : undefined,
    lot_id: r.lotId ? Number(r.lotId) : undefined,
    type: row.type,
    quantity: row.quantity,
    note: r.note ?? undefined,
    created_at: r.createdAt,
  };
}
