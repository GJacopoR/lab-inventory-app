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

// Mock Dexie DB per evitare l'uso di IndexedDB in jsdom
vi.mock('./db', () => ({
  db: {
    products: {
      clear: vi.fn(),
      bulkAdd: vi.fn(),
      put: vi.fn(),
    },
    transaction: vi.fn(async (modes: any[], tables: any[], fn: any) => fn()),
  },
}));

import apiClient from '../api/client';
import { listProductsFromBackend } from './productRepository';
import type { ProductListItem } from '../models';

const mockGet = vi.mocked(apiClient.get);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('productRepository', () => {
  const products: ProductListItem[] = [
    { id: 1, name: 'Branzino fresco', defaultUnit: 'kg' },
    { id: 2, name: 'Olio Extravergine', defaultUnit: 'l' },
  ];

  it('listProductsFromBackend chiama GET /products senza doppio prefisso API', async () => {
    mockGet.mockResolvedValue({ data: products } as any);

    const result = await listProductsFromBackend();

    expect(mockGet).toHaveBeenCalledWith('/products', { params: {} });
    expect(result).toHaveLength(products.length);
    expect(result.map((p) => p.name)).toEqual(products.map((p) => p.name));
  });

  it('listProductsFromBackend passa i filtri come query params', async () => {
    mockGet.mockResolvedValue({ data: products } as any);

    await listProductsFromBackend({ search: 'branzino', supplierId: 5, skip: 0, limit: 10 });

    expect(mockGet).toHaveBeenCalledWith('/products', {
      params: { search: 'branzino', supplier_id: 5, skip: 0, limit: 10 },
    });
  });
});
