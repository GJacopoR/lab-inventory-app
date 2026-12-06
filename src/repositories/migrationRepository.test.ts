import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { runMigration, getLastMigrationReport, clearMigrationReport, type MigrationReport } from './migrationRepository';

import type { ProductListItem } from '../models';

// Mock di localStorage (non disponibile in jsdom senza --localstorage-file).
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => { store[key] = value; }),
    removeItem: vi.fn((key: string) => { delete store[key]; }),
    clear: vi.fn(() => { store = {}; }),
  };
})();
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, writable: true });

// Mock del modulo API e del DB Dexie (sola lettura, mai scrittura).
vi.mock('../api/client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));
vi.mock('./db', () => ({
  db: {
    suppliers: { toArray: vi.fn() },
    products: { toArray: vi.fn() },
  },
}));

import apiClient from '../api/client';
import { db } from './db';

const mockGet = vi.mocked(apiClient.get);
const mockPost = vi.mocked(apiClient.post);
const mockSuppliersToArray = vi.mocked(db.suppliers.toArray);
const mockProductsToArray = vi.mocked(db.products.toArray);

const supplier1 = { id: 's1', name: 'Fornitore A', contact: 'tel A' };
const supplier2 = { id: 's2', name: 'Fornitore B', contact: 'tel B' };
const product1 = { id: 'p1', name: 'Prodotto X', unit: 'kg', defaultSupplierId: 's1' };
const product2 = { id: 'p2', name: 'Prodotto Y', unit: 'pz', defaultSupplierId: 's2' };

const backendSupplier = (id: number, name: string) => ({ id, name, contact: null });
// Risposta reale del backend: snake_case (ProductListItem di FastAPI). Il mock precedente
// restituiva camelCase e nascondeva il bug D15 (prodotti duplicati a ogni esecuzione).
const backendProduct = (id: number, name: string, defaultUnit: string, defaultSupplierId?: number, sku?: string) => ({
  id,
  name,
  sku: sku ?? null,
  default_unit: defaultUnit,
  default_supplier_id: defaultSupplierId ?? null,
});

let backendSuppliersData: Array<{ id: number; name: string }> = [];
let backendProductsData: ProductListItem[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  localStorageMock.clear();
  backendSuppliersData = [];
  backendProductsData = [];
  mockGet.mockImplementation(async (url: string) => {
    if (url.includes('/suppliers')) {
      return { data: backendSuppliersData.map((s) => backendSupplier(s.id, s.name)) } as any;
    }
    if (url.includes('/products')) {
      return {
        data: backendProductsData.map((p) => backendProduct(p.id, p.name, p.defaultUnit, p.defaultSupplierId, p.sku)),
      } as any;
    }
    return { data: [] } as any;
  });
  mockPost.mockImplementation(async (url: string, body: any) => {
    if (url.includes('/suppliers')) {
      const id = backendSuppliersData.length + 1;
      backendSuppliersData.push({ id, name: body.name });
      return {} as any;
    }
    if (url.includes('/products')) {
      const id = backendProductsData.length + 1;
      backendProductsData.push({
        id,
        name: body.name,
        sku: body.sku,
        defaultUnit: body.default_unit,
        defaultSupplierId: body.default_supplier_id,
      });
      return {} as any;
    }
    return {} as any;
  });
});

afterEach(() => {
  localStorageMock.clear();
});

