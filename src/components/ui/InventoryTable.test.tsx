// D38: lotti in schede impilate in mobile, tabella da md in su, date nella lingua dell'app (it-IT).
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const detail = {
  product_id: 5,
  name: 'Pomodori pelati',
  unit: 'kg',
  total_quantity: 25,
  unlotted_quantity: 0,
  lots: [
    { lot_id: 1, lot_number: 'L2026-12-0001234-A', quantity: 12.5, expiry_date: '2027-03-31', supplier_name: 'Ortofrutta Mediterranea Srl' },
    { lot_id: 2, lot_number: 'FT-000123/2026', quantity: 12.5, expiry_date: null, supplier_name: null },
  ],
};

const caps = vi.hoisted(() => ({ canEdit: true }));
vi.mock('../../auth/AuthContext', () => ({ useCapabilities: () => caps }));
vi.mock('../../hooks/useInventory', () => ({
  useInventory: () => ({
    items: [{ product_id: 5, name: 'Pomodori pelati', unit: 'kg', total_quantity: 25, unlotted_quantity: 0, lot_count: 2, earliest_expiry: '2027-03-31' }],
    loading: false,
    error: null,
    search: '',
    setSearch: vi.fn(),
    expiryFilter: 'all',
    setExpiryFilter: vi.fn(),
    hasMore: false,
    loadMore: vi.fn(),
    refresh: vi.fn(),
    fetchItemDetails: vi.fn(async () => detail),
  }),
}));

import { InventoryTable } from './InventoryTable';

describe('InventoryTable (D38)', () => {
  it('dettaglio: schede impilate nella vista mobile, tabella nella vista desktop, date it-IT', async () => {
    const { container } = render(<MemoryRouter><InventoryTable /></MemoryRouter>);
    const mobile = container.querySelector('.md\\:hidden') as HTMLElement;
    const desktop = container.querySelector('.hidden.md\\:block') as HTMLElement;
    // Scadenza più vicina nella scheda mobile: formato italiano, non quello del dispositivo.
    expect(within(mobile).getByText('Scadenza più vicina: 31/03/2027')).toBeInTheDocument();

    fireEvent.click(within(mobile).getByRole('button', { name: 'Dettagli' }));
    const cards = await within(mobile).findByTestId('inventory-lot-cards');
    expect(cards.tagName).toBe('UL');
    expect(within(mobile).queryByRole('table')).toBeNull();
    const rows = within(cards).getAllByTestId('inventory-lot-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('L2026-12-0001234-A');
    expect(rows[0]).toHaveTextContent('Scadenza31/03/2027');
    expect(rows[0]).toHaveTextContent('FornitoreOrtofrutta Mediterranea Srl');
    expect(rows[1]).toHaveTextContent('Fornitore-');

    // Lo stesso dettaglio nella vista desktop resta una tabella.
    const lotTables = within(desktop).getAllByRole('table');
    expect(lotTables.length).toBe(2); // elenco prodotti + lotti del prodotto aperto
    expect(within(lotTables[1]).getByText('31/03/2027')).toBeInTheDocument();

    // Da ogni lotto alla tracciabilità, in tutte e due le viste (D69).
    for (const view of [cards, lotTables[1]]) {
      const links = within(view).getAllByRole('link', { name: /^Dove è stato usato: / });
      expect(links.map((a) => a.getAttribute('href'))).toEqual(['/traceability?lot=1', '/traceability?lot=2']);
    }
  });

  it.each([true, false])('collegamento al prodotto nel Catalogo solo con canEdit (%s) (D68)', async (canEdit) => {
    caps.canEdit = canEdit;
    const { container } = render(<MemoryRouter><InventoryTable /></MemoryRouter>);
    const mobile = within(container.querySelector('.md\\:hidden') as HTMLElement);
    fireEvent.click(mobile.getByRole('button', { name: 'Dettagli' }));
    await mobile.findByTestId('inventory-lot-cards');
    const links = mobile.queryAllByRole('link', { name: /Modifica prodotto e lotti/ }).map((a) => a.getAttribute('href'));
    expect(links).toEqual(canEdit ? ['/catalog?product=5'] : []);
  });
});
