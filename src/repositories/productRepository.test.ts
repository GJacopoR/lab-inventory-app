import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock API client
vi.mock('../api/client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    patch: vi.fn(),
  },
}));

// Finto Dexie in memoria (jsdom non ha IndexedDB): cache_products separata dalla tabella legacy.
vi.mock('./db', async () => {
  const { createFakeDb } = await import('../test/fakeDexie');
  return { db: createFakeDb(['cache_products', 'products', 'cache_suppliers', 'suppliers']) };
});

import apiClient from '../api/client';
import { db } from './db';
import { resetFakeDb, type FakeDb, type FakeTable } from '../test/fakeDexie';
import {
  listProductsFromBackend,
  createProductBackend,
  deleteProductBackend,
  listProductsFromCache,
  getProductFromCache,
} from './productRepository';
import { listSuppliersFromBackend, listSuppliersFromCache } from './supplierRepository';

const mockGet = vi.mocked(apiClient.get);
const mockPost = vi.mocked(apiClient.post);
const mockDelete = vi.mocked(apiClient.delete);
const fakeDb = db as unknown as FakeDb;
const cache = fakeDb.cache_products as FakeTable;
const legacy = fakeDb.products as FakeTable;
const supplierCache = fakeDb.cache_suppliers as FakeTable;
const supplierLegacy = fakeDb.suppliers as FakeTable;

/** Riga come la restituisce il backend (snake_case). */
const backendProduct = (id: number, name = `Prodotto ${id}`) => ({
  id,
  name,
  sku: null,
  default_unit: 'kg',
  default_supplier_id: 3,
});
const legacyProduct = { id: 'legacy-uuid-1', name: 'Prodotto locale', unit: 'kg', defaultSupplierId: 'legacy-s1' };
const legacySupplier = { id: 'legacy-s1', name: 'Fornitore locale', contact: 'tel' };

beforeEach(() => {
  vi.clearAllMocks();
  resetFakeDb(fakeDb);
});

describe('productRepository', () => {
  it('listProductsFromBackend chiama GET /products senza doppio prefisso API', async () => {
    mockGet.mockResolvedValue({ data: [backendProduct(1, 'Branzino fresco'), backendProduct(2, 'Olio Extravergine')] } as any);

    const result = await listProductsFromBackend();

    expect(mockGet).toHaveBeenCalledWith('/products', { params: {} });
    expect(result.map((p) => p.name)).toEqual(['Branzino fresco', 'Olio Extravergine']);
    expect(result[0].defaultUnit).toBe('kg');
    expect(result[0].defaultSupplierId).toBe(3);
  });

  it('listProductsFromBackend passa i filtri come query params', async () => {
    mockGet.mockResolvedValue({ data: [backendProduct(1)] } as any);

    await listProductsFromBackend({ search: 'branzino', supplierId: 5, skip: 0, limit: 10 });

    expect(mockGet).toHaveBeenCalledWith('/products', {
      params: { search: 'branzino', supplier_id: 5, skip: 0, limit: 10 },
    });
  });

  it('la cache usa la forma del backend e si legge da cache_products', async () => {
    mockGet.mockResolvedValue({ data: [backendProduct(2), backendProduct(1)] } as any);
    legacy.seed([legacyProduct]);

    await listProductsFromBackend();

    expect((await listProductsFromCache()).map((p) => p.id)).toEqual([1, 2]);
    expect((await getProductFromCache(2))?.defaultUnit).toBe('kg');
  });

  it('create e delete aggiornano solo cache_products', async () => {
    legacy.seed([legacyProduct]);
    mockPost.mockResolvedValue({ data: backendProduct(7) } as any);
    mockDelete.mockResolvedValue({} as any);

    await createProductBackend({ name: 'Prodotto 7', defaultUnit: 'kg' });
    expect(cache.rows.has(7)).toBe(true);

    await deleteProductBackend(7);
    expect(cache.rows.has(7)).toBe(false);
    expect(legacy.rows.size).toBe(1);
    expect(legacy.put).not.toHaveBeenCalled();
    expect(legacy.delete).not.toHaveBeenCalled();
  });
});

