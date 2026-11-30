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
vi.mock('./db', () => ({
  db: {
    movements: {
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
  listMovementsFromBackend,
  getMovementFromBackend,
  createMovementBackend,
  updateMovementBackend,
  deleteMovementBackend,
  listMovementsFromCache,
  getMovementFromCache,
} from './movementRepository';

const mockGet = vi.mocked(apiClient.get);
const mockPost = vi.mocked(apiClient.post);
const mockPatch = vi.mocked(apiClient.patch);
const mockDelete = vi.mocked(apiClient.delete);
const mockMovementsToArray = vi.mocked(db.movements.toArray);
const mockMovementsGet = vi.mocked(db.movements.get);
const mockMovementsPut = vi.mocked(db.movements.put);
const mockMovementsDelete = vi.mocked(db.movements.delete);
const mockMovementsBulkAdd = vi.mocked(db.movements.bulkAdd);
const mockTransaction = vi.mocked(db.transaction);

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
  (mockTransaction as any).mockImplementation(async (..._args: any[]) => {
    const fn = _args[_args.length - 1];
    if (typeof fn === 'function') await fn();
  });
});

afterEach(() => {
  localStorageMock.clear();
});

describe('movementRepository backend', () => {
  it('listMovementsFromBackend fetches and caches movements', async () => {
    mockGet.mockResolvedValue({ data: [movement1, movement2] } as any);
    mockMovementsToArray.mockResolvedValue([]);

    const items = await listMovementsFromBackend();

    expect(mockGet).toHaveBeenCalledWith('/api/v1/movements', { params: {} });
    expect(items).toHaveLength(2);
    expect(items[0].type).toBe('IN');
    expect(mockMovementsBulkAdd).toHaveBeenCalled();
  });

  it('getMovementFromBackend fetches single movement and caches it', async () => {
    mockGet.mockResolvedValue({ data: movement1 } as any);

    const movement = await getMovementFromBackend(1);

    expect(mockGet).toHaveBeenCalledWith('/api/v1/movements/1');
    expect(movement.id).toBe(1);
    expect(mockMovementsPut).toHaveBeenCalled();
  });

  it('createMovementBackend writes through API then cache', async () => {
    const input: MovementCreateInput = {
      product_id: 10,
      lot_id: 5,
      type: 'IN',
      quantity: 5,
    };
    mockPost.mockResolvedValue({ data: { ...movement1, id: 99, type: 'IN', quantity: 5 } } as any);

    const movement = await createMovementBackend(input);

    expect(mockPost).toHaveBeenCalledWith('/api/v1/movements', {
      product_id: 10,
      supplier_id: undefined,
      lot_id: 5,
      type: 'IN',
      quantity: 5,
      note: undefined,
    });
    expect(movement.id).toBe(99);
    expect(mockMovementsPut).toHaveBeenCalled();
  });

  it('createMovementBackend does not touch Dexie on API error', async () => {
    const input: MovementCreateInput = {
      product_id: 10,
      type: 'OUT',
      quantity: 1,
    };
    mockPost.mockRejectedValue(new Error('API down') as any);

    await expect(createMovementBackend(input)).rejects.toThrow('API down');
    expect(mockMovementsPut).not.toHaveBeenCalled();
  });

  it('updateMovementBackend writes through API then cache', async () => {
    mockPatch.mockResolvedValue({ data: { ...movement1, quantity: 7 } } as any);

    const movement = await updateMovementBackend(1, { quantity: 7 });

    expect(mockPatch).toHaveBeenCalledWith('/api/v1/movements/1', {
      product_id: undefined,
      supplier_id: undefined,
      lot_id: undefined,
      type: undefined,
      quantity: 7,
      note: undefined,
    });
    expect(movement.quantity).toBe(7);
    expect(mockMovementsPut).toHaveBeenCalled();
  });

  it('deleteMovementBackend deletes via API then cache', async () => {
    mockDelete.mockResolvedValue({} as any);

    await deleteMovementBackend(1);

    expect(mockDelete).toHaveBeenCalledWith('/api/v1/movements/1');
    expect(mockMovementsDelete).toHaveBeenCalledWith('1');
  });

  it('listMovementsFromBackend forwards search and filters', async () => {
    mockGet.mockResolvedValue({ data: [] } as any);
    mockMovementsToArray.mockResolvedValue([]);

    await listMovementsFromBackend({
      search: 'IN',
      product_id: 10,
      supplier_id: 1,
      lot_id: 5,
      skip: 0,
      limit: 10,
    });

    expect(mockGet).toHaveBeenCalledWith('/api/v1/movements', {
      params: { search: 'IN', product_id: 10, supplier_id: 1, lot_id: 5, skip: 0, limit: 10 },
    });
  });
});

describe('movementRepository cache', () => {
  it('listMovementsFromCache maps Dexie rows', async () => {
    mockMovementsToArray.mockResolvedValue([
      {
        id: '1',
        productId: '10',
        supplierId: '1',
        lotId: '5',
        type: 'IN',
        quantity: 10.5,
        note: 'Entrata merce',
        createdAt: '2026-01-01',
      },
    ] as any);

    const items = await listMovementsFromCache();

    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(1);
    expect(items[0].product_id).toBe(10);
    expect(items[0].supplier_id).toBe(1);
    expect(items[0].lot_id).toBe(5);
    expect(items[0].type).toBe('IN');
  });

  it('getMovementFromCache returns undefined when missing', async () => {
    mockMovementsGet.mockResolvedValue(undefined);

    const movement = await getMovementFromCache(999);

    expect(movement).toBeUndefined();
  });

  it('getMovementFromCache maps Dexie row', async () => {
    mockMovementsGet.mockResolvedValue({
      id: '1',
      productId: '10',
      supplierId: '1',
      lotId: '5',
      type: 'IN',
      quantity: 10.5,
      note: 'Entrata merce',
      createdAt: '2026-01-01',
    } as any);

    const movement = await getMovementFromCache(1);

    expect(movement).toBeDefined();
    expect(movement!.id).toBe(1);
    expect(movement!.type).toBe('IN');
  });
});
