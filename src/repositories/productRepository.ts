/**
 * Repository for Product entity.
 * Backend-first: PostgreSQL is source of truth, IndexedDB is a read-only cache.
 * All write operations go through the REST API and update the local cache only on success.
 * The cache lives in the Dexie table `cache_products` (upsert, never `clear()`, audit D05);
 * the legacy local table `products` is never touched by this repository.
 */
import apiClient from '../api/client';
import { db } from './db';
import { fetchAllPages, replaceCacheSnapshot, upsertCache } from './cacheSync';
import type { ProductDto, ProductListItem, ProductFilter } from '../models';

const API_BASE = '/products';

/** Map backend ProductResponse to frontend ProductDto. */
function mapProduct(data: any): ProductDto {
  return {
    id: data.id,
    name: data.name,
    sku: data.sku ?? undefined,
    defaultUnit: data.default_unit,
    defaultSupplierId: data.default_supplier_id ?? undefined,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    allergens: data.allergens ?? undefined,
    mayContain: data.may_contain ?? undefined,
    allergensVerifiedAt: data.allergens_verified_at ?? undefined,
    unitLocked: data.unit_locked ?? undefined,
  };
}

/** Map backend ProductListItem to frontend ProductListItem. */
export function mapProductListItem(data: any): ProductListItem {
  return {
    id: data.id,
    name: data.name,
    sku: data.sku ?? undefined,
    defaultUnit: data.default_unit,
    defaultSupplierId: data.default_supplier_id ?? undefined,
    defaultSupplierName: data.default_supplier_name ?? undefined,
    allergens: data.allergens ?? undefined,
    mayContain: data.may_contain ?? undefined,
    allergensVerifiedAt: data.allergens_verified_at ?? undefined,
  };
}

/** Cache row = backend list shape (id, name, sku, defaultUnit, defaultSupplierId). */
function toCacheRow(product: ProductListItem): ProductListItem {
  return {
    id: product.id,
    name: product.name,
    sku: product.sku,
    defaultUnit: product.defaultUnit,
    defaultSupplierId: product.defaultSupplierId,
  };
}

/** Upsert a single product into the cache. */
async function cacheProduct(product: ProductListItem): Promise<void> {
  await upsertCache(db.cache_products, [toCacheRow(product)]);
}

/**
 * List products from backend and refresh the local cache (never `clear()`).
 * - default: one request with the given filters/`skip`/`limit` (backend default 50), cache upsert only;
 * - `fetchAll`: every page (`limit` 100, the backend maximum); without other filters the
 *   cache is aligned to the full backend list, with filters it is upserted only.
 */
export async function listProductsFromBackend(
  filter?: ProductFilter & { fetchAll?: boolean }
): Promise<ProductListItem[]> {
  const params: Record<string, string | number> = {};
  if (filter?.search) params.search = filter.search;
  if (filter?.supplierId !== undefined) params.supplier_id = filter.supplierId;
  if (filter?.order) params.order = filter.order;
  if (filter?.allergensUnverified) params.allergens_unverified = 'true';

  if (!filter?.fetchAll) {
    if (filter?.skip !== undefined) params.skip = filter.skip;
    if (filter?.limit !== undefined) params.limit = filter.limit;
    const response = await apiClient.get<ProductListItem[]>(API_BASE, { params });
    const items = response.data.map(mapProductListItem);
    await upsertCache(db.cache_products, items.map(toCacheRow));
    return items;
  }

  const items = (await fetchAllPages<unknown>(API_BASE, params)).map(mapProductListItem);
  if (Object.keys(params).length === 0) {
    await replaceCacheSnapshot(db.cache_products, items.map(toCacheRow));
  } else {
    await upsertCache(db.cache_products, items.map(toCacheRow));
  }
  return items;
}

/** Get a single product from backend and update the local cache. */
export async function getProductFromBackend(id: number): Promise<ProductDto> {
  const response = await apiClient.get<ProductDto>(`${API_BASE}/${id}`);
  const product = mapProduct(response.data);
  await cacheProduct(product);
  return product;
}

/** Create a product via backend, then update the local cache. */
export async function createProductBackend(data: {
  name: string;
  sku?: string;
  defaultUnit: string;
  defaultSupplierId?: number;
}): Promise<ProductDto> {
  const response = await apiClient.post<ProductDto>(API_BASE, {
    name: data.name,
    sku: data.sku,
    default_unit: data.defaultUnit,
    default_supplier_id: data.defaultSupplierId,
  });
  const product = mapProduct(response.data);
  await cacheProduct(product);
  return product;
}

/** Update a product via backend, then update the local cache. Campi assenti = invariati, `null` = tolti. */
export async function updateProductBackend(
  id: number,
  data: { name?: string; sku?: string | null; defaultUnit?: string; defaultSupplierId?: number | null }
): Promise<ProductDto> {
  const response = await apiClient.patch<ProductDto>(`${API_BASE}/${id}`, {
    name: data.name,
    sku: data.sku,
    default_unit: data.defaultUnit,
    default_supplier_id: data.defaultSupplierId,
  });
  const product = mapProduct(response.data);
  await cacheProduct(product);
  return product;
}

/** Delete a product via backend, then remove from local cache. */
export async function deleteProductBackend(id: number): Promise<void> {
  await apiClient.delete(`${API_BASE}/${id}`);
  await db.cache_products.delete(id);
}

/** Read products from the IndexedDB cache (read-only, no backend call). */
export async function listProductsFromCache(): Promise<ProductListItem[]> {
  return db.cache_products.orderBy('id').toArray();
}

/** Read a single product from the IndexedDB cache. */
export async function getProductFromCache(id: number): Promise<ProductDto | undefined> {
  const row = await db.cache_products.get(id);
  if (!row) return undefined;
  return { ...row };
}