describe('runMigration', () => {
  it('creates new suppliers and products when backend is empty', async () => {
    mockSuppliersToArray.mockResolvedValue([supplier1, supplier2]);
    mockProductsToArray.mockResolvedValue([product1, product2]);

    const report = await runMigration();

    expect(report.suppliersExamined).toBe(2);
    expect(report.productsExamined).toBe(2);
    expect(report.suppliersCreated).toBe(2);
    expect(report.productsCreated).toBe(2);
    expect(report.suppliersAlreadyPresent).toBe(0);
    expect(report.productsAlreadyPresent).toBe(0);
    expect(report.conflicts).toEqual([]);
    expect(report.errors).toEqual([]);
    expect(mockPost).toHaveBeenCalledTimes(4);
  });

  it('is idempotent: re-running marks everything as already present', async () => {
    // Backend già popolato con gli stessi record (simula esecuzione precedente).
    backendSuppliersData = [{ id: 1, name: 'Fornitore A' }];
    backendProductsData = [{ id: 10, name: 'Prodotto X', defaultUnit: 'kg', defaultSupplierId: 1 }];
    mockSuppliersToArray.mockResolvedValue([supplier1]);
    mockProductsToArray.mockResolvedValue([product1]);

    const report = await runMigration();

    expect(report.suppliersCreated).toBe(0);
    expect(report.suppliersAlreadyPresent).toBe(1);
    expect(report.productsCreated).toBe(0);
    expect(report.productsAlreadyPresent).toBe(1);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('reports conflict when a supplier has multiple backend matches', async () => {
    mockSuppliersToArray.mockResolvedValue([supplier1]);
    mockProductsToArray.mockResolvedValue([]);
    backendSuppliersData = [{ id: 1, name: 'Fornitore A' }, { id: 2, name: 'fornitore a' }];

    const report = await runMigration();

    expect(report.suppliersCreated).toBe(0);
    expect(report.conflicts).toHaveLength(1);
    expect(report.conflicts[0].entity).toBe('supplier');
    expect(report.conflicts[0].name).toBe('Fornitore A');
  });

  it('creates the missing supplier and then the product that references it', async () => {
    mockSuppliersToArray.mockResolvedValue([supplier1]); // "Fornitore A" not in backend
    mockProductsToArray.mockResolvedValue([product1]); // references "Fornitore A"

    const report = await runMigration();

    // Il supplier mancante viene creato, poi il prodotto può essere creato.
    expect(report.suppliersCreated).toBe(1);
    expect(report.productsCreated).toBe(1);
    expect(report.conflicts).toEqual([]);
    expect(report.errors).toEqual([]);
  });

  it('reports conflict when product default supplier is missing from Dexie', async () => {
    mockSuppliersToArray.mockResolvedValue([supplier1]);
    const orphanProduct = { ...product2, defaultSupplierId: 's999' }; // not in Dexie
    mockProductsToArray.mockResolvedValue([orphanProduct]);

    const report = await runMigration();

    expect(report.productsCreated).toBe(0);
    expect(report.conflicts).toHaveLength(1);
    expect(report.conflicts[0].entity).toBe('product');
    expect(report.conflicts[0].name).toBe('Prodotto Y');
  });

  it('records POST errors without throwing', async () => {
    mockSuppliersToArray.mockResolvedValue([supplier1]);
    mockProductsToArray.mockResolvedValue([]);
    mockPost.mockRejectedValueOnce({
      response: { data: { detail: 'duplicate name' } },
      message: 'duplicate name',
    } as any);

    const report = await runMigration();

    expect(report.suppliersCreated).toBe(0);
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0].entity).toBe('supplier');
    expect(report.errors[0].message).toBe('duplicate name');
  });

  it('saves report to localStorage and can be read back', async () => {
    mockSuppliersToArray.mockResolvedValue([]);
    mockProductsToArray.mockResolvedValue([]);

    await runMigration();

    const stored = getLastMigrationReport();
    expect(stored).not.toBeNull();
    expect(stored!.suppliersExamined).toBe(0);
    expect(stored!.productsExamined).toBe(0);

    clearMigrationReport();
    expect(getLastMigrationReport()).toBeNull();
  });

  it('getLastMigrationReport returns null when no report exists', () => {
    expect(getLastMigrationReport()).toBeNull();
  });
});

describe('runMigration idempotency and demo seed (audit D15)', () => {
  it('running twice creates nothing the second time (snake_case backend responses)', async () => {
    mockSuppliersToArray.mockResolvedValue([supplier1, supplier2]);
    mockProductsToArray.mockResolvedValue([product1, product2]);

    const first = await runMigration();
    expect(first.suppliersCreated).toBe(2);
    expect(first.productsCreated).toBe(2);

    const second = await runMigration();
    expect(second.suppliersCreated).toBe(0);
    expect(second.productsCreated).toBe(0);
    expect(second.suppliersAlreadyPresent).toBe(2);
    expect(second.productsAlreadyPresent).toBe(2);
    expect(second.conflicts).toEqual([]);
    expect(backendProductsData).toHaveLength(2);
    expect(backendSuppliersData).toHaveLength(2);
  });

  it('skips the demo seed suppliers and products and migrates the real ones', async () => {
    const seedSupplier = { id: 'seed-s1', name: 'Fornitore Uno', contact: 'info@fornitore1.it' };
    const seedProduct = { id: 'seed-p1', name: 'Farina 00', unit: 'kg', defaultSupplierId: 'seed-s1' };
    mockSuppliersToArray.mockResolvedValue([seedSupplier, supplier1]);
    mockProductsToArray.mockResolvedValue([seedProduct, product1]);

    const report = await runMigration();

    expect(report.suppliersSeedSkipped).toBe(1);
    expect(report.productsSeedSkipped).toBe(1);
    expect(report.suppliersCreated).toBe(1);
    expect(report.productsCreated).toBe(1);
    expect(report.conflicts).toEqual([]);
    expect(mockPost.mock.calls.map((c: any[]) => c[1].name)).toEqual(['Fornitore A', 'Prodotto X']);
  });

  it('a real record that only shares the seed name is not skipped', async () => {
    // Stesso nome del seed ma contatto diverso: è un dato dell'utente, va migrato.
    const userSupplier = { id: 'u-s1', name: 'Fornitore Uno', contact: 'altro contatto' };
    mockSuppliersToArray.mockResolvedValue([userSupplier]);
    mockProductsToArray.mockResolvedValue([]);

    const report = await runMigration();

    expect(report.suppliersSeedSkipped).toBe(0);
    expect(report.suppliersCreated).toBe(1);
  });
});
