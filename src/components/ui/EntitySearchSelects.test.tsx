// D31 residuo: ricerca lato server di fornitori e lotti, e ingredienti della nuova ricetta.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

vi.mock('../../repositories/productRepository', () => ({
  listProductsFromBackend: vi.fn(),
  getProductFromBackend: vi.fn(),
}));
vi.mock('../../repositories/supplierRepository', () => ({
  listSuppliersFromBackend: vi.fn(),
  getSupplierFromBackend: vi.fn(),
}));
vi.mock('../../repositories/lotRepository', () => ({
  listLotsFromBackend: vi.fn(),
  getLotFromBackend: vi.fn(),
}));

import { listSuppliersFromBackend } from '../../repositories/supplierRepository';
import { getLotFromBackend, listLotsFromBackend } from '../../repositories/lotRepository';
import { LotSearchSelect, SupplierSearchSelect } from './ProductSearchSelect';
import { REMOTE_SEARCH_DEBOUNCE_MS } from './RemoteSearchSelect';

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(listSuppliersFromBackend).mockReset();
  vi.mocked(listLotsFromBackend).mockReset();
  vi.mocked(getLotFromBackend).mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const flush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(REMOTE_SEARCH_DEBOUNCE_MS);
  });
};

describe('SupplierSearchSelect', () => {
  it('cerca nel backend con search e limit 20 e restituisce il fornitore scelto', async () => {
    vi.mocked(listSuppliersFromBackend).mockResolvedValue([{ id: 412, name: 'Molino Rossi' }] as never);
    const onChange = vi.fn();
    render(<SupplierSearchSelect label="Fornitore" value={null} onChange={onChange} />);
    const input = screen.getByLabelText('Fornitore');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'molino' } });
    await flush();
    expect(listSuppliersFromBackend).toHaveBeenCalledWith({ search: 'molino', limit: 20 });
    fireEvent.click(screen.getByRole('button', { name: 'Molino Rossi' }));
    expect(onChange).toHaveBeenCalledWith({ id: 412, name: 'Molino Rossi' });
  });
});

describe('LotSearchSelect', () => {
  it('filtra per prodotto, mostra la scadenza e rifà la ricerca se cambia il prodotto', async () => {
    vi.mocked(listLotsFromBackend).mockResolvedValue([
      { id: 9, product_id: 7, quantity: 1, lot_number: 'L-2026-77', expiry_date: '2026-12-31T00:00:00Z' },
    ] as never);
    const onChange = vi.fn();
    const { rerender } = render(<LotSearchSelect label="Lotto" productId={7} value={null} onChange={onChange} />);
    const input = screen.getByLabelText('Lotto');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '77' } });
    await flush();
    expect(listLotsFromBackend).toHaveBeenLastCalledWith({ search: '77', product_id: 7, limit: 20 });
    expect(screen.getByRole('button', { name: /L-2026-77/ })).toHaveTextContent('scad.');
    rerender(<LotSearchSelect label="Lotto" productId={8} value={null} onChange={onChange} />);
    await flush();
    expect(listLotsFromBackend).toHaveBeenLastCalledWith({ search: '77', product_id: 8, limit: 20 });
    fireEvent.click(screen.getByRole('button', { name: /L-2026-77/ }));
    expect(onChange).toHaveBeenCalledWith({ id: 9, lotNumber: 'L-2026-77', productId: 7, expiryDate: '2026-12-31T00:00:00Z' });
  });

  it('valore scelto: numero di lotto chiesto al backend se non noto', async () => {
    vi.mocked(getLotFromBackend).mockResolvedValue({ id: 3000, lot_number: 'L-OLTRE-50' } as never);
    render(<LotSearchSelect label="Lotto" value={3000} clearLabel="Tutti" onChange={vi.fn()} testId="lot" />);
    await flush();
    expect(screen.getByTestId('lot-selected')).toHaveTextContent('L-OLTRE-50');
  });
});
