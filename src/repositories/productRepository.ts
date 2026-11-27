/**
 * Repository for Product entity.
 * Backend-first: PostgreSQL is source of truth, IndexedDB is read-through cache.
 * All write operations go through the REST API and update the local cache only on success.
 */
import apiClient from '../api/client';
import { db } from './db';
import type { ProductDto, ProductListItem, ProductFilter } from '../models';

const API_BASE = '/api/v1/products';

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
  };
}

/** Map backend ProductListItem to frontend ProductListItem. */
function mapProductListItem(data: any): ProductListItem {
  return {
    id: data.id,
    name: data.name,
    sku: data.sku ?? undefined,
    defaultUnit: data.default_unit,
    defaultSupplierId: data.default_supplier_id ?? undefined,
  };
}

/** Sync a single product from backend into IndexedDB cache. */
async function cacheProduct(product: ProductListItem): Promise<void> {
  await db.products.put({
    id: String(product.id),
    name: product.name,
    unit: product.defaultUnit,
    defaultSupplierId: product.defaultSupplierId?.toString() ?? undefined,
  });
}

/** Sync multiple products from backend into IndexedDB cache. */
async function cacheProducts(products: ProductListItem[]): Promise<void> {
  await db.transaction('rw', db.products, async () => {
    await db.products.clear();
    await db.products.bulkAdd(
      products.map((p) => ({
        id: String(p.id),
        name: p.name,
        unit: p.defaultUnit,
        defaultSupplierId: p.defaultSupplierId?.toString() ?? undefined,
      }))
    );
  });
}

/** List products from backend and refresh the local cache. */
export async function listProductsFromBackend(
  filter?: ProductFilter
): Promise<ProductListItem[]> {
  const params: Record<string, string | number> = {};
  if (filter?.search) params.search = filter.search;
  if (filter?.supplierId !== undefined) params.supplier_id = filter.supplierId;
  if (filter?.skip !== undefined) params.skip = filter.skip;
  if (filter?.limit !== undefined) params.limit = filter.limit;

  const response = await apiClient.get<ProductListItem[]>(API_BASE, { params });
  const items = response.data.map(mapProductListItem);
  await cacheProducts(items);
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

/** Update a product via backend, then update the local cache. */
export async function updateProductBackend(
  id: number,
  data: { name?: string; sku?: string; defaultUnit?: string; defaultSupplierId?: number }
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
  await db.products.delete(String(id));
}

/** Read products from IndexedDB cache (read-only, no backend call). */
export async function listProductsFromCache(): Promise<ProductListItem[]> {
  const rows = await db.products.toArray();
  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    defaultUnit: r.unit,
    defaultSupplierId: r.defaultSupplierId ? Number(r.defaultSupplierId) : undefined,
  }));
}

/** Read a single product from IndexedDB cache. */
export async function getProductFromCache(id: number): Promise<ProductDto | undefined> {
  const row = await db.products.get(String(id));
  if (!row) return undefined;
  return {
    id: Number(row.id),
    name: row.name,
    defaultUnit: rUnit(row),
    defaultSupplierId: row.defaultSupplierId ? Number(row.defaultSupplierId) : undefined,
  };
}

function rUnit(row: { unit?: string | null }): string {
  return row.unit ?? 'unit';
}
