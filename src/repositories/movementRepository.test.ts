import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MovementDto, MovementListItem, MovementCreateInput } from '../models';

// Mock di localStorage.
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

// Mock del modulo API e del DB Dexie.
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
  return { db: createFakeDb(['cache_movements', 'movements']) };
});

import apiClient from '../api/client';
import { db } from './db';
import { resetFakeDb, type FakeDb, type FakeTable } from '../test/fakeDexie';
import {
  listMovementsFromBackend,
  getMovementFromBackend,
  createMovementBackend,
  updateMovementBackend,
  voidMovementBackend,
  listMovementsFromCache,
  getMovementFromCache,
} from './movementRepository';

const mockGet = vi.mocked(apiClient.get);
const mockPost = vi.mocked(apiClient.post);
const mockPatch = vi.mocked(apiClient.patch);
const fakeDb = db as unknown as FakeDb;
const cache = fakeDb.cache_movements as FakeTable;
const legacy = fakeDb.movements as FakeTable;

const movement1 = {
  id: 1,
  product_id: 10,
  supplier_id: 1,
  lot_id: 5,
  type: 'IN',
  quantity: 10.5,
  note: 'Entrata merce',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};
const movement2 = {
  id: 2,
  product_id: 11,
  supplier_id: null,
  lot_id: null,
  type: 'OUT',
  quantity: 5.0,
  note: null,
  created_at: '2026-01-02T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorageMock.clear();
  resetFakeDb(fakeDb);
});

afterEach(() => {
  localStorageMock.clear();
});

