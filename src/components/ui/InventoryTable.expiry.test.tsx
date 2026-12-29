// D66: nel dettaglio dell'inventario un lotto senza data dice se è una scelta o una dimenticanza.
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const lot = (lot_id: number, extra: object) => ({ lot_id, lot_number: `L${lot_id}`, quantity: 1, ...extra });
vi.mock('../../auth/AuthContext', () => ({ useCapabilities: () => ({ canEdit: false }) }));
vi.mock('../../hooks/useInventory', () => ({
  useInventory: () => ({
    items: [{ product_id: 1, name: 'Farina', unit: 'kg', total_quantity: 3, unlotted_quantity: 0, lot_count: 3 }],
    loading: false, error: null, search: '', setSearch: vi.fn(), expiryFilter: 'all', setExpiryFilter: vi.fn(),
    hasMore: false, loadMore: vi.fn(), refresh: vi.fn(),
    fetchItemDetails: vi.fn(async () => ({
      product_id: 1, name: 'Farina', unit: 'kg', total_quantity: 3, unlotted_quantity: 0,
      lots: [lot(1, { expiry_date: '2099-01-31T00:00:00Z', no_expiry: false }), lot(2, { no_expiry: true }), lot(3, { no_expiry: false })],
    })),
  }),
}));

import { InventoryTable } from './InventoryTable';

describe('InventoryTable: scadenza dei lotti', () => {
  it('data, "Senza scadenza" o "Non indicata"', async () => {
    render(<MemoryRouter><InventoryTable /></MemoryRouter>);
    fireEvent.click(screen.getAllByRole('button', { name: /lotti|dettagli/i })[0]);
    const rows = await screen.findAllByTestId('inventory-lot-row');
    const text = (n: number) => rows.filter((r) => r.textContent!.includes(`L${n}`))[0].textContent!;
    expect(text(1)).toContain('31/01/2099');
    expect(text(2)).toContain('Senza scadenza');
    expect(text(3)).toContain('Non indicata');
  });
});
