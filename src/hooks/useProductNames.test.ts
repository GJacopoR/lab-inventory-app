// D31 residuo: nomi dei prodotti nella tabella dei movimenti anche oltre la prima pagina.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

vi.mock('../repositories/productRepository', () => ({ getProductFromBackend: vi.fn() }));

import { getProductFromBackend } from '../repositories/productRepository';
import { useProductNames } from './useProductNames';

const getOne = vi.mocked(getProductFromBackend);

beforeEach(() => {
  getOne.mockReset();
});

describe('useProductNames', () => {
  it('usa i nomi noti e chiede al backend solo gli id mancanti, una volta per id', async () => {
    getOne.mockImplementation(async (id: number) => ({ id, name: `Prodotto ${id}` }) as never);
    const known = { 1: 'Farina' };
    const { result, rerender } = renderHook(({ ids }) => useProductNames(ids, known), {
      initialProps: { ids: [1, 3790, 3790, 4001] },
    });
    expect(result.current[1]).toBe('Farina');
    await waitFor(() => expect(result.current[4001]).toBe('Prodotto 4001'));
    expect(result.current[3790]).toBe('Prodotto 3790');
    expect(getOne).toHaveBeenCalledTimes(2);
    rerender({ ids: [4001, 3790, 1] });
    expect(getOne).toHaveBeenCalledTimes(2);
  });

  it('un id non trovato resta senza nome e si riprova a un nuovo elenco', async () => {
    getOne
      .mockRejectedValueOnce(new Error('404'))
      .mockImplementation(async (id: number) => ({ id, name: id === 5 ? 'Sale' : 'Pepe' }) as never);
    const { result, rerender } = renderHook(({ ids }) => useProductNames(ids, {}), { initialProps: { ids: [5] } });
    await waitFor(() => expect(getOne).toHaveBeenCalledTimes(1));
    expect(result.current[5]).toBeUndefined();
    rerender({ ids: [5, 6] });
    await waitFor(() => expect(result.current[5]).toBe('Sale'));
  });
});