describe('movementRepository backend', () => {
  it('listMovementsFromBackend fetches and caches movements', async () => {
    mockGet.mockResolvedValue({ data: [movement1, movement2] } as any);

    const items = await listMovementsFromBackend();

    expect(mockGet).toHaveBeenCalledWith('/movements', { params: {} });
    expect(items).toHaveLength(2);
    expect(items[0].type).toBe('IN');
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('getMovementFromBackend fetches single movement and caches it', async () => {
    mockGet.mockResolvedValue({ data: movement1 } as any);

    const movement = await getMovementFromBackend(1);

    expect(mockGet).toHaveBeenCalledWith('/movements/1');
    expect(movement.id).toBe(1);
    expect(movement.created_at).toBe('2026-01-01T00:00:00Z');
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('createMovementBackend writes through API then cache', async () => {
    const input: MovementCreateInput = {
      product_id: 10,
      lot_id: 5,
      type: 'IN',
      quantity: 5,
      unit: 'kg',
    };
    mockPost.mockResolvedValue({ data: { ...movement1, id: 99, type: 'IN', quantity: 5 } } as any);

    const movement = await createMovementBackend(input);

    expect(mockPost).toHaveBeenCalledWith('/movements', {
      product_id: 10,
      supplier_id: undefined,
      lot_id: 5,
      type: 'IN',
      quantity: 5,
      unit: 'kg',
      note: undefined,
    });
    expect(movement.id).toBe(99);
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('createMovementBackend does not touch Dexie on API error', async () => {
    const input: MovementCreateInput = {
      product_id: 10,
      type: 'OUT',
      quantity: 1,
    };
    mockPost.mockRejectedValue(new Error('API down') as any);

    await expect(createMovementBackend(input)).rejects.toThrow('API down');
    expect(cache.bulkPut).not.toHaveBeenCalled();
  });

  it('updateMovementBackend writes through API then cache', async () => {
    mockPatch.mockResolvedValue({ data: { ...movement1, quantity: 7 } } as any);

    const movement = await updateMovementBackend(1, { quantity: 7 });

    expect(mockPatch).toHaveBeenCalledWith('/movements/1', {
      product_id: undefined,
      supplier_id: undefined,
      lot_id: undefined,
      type: undefined,
      quantity: 7,
      note: undefined,
    });
    expect(movement.quantity).toBe(7);
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('voidMovementBackend voids via API; the cached row stays, marked as voided (D67)', async () => {
    cache.seed([movement1]);
    mockPost.mockResolvedValue({
      data: { ...movement1, voided_at: '2026-01-03T10:00:00Z', voided_by_name: 'anna', void_reason: 'carico doppio' },
    } as any);

    const voided = await voidMovementBackend(1, 'carico doppio');

    expect(mockPost).toHaveBeenCalledWith('/movements/1/void', { reason: 'carico doppio' });
    expect(voided).toEqual({ voided_at: '2026-01-03T10:00:00Z', voided_by_name: 'anna', void_reason: 'carico doppio' });
    expect(cache.rows.get(1)).toMatchObject({ quantity: 10.5, voided_at: '2026-01-03T10:00:00Z', void_reason: 'carico doppio' });
    expect(cache.delete).not.toHaveBeenCalled();
  });

  it('list items carry author and voiding (D67)', async () => {
    mockGet.mockResolvedValue({
      data: [
        { ...movement1, created_by_name: 'luca', voided_at: '2026-01-03T10:00:00Z', voided_by_name: 'anna', void_reason: 'carico doppio' },
        { ...movement2, created_by_name: null, voided_at: null, voided_by_name: null, void_reason: null },
      ],
    } as any);
    const [voided, valid] = await listMovementsFromBackend();
    expect(voided).toMatchObject({ created_by_name: 'luca', voided_by_name: 'anna', void_reason: 'carico doppio' });
    expect([valid.created_by_name, valid.voided_at]).toEqual([undefined, undefined]);
  });

  it('list items keep the date and the names joined by the backend; the cache keeps only the movement (D52)', async () => {
    mockGet.mockResolvedValue({
      data: [{ ...movement1, product_name: 'Farina 00', product_unit: 'kg', lot_number: 'L-1', supplier_name: null }],
    } as any);

    const [item] = await listMovementsFromBackend({ limit: 50, before_id: 51 });

    expect(mockGet).toHaveBeenCalledWith('/movements', { params: { limit: 50, before_id: 51 } });
    expect(item).toMatchObject({
      created_at: '2026-01-01T00:00:00Z', product_name: 'Farina 00', product_unit: 'kg', lot_number: 'L-1',
    });
    expect(item.supplier_name).toBeUndefined();
    expect(cache.rows.get(1)).toMatchObject({ created_at: '2026-01-01T00:00:00Z' });
    expect(cache.rows.get(1)).not.toHaveProperty('product_name');
  });

  it('listMovementsFromBackend forwards search and filters', async () => {
    mockGet.mockResolvedValue({ data: [] } as any);

    await listMovementsFromBackend({
      search: 'IN',
      product_id: 10,
      supplier_id: 1,
      lot_id: 5,
      skip: 0,
      limit: 10,
    });

    expect(mockGet).toHaveBeenCalledWith('/movements', {
      params: { search: 'IN', product_id: 10, supplier_id: 1, lot_id: 5, skip: 0, limit: 10 },
    });
  });
});

describe('movementRepository cache', () => {
  it('listMovementsFromCache reads the cache_movements table, not the legacy one', async () => {
    cache.seed([{ id: 1, product_id: 10, supplier_id: 1, lot_id: 5, type: 'IN', quantity: 10.5, note: 'Entrata merce' }]);
    legacy.seed([{ id: 'legacy-uuid-1', lotId: 'l-uuid', type: 'IN', quantity: 3, timestamp: '2025-01-01' }]);

    const items = await listMovementsFromCache();

    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(1);
    expect(items[0].type).toBe('IN');
  });

  it('getMovementFromCache returns undefined when missing', async () => {
    expect(await getMovementFromCache(999)).toBeUndefined();
  });

  it('getMovementFromCache returns the cached row', async () => {
    cache.seed([{ id: 1, product_id: 10, supplier_id: 1, lot_id: 5, type: 'IN', quantity: 10.5, note: 'Entrata merce' }]);

    const row = await getMovementFromCache(1);

    expect(row).toBeDefined();
    expect(row!.id).toBe(1);
    expect(row!.type).toBe('IN');
  });
});

describe('movementRepository cache safety (audit D05)', () => {
  const backendRow = (id: number) => ({ id: id, product_id: 10, supplier_id: null, lot_id: null, type: 'IN', quantity: 1, note: null });

  it('a full list (fetchAll) never touches the legacy movements table and never calls clear()', async () => {
    legacy.seed([{ id: 'legacy-uuid-1', lotId: 'l-uuid', type: 'IN', quantity: 3, timestamp: '2025-01-01' }]);
    mockGet.mockResolvedValue({ data: [{ id: 1, product_id: 10, supplier_id: null, lot_id: null, type: 'IN', quantity: 1, note: null }, { id: 2, product_id: 10, supplier_id: null, lot_id: null, type: 'IN', quantity: 1, note: null }] } as any);

    await listMovementsFromBackend({ fetchAll: true });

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

    const items = await listMovementsFromBackend({ fetchAll: true });

    expect(items).toHaveLength(230);
    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(mockGet.mock.calls.map((c: any[]) => c[1].params.skip)).toEqual([0, 100, 200]);
    expect(cache.rows.size).toBe(230);
  });

  it('fetchAll without filters removes cached rows deleted in the backend and keeps the others', async () => {
    cache.seed([backendRow(1), backendRow(2), backendRow(3)]);
    mockGet.mockResolvedValue({ data: [backendRow(1), backendRow(3), backendRow(4)] } as any);

    await listMovementsFromBackend({ fetchAll: true });

    expect([...cache.rows.keys()].sort()).toEqual([1, 3, 4]);
  });

  it('fetchAll with a filter only upserts: rows outside the filter stay in the cache', async () => {
    cache.seed([backendRow(1), backendRow(2)]);
    mockGet.mockResolvedValue({ data: [backendRow(2), backendRow(5)] } as any);

    await listMovementsFromBackend({ product_id: 10, fetchAll: true });

    expect([...cache.rows.keys()].sort()).toEqual([1, 2, 5]);
    expect(cache.bulkDelete).not.toHaveBeenCalled();
  });

  it('the default call is one request and only upserts (no full-ledger download)', async () => {
    cache.seed([backendRow(1), backendRow(2)]);
    mockGet.mockResolvedValue({ data: [backendRow(2), backendRow(3)] } as any);

    await listMovementsFromBackend();

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect([...cache.rows.keys()].sort()).toEqual([1, 2, 3]);
    expect(cache.bulkDelete).not.toHaveBeenCalled();
  });

  it('a single explicit page only upserts', async () => {
    cache.seed([backendRow(1), backendRow(2)]);
    mockGet.mockResolvedValue({ data: [backendRow(2)] } as any);

    await listMovementsFromBackend({ skip: 0, limit: 1 });

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect([...cache.rows.keys()].sort()).toEqual([1, 2]);
  });
});
