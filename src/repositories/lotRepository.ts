/**
 * Repository for Lot entity.
 * Backend-first: PostgreSQL is source of truth, IndexedDB is read-through cache.
 * All write operations go through the REST API and update the local cache only on success.
 * Legacy lots in IndexedDB are never modified by this repository.
 */
import apiClient from '../api/client';
import { db } from './db';
import type { LotDto, LotListItem, LotCreateInput } from '../models';

const API_BASE = '/api/v1/lots';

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
  };
}

/** Sync a single lot from backend into IndexedDB cache. */
async function cacheLot(lot: LotListItem & { created_at?: string }): Promise<void> {
  await db.lots.put({
    id: String(lot.id),
    productId: String(lot.product_id),
    supplierId: lot.supplier_id ? String(lot.supplier_id) : undefined,
    quantity: lot.quantity,
    expiryDate: lot.expiry_date ?? '',
    lotNumber: lot.lot_number,
    createdAt: lot.created_at ?? '',
  } as any);
}

/** Sync multiple lots from backend into IndexedDB cache. */
async function cacheLots(lots: LotListItem[]): Promise<void> {
  await db.transaction('rw', db.lots, async () => {
    await db.lots.clear();
    await db.lots.bulkAdd(
      (lots as Array<LotListItem & { created_at?: string }>).map((l) => ({
        id: String(l.id),
        productId: String(l.product_id),
        supplierId: l.supplier_id ? String(l.supplier_id) : undefined,
        quantity: l.quantity,
        expiryDate: l.expiry_date ?? '',
        lotNumber: l.lot_number,
        createdAt: l.created_at ?? '',
      })) as any
    );
  });
}

/** List lots from backend and refresh the local cache. */
export async function listLotsFromBackend(
  filter?: { search?: string; product_id?: number; supplier_id?: number; skip?: number; limit?: number }
): Promise<LotListItem[]> {
  const params: Record<string, string | number> = {};
  if (filter?.search) params.search = filter.search;
  if (filter?.product_id !== undefined) params.product_id = filter.product_id;
  if (filter?.supplier_id !== undefined) params.supplier_id = filter.supplier_id;
  if (filter?.skip !== undefined) params.skip = filter.skip;
  if (filter?.limit !== undefined) params.limit = filter.limit;

  const response = await apiClient.get<LotListItem[]>(API_BASE, { params });
  const items = response.data.map(mapLotListItem);
  await cacheLots(items);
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

/** Update a lot via backend, then update the local cache. */
export async function updateLotBackend(
  id: number,
  data: {
    product_id?: number;
    supplier_id?: number;
    quantity?: number;
    expiry_date?: string;
    lot_number?: string;
  }
): Promise<LotDto> {
  const response = await apiClient.patch<LotDto>(`${API_BASE}/${id}`, {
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

/** Delete a lot via backend, then remove from local cache. */
export async function deleteLotBackend(id: number): Promise<void> {
  await apiClient.delete(`${API_BASE}/${id}`);
  await db.lots.delete(String(id));
}

/** Read lots from IndexedDB cache (read-only, no backend call). */
export async function listLotsFromCache(): Promise<LotListItem[]> {
  const rows = await db.lots.toArray();
  return rows.map((r) => ({
    id: Number(r.id),
    product_id: Number(r.productId),
    supplier_id: r.supplierId ? Number(r.supplierId) : undefined,
    quantity: r.quantity,
    expiry_date: r.expiryDate ?? undefined,
    lot_number: r.lotNumber,
  }));
}

/** Read a single lot from IndexedDB cache. */
export async function getLotFromCache(id: number): Promise<LotDto | undefined> {
  const row = await db.lots.get(String(id));
  if (!row) return undefined;
  return {
    id: Number(row.id),
    product_id: Number(row.productId),
    supplier_id: row.supplierId ? Number(row.supplierId) : undefined,
    quantity: row.quantity,
    expiry_date: row.expiryDate ?? undefined,
    lot_number: row.lotNumber,
    created_at: row.createdAt,
  };
}
