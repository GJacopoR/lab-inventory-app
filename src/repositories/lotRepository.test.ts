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
vi.mock('./db', () => ({
  db: {
    lots: {
      toArray: vi.fn(),
      get: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
      clear: vi.fn(),
      bulkAdd: vi.fn(),
    },
    transaction: vi.fn(),
  },
}));

import apiClient from '../api/client';
import { db } from './db';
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
const mockLotsToArray = vi.mocked(db.lots.toArray);
const mockLotsGet = vi.mocked(db.lots.get);
const mockLotsPut = vi.mocked(db.lots.put);
const mockLotsDelete = vi.mocked(db.lots.delete);
const mockLotsBulkAdd = vi.mocked(db.lots.bulkAdd);
const mockTransaction = vi.mocked(db.transaction);

const lot1 = { id: 1, product_id: 10, supplier_id: 1, quantity: 10.5, lot_number: 'LOT-001', expiry_date: '2026-12-31T00:00:00Z', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
const lot2 = { id: 2, product_id: 11, supplier_id: null, quantity: 0, lot_number: 'LOT-002', expiry_date: null, created_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' };

beforeEach(() => {
  vi.clearAllMocks();
  localStorageMock.clear();
  (mockTransaction as any).mockImplementation(async (..._args: any[]) => {
    const fn = _args[_args.length - 1];
    if (typeof fn === 'function') await fn();
  });
});

afterEach(() => {
  localStorageMock.clear();
});

describe('lotRepository backend', () => {
  it('listLotsFromBackend fetches and caches lots', async () => {
    mockGet.mockResolvedValue({ data: [lot1, lot2] } as any);
    mockLotsToArray.mockResolvedValue([]);

    const items = await listLotsFromBackend();

    expect(mockGet).toHaveBeenCalledWith('/api/v1/lots', { params: {} });
    expect(items).toHaveLength(2);
    expect(items[0].lot_number).toBe('LOT-001');
    expect(mockLotsBulkAdd).toHaveBeenCalled();
  });

  it('getLotFromBackend fetches single lot and caches it', async () => {
    mockGet.mockResolvedValue({ data: lot1 } as any);

    const lot = await getLotFromBackend(1);

    expect(mockGet).toHaveBeenCalledWith('/api/v1/lots/1');
    expect(lot.id).toBe(1);
    expect(mockLotsPut).toHaveBeenCalled();
  });

  it('createLotBackend writes through API then cache', async () => {
    const input: LotCreateInput = { product_id: 10, lot_number: 'LOT-NEW', quantity: 5 };
    mockPost.mockResolvedValue({ data: { ...lot1, id: 99, lot_number: 'LOT-NEW', quantity: 5 } } as any);

    const lot = await createLotBackend(input);

    expect(mockPost).toHaveBeenCalledWith('/api/v1/lots', {
      product_id: 10,
      supplier_id: undefined,
      quantity: 5,
      expiry_date: undefined,
      lot_number: 'LOT-NEW',
    });
    expect(lot.id).toBe(99);
    expect(mockLotsPut).toHaveBeenCalled();
  });

  it('createLotBackend does not touch Dexie on API error', async () => {
    const input: LotCreateInput = { product_id: 10, lot_number: 'LOT-ERR', quantity: 1 };
    mockPost.mockRejectedValue(new Error('API down') as any);

    await expect(createLotBackend(input)).rejects.toThrow('API down');
    expect(mockLotsPut).not.toHaveBeenCalled();
  });

  it('updateLotBackend writes through API then cache', async () => {
    mockPatch.mockResolvedValue({ data: { ...lot1, quantity: 7 } } as any);

    const lot = await updateLotBackend(1, { quantity: 7 });

    expect(mockPatch).toHaveBeenCalledWith('/api/v1/lots/1', { product_id: undefined, supplier_id: undefined, quantity: 7, expiry_date: undefined, lot_number: undefined });
    expect(lot.quantity).toBe(7);
    expect(mockLotsPut).toHaveBeenCalled();
  });

  it('deleteLotBackend deletes via API then cache', async () => {
    mockDelete.mockResolvedValue({} as any);

    await deleteLotBackend(1);

    expect(mockDelete).toHaveBeenCalledWith('/api/v1/lots/1');
    expect(mockLotsDelete).toHaveBeenCalledWith('1');
  });

  it('listLotsFromBackend forwards search and filters', async () => {
    mockGet.mockResolvedValue({ data: [] } as any);
    mockLotsToArray.mockResolvedValue([]);

    await listLotsFromBackend({ search: 'LOT', product_id: 10, supplier_id: 1, skip: 0, limit: 10 });

    expect(mockGet).toHaveBeenCalledWith('/api/v1/lots', {
      params: { search: 'LOT', product_id: 10, supplier_id: 1, skip: 0, limit: 10 },
    });
  });
});

describe('lotRepository cache', () => {
  it('listLotsFromCache maps Dexie rows', async () => {
    mockLotsToArray.mockResolvedValue([
      { id: '1', productId: '10', supplierId: '1', quantity: 10.5, expiryDate: '2026-12-31', lotNumber: 'LOT-001', createdAt: '2026-01-01' },
    ] as any);

    const items = await listLotsFromCache();

    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(1);
    expect(items[0].product_id).toBe(10);
    expect(items[0].supplier_id).toBe(1);
    expect(items[0].lot_number).toBe('LOT-001');
  });

  it('getLotFromCache returns undefined when missing', async () => {
    mockLotsGet.mockResolvedValue(undefined);

    const lot = await getLotFromCache(999);

    expect(lot).toBeUndefined();
  });

  it('getLotFromCache maps Dexie row', async () => {
    mockLotsGet.mockResolvedValue({
      id: '1', productId: '10', supplierId: '1', quantity: 10.5, expiryDate: '2026-12-31', lotNumber: 'LOT-001', createdAt: '2026-01-01',
    } as any);

    const lot = await getLotFromCache(1);

    expect(lot).toBeDefined();
    expect(lot!.id).toBe(1);
    expect(lot!.product_id).toBe(10);
    expect(lot!.lot_number).toBe('LOT-001');
  });
});
