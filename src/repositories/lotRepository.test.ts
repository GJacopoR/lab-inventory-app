import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { LotDto, LotListItem, LotCreateInput } from '../models';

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

// Mock del modulo API e del DB Dexie (sola lettura/scrittura tramite repository).
vi.mock('../api/client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));
vi.mock('./db', async () => {
  const { createFakeDb } = await import('../test/fakeDexie');
  return { db: createFakeDb(['cache_lots', 'lots']) };
});

import apiClient from '../api/client';
import { db } from './db';
import { resetFakeDb, type FakeDb, type FakeTable } from '../test/fakeDexie';
import {
  listLotsFromBackend,
  getLotFromBackend,
  createLotBackend,
  updateLotBackend,
  deleteLotBackend,
  listLotsFromCache,
  getLotFromCache,
} from './lotRepository';

const mockGet = vi.mocked(apiClient.get);
const mockPost = vi.mocked(apiClient.post);
const mockPatch = vi.mocked(apiClient.patch);
const mockDelete = vi.mocked(apiClient.delete);
const fakeDb = db as unknown as FakeDb;
const cache = fakeDb.cache_lots as FakeTable;
const legacy = fakeDb.lots as FakeTable;

const lot1 = { id: 1, product_id: 10, supplier_id: 1, quantity: 10.5, lot_number: 'LOT-001', expiry_date: '2026-12-31T00:00:00Z', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
const lot2 = { id: 2, product_id: 11, supplier_id: null, quantity: 0, lot_number: 'LOT-002', expiry_date: null, created_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' };

beforeEach(() => {
  vi.clearAllMocks();
  localStorageMock.clear();
  resetFakeDb(fakeDb);
});

afterEach(() => {
  localStorageMock.clear();
});

describe('lotRepository backend', () => {
  it('listLotsFromBackend fetches and caches lots', async () => {
    mockGet.mockResolvedValue({ data: [lot1, lot2] } as any);

    const items = await listLotsFromBackend();

    expect(mockGet).toHaveBeenCalledWith('/lots', { params: {} });
    expect(items).toHaveLength(2);
    expect(items[0].lot_number).toBe('LOT-001');
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('getLotFromBackend fetches single lot and caches it', async () => {
    mockGet.mockResolvedValue({ data: lot1 } as any);

    const lot = await getLotFromBackend(1);

    expect(mockGet).toHaveBeenCalledWith('/lots/1');
    expect(lot.id).toBe(1);
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('createLotBackend writes through API then cache', async () => {
    const input: LotCreateInput = { product_id: 10, lot_number: 'LOT-NEW', quantity: 5 };
    mockPost.mockResolvedValue({ data: { ...lot1, id: 99, lot_number: 'LOT-NEW', quantity: 5 } } as any);

    const lot = await createLotBackend(input);

    expect(mockPost).toHaveBeenCalledWith('/lots', {
      product_id: 10,
      supplier_id: undefined,
      quantity: 5,
      expiry_date: undefined,
      lot_number: 'LOT-NEW',
    });
    expect(lot.id).toBe(99);
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('createLotBackend does not touch Dexie on API error', async () => {
    const input: LotCreateInput = { product_id: 10, lot_number: 'LOT-ERR', quantity: 1 };
    mockPost.mockRejectedValue(new Error('API down') as any);

    await expect(createLotBackend(input)).rejects.toThrow('API down');
    expect(cache.bulkPut).not.toHaveBeenCalled();
  });

  it('updateLotBackend writes through API then cache', async () => {
    mockPatch.mockResolvedValue({ data: { ...lot1, quantity: 7 } } as any);

    const lot = await updateLotBackend(1, { quantity: 7 });

    expect(mockPatch).toHaveBeenCalledWith('/lots/1', { product_id: undefined, supplier_id: undefined, quantity: 7, expiry_date: undefined, lot_number: undefined });
    expect(lot.quantity).toBe(7);
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('deleteLotBackend deletes via API then cache', async () => {
    mockDelete.mockResolvedValue({} as any);

    await deleteLotBackend(1);

    expect(mockDelete).toHaveBeenCalledWith('/lots/1');
    expect(cache.delete).toHaveBeenCalledWith(1);
  });

  it('listLotsFromBackend forwards search and filters', async () => {
    mockGet.mockResolvedValue({ data: [] } as any);

    await listLotsFromBackend({ search: 'LOT', product_id: 10, supplier_id: 1, skip: 0, limit: 10 });

    expect(mockGet).toHaveBeenCalledWith('/lots', {
      params: { search: 'LOT', product_id: 10, supplier_id: 1, skip: 0, limit: 10 },
    });
  });
});

describe('lotRepository cache', () => {
  it('listLotsFromCache reads the cache_lots table, not the legacy one', async () => {
    cache.seed([{ id: 1, product_id: 10, supplier_id: 1, quantity: 10.5, expiry_date: '2026-12-31', lot_number: 'LOT-001' }]);
    legacy.seed([{ id: 'legacy-uuid-1', productId: 'p-uuid', quantity: 3, expiryDate: '2027-01-01', lotNumber: 'OLD-1', createdAt: '2025-01-01' }]);

    const items = await listLotsFromCache();

    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(1);
    expect(items[0].lot_number).toBe('LOT-001');
  });

  it('getLotFromCache returns undefined when missing', async () => {
    expect(await getLotFromCache(999)).toBeUndefined();
  });

  it('getLotFromCache returns the cached row', async () => {
    cache.seed([{ id: 1, product_id: 10, supplier_id: 1, quantity: 10.5, expiry_date: '2026-12-31', lot_number: 'LOT-001' }]);

    const row = await getLotFromCache(1);

    expect(row).toBeDefined();
    expect(row!.id).toBe(1);
    expect(row!.lot_number).toBe('LOT-001');
  });
});

describe('lotRepository cache safety (audit D05)', () => {
  const backendRow = (id: number) => ({ id: id, product_id: 10, supplier_id: null, quantity: 1, expiry_date: null, lot_number: `L-${id}` });

  it('a full list (fetchAll) never touches the legacy lots table and never calls clear()', async () => {
    legacy.seed([{ id: 'legacy-uuid-1', productId: 'p-uuid', quantity: 3, expiryDate: '2027-01-01', lotNumber: 'OLD-1', createdAt: '2025-01-01' }]);
    mockGet.mockResolvedValue({ data: [{ id: 1, product_id: 10, supplier_id: null, quantity: 1, expiry_date: null, lot_number: 'L-1' }, { id: 2, product_id: 10, supplier_id: null, quantity: 1, expiry_date: null, lot_number: 'L-2' }] } as any);

    await listLotsFromBackend({ fetchAll: true });

    expect(legacy.rows.size).toBe(1);
    expect(legacy.rows.get('legacy-uuid-1')).toBeDefined();
    expect(legacy.clear).not.toHaveBeenCalled();
    expect(legacy.bulkAdd).not.toHaveBeenCalled();
    expect(legacy.put).not.toHaveBeenCalled();
    expect(cache.clear).not.toHaveBeenCalled();
    expect(cache.rows.size).toBe(2);
  });

  it('fetchAll reads every page (limit 100) so the cache equals the backend total', async () => {
    const all = Array.from({ length: 230 }, (_, i) => backendRow(i + 1));
    mockGet.mockImplementation(async (_url: string, cfg?: any) => {
      const { skip, limit } = cfg.params;
      return { data: all.slice(skip, skip + limit) } as any;
    });

    const items = await listLotsFromBackend({ fetchAll: true });

    expect(items).toHaveLength(230);
    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(mockGet.mock.calls.map((c: any[]) => c[1].params.skip)).toEqual([0, 100, 200]);
    expect(cache.rows.size).toBe(230);
  });

  it('fetchAll without filters removes cached rows deleted in the backend and keeps the others', async () => {
    cache.seed([backendRow(1), backendRow(2), backendRow(3)]);
    mockGet.mockResolvedValue({ data: [backendRow(1), backendRow(3), backendRow(4)] } as any);

    await listLotsFromBackend({ fetchAll: true });

    expect([...cache.rows.keys()].sort()).toEqual([1, 3, 4]);
  });

  it('fetchAll with a filter only upserts: rows outside the filter stay in the cache', async () => {
    cache.seed([backendRow(1), backendRow(2)]);
    mockGet.mockResolvedValue({ data: [backendRow(2), backendRow(5)] } as any);

    await listLotsFromBackend({ product_id: 10, fetchAll: true });

    expect([...cache.rows.keys()].sort()).toEqual([1, 2, 5]);
    expect(cache.bulkDelete).not.toHaveBeenCalled();
  });

  it('the default call is one request and only upserts (no full-ledger download)', async () => {
    cache.seed([backendRow(1), backendRow(2)]);
    mockGet.mockResolvedValue({ data: [backendRow(2), backendRow(3)] } as any);

    await listLotsFromBackend();

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect([...cache.rows.keys()].sort()).toEqual([1, 2, 3]);
    expect(cache.bulkDelete).not.toHaveBeenCalled();
  });

  it('a single explicit page only upserts', async () => {
    cache.seed([backendRow(1), backendRow(2)]);
    mockGet.mockResolvedValue({ data: [backendRow(2)] } as any);

    await listLotsFromBackend({ skip: 0, limit: 1 });

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect([...cache.rows.keys()].sort()).toEqual([1, 2]);
  });
});
