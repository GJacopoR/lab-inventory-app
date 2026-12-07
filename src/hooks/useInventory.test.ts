// PR-6 (audit D06): la pagina Inventario legge solo GET /inventory, con ricerca e filtri lato server.
import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/client', () => ({ default: { get: vi.fn() } }));
// Nessuna lettura né scrittura Dexie: se il hook toccasse il DB locale il test fallirebbe.
vi.mock('../repositories/db', () => ({ db: new Proxy({}, { get: () => { throw new Error('Dexie non deve essere usato'); } }) }));

import apiClient from '../api/client';
import { useInventory } from './useInventory';
import { INVENTORY_PAGE_SIZE } from '../repositories/inventoryBackendRepository';

const mockGet = vi.mocked(apiClient.get);

const item = (id: number) => ({
  product_id: id,
  name: `Prodotto ${id}`,
  sku: null,
  unit: 'kg',
  total_quantity: id,
  unlotted_quantity: 0,
  lot_count: 1,
  earliest_expiry: null,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useInventory', () => {
  it('carica la prima pagina da GET /inventory', async () => {
    mockGet.mockResolvedValue({ data: [item(1), item(2)] } as any);

    const { result } = renderHook(() => useInventory());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(mockGet).toHaveBeenCalledWith('/inventory', { params: { skip: 0, limit: INVENTORY_PAGE_SIZE } });
    expect(result.current.items.map((i) => i.product_id)).toEqual([1, 2]);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('ricerca e filtro di scadenza vanno al backend; carica altri accoda la pagina successiva', async () => {
    const full = Array.from({ length: INVENTORY_PAGE_SIZE }, (_, i) => item(i + 1));
    mockGet.mockImplementation(async (_url: string, cfg?: any) => {
      const { skip } = cfg.params;
      return { data: skip === 0 ? full : [item(999)] } as any;
    });

    const { result } = renderHook(() => useInventory());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.hasMore).toBe(true);

    await act(async () => {
      await result.current.loadMore();
    });
    expect(mockGet).toHaveBeenLastCalledWith('/inventory', { params: { skip: INVENTORY_PAGE_SIZE, limit: INVENTORY_PAGE_SIZE } });
    expect(result.current.items).toHaveLength(INVENTORY_PAGE_SIZE + 1);
    expect(result.current.hasMore).toBe(false);

    act(() => {
      result.current.setSearch('  farina ');
      result.current.setExpiryFilter('expiring');
    });
    await waitFor(() =>
      expect(mockGet).toHaveBeenLastCalledWith('/inventory', {
        params: { search: 'farina', expiry: 'expiring', skip: 0, limit: INVENTORY_PAGE_SIZE },
      }),
    );
  });

  it('mostra un errore leggibile se il backend non risponde', async () => {
    mockGet.mockRejectedValue({ response: { status: 500 } });

    const { result } = renderHook(() => useInventory());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.items).toEqual([]);
    expect(result.current.error).toBe('Errore del server. Riprova più tardi.');
  });

  it('il dettaglio legge GET /inventory/{id}', async () => {
    mockGet.mockResolvedValue({ data: [] } as any);
    const { result } = renderHook(() => useInventory());
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockGet.mockResolvedValueOnce({ data: { product_id: 7, lots: [] } } as any);
    const detail = await result.current.fetchItemDetails(7);

    expect(mockGet).toHaveBeenLastCalledWith('/inventory/7');
    expect(detail.product_id).toBe(7);
  });
});