describe('Catalogo (D68)', () => {
  it('ordine per nome e filtro degli allergeni; nome del fornitore e allergeni non finiscono nella cache', async () => {
    const row = { ...backendProduct(1), default_supplier_name: 'Molino Rossi', allergens: ['milk'], may_contain: ['nuts'], allergens_verified_at: '2026-12-20T10:00:00Z' };
    mockGet.mockResolvedValue({ data: [row] } as any);

    const [listed] = await listProductsFromBackend({ order: 'name', allergensUnverified: true, skip: 50, limit: 50 });

    expect(mockGet).toHaveBeenCalledWith('/products', { params: { order: 'name', allergens_unverified: 'true', skip: 50, limit: 50 } });
    expect(listed).toMatchObject({ defaultSupplierName: 'Molino Rossi', allergens: ['milk'], mayContain: ['nuts'], allergensVerifiedAt: '2026-12-20T10:00:00Z' });
    expect(Object.keys(cache.rows.get(1)!).sort()).toEqual(['defaultSupplierId', 'defaultUnit', 'id', 'name']);
  });
});

describe('cache safety for products and suppliers (audit D05)', () => {
  it('le liste complete (fetchAll) non toccano le tabelle legacy products e suppliers', async () => {
    legacy.seed([legacyProduct]);
    supplierLegacy.seed([legacySupplier]);
    mockGet.mockImplementation(async (url: string) => {
      if (url === '/products') return { data: [backendProduct(1)] } as any;
      return { data: [{ id: 3, name: 'Fornitore backend', contact: null }] } as any;
    });

    await listProductsFromBackend({ fetchAll: true });
    await listSuppliersFromBackend({ fetchAll: true });

    expect(legacy.rows.get('legacy-uuid-1')).toEqual(legacyProduct);
    expect(supplierLegacy.rows.get('legacy-s1')).toEqual(legacySupplier);
    expect(legacy.clear).not.toHaveBeenCalled();
    expect(supplierLegacy.clear).not.toHaveBeenCalled();
    expect(cache.clear).not.toHaveBeenCalled();
    expect(supplierCache.clear).not.toHaveBeenCalled();
    expect(cache.rows.size).toBe(1);
    expect((await listSuppliersFromCache()).map((s) => s.name)).toEqual(['Fornitore backend']);
  });

  it('anche la lista di default (una richiesta, come nella pagina Movimenti) non tocca le tabelle legacy', async () => {
    legacy.seed([legacyProduct]);
    supplierLegacy.seed([legacySupplier]);
    mockGet.mockImplementation(async (url: string) => {
      if (url === '/products') return { data: [backendProduct(1)] } as any;
      return { data: [{ id: 3, name: 'Fornitore backend', contact: null }] } as any;
    });

    await listProductsFromBackend();
    await listSuppliersFromBackend();

    expect(legacy.rows.get('legacy-uuid-1')).toEqual(legacyProduct);
    expect(supplierLegacy.rows.get('legacy-s1')).toEqual(legacySupplier);
    expect(legacy.clear).not.toHaveBeenCalled();
    expect(supplierLegacy.clear).not.toHaveBeenCalled();
    expect(cache.rows.has(1)).toBe(true);
    expect(supplierCache.rows.has(3)).toBe(true);
  });

  it('cache = totale backend anche oltre la prima pagina (limit 100)', async () => {
    const all = Array.from({ length: 150 }, (_, i) => backendProduct(i + 1));
    mockGet.mockImplementation(async (_url: string, cfg?: any) => {
      const { skip, limit } = cfg.params;
      return { data: all.slice(skip, skip + limit) } as any;
    });

    const items = await listProductsFromBackend({ fetchAll: true });

    expect(items).toHaveLength(150);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(cache.rows.size).toBe(150);
  });

  it('fetchAll senza filtri toglie dalla cache i prodotti cancellati nel backend', async () => {
    cache.seed([
      { id: 1, name: 'a', defaultUnit: 'kg' },
      { id: 2, name: 'b', defaultUnit: 'kg' },
    ]);
    mockGet.mockResolvedValue({ data: [backendProduct(2)] } as any);

    await listProductsFromBackend({ fetchAll: true });

    expect([...cache.rows.keys()]).toEqual([2]);
  });

  it('fetchAll con ricerca aggiorna solo le righe trovate', async () => {
    cache.seed([{ id: 1, name: 'a', defaultUnit: 'kg' }]);
    mockGet.mockResolvedValue({ data: [backendProduct(2)] } as any);

    await listProductsFromBackend({ search: 'b', fetchAll: true });

    expect([...cache.rows.keys()].sort()).toEqual([1, 2]);
  });
});
