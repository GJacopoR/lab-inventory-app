// D56: Impostazioni dice dov'è il backup vero e che export e ripristino riguardano solo i vecchi dati
// di questo browser, con quante righe contengono.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ logoutAll: vi.fn(), capabilities: { canAccessSettings: true } }),
}));
vi.mock('../repositories/db', async () => {
  const { createFakeDb } = await import('../test/fakeDexie');
  return {
    db: createFakeDb(['suppliers', 'products', 'inventoryItems', 'inventoryLots', 'inventoryMovements', 'recipes',
      'recipeIngredients', 'productionBatches', 'recipePreparations', 'documents', 'cache_products']),
  };
});

import { db } from '../repositories/db';
import { resetFakeDb, type FakeDb, type FakeTable } from '../test/fakeDexie';
import Settings from './Settings';

const fake = db as unknown as FakeDb;
const table = (name: string) => fake[name] as FakeTable;

/** Sceglie nel campo del ripristino un file valido con questi prodotti e il resto vuoto. */
const chooseFile = (products: object[]) => {
  const data = Object.fromEntries(['suppliers', 'products', 'inventoryItems', 'inventoryLots', 'inventoryMovements',
    'recipes', 'recipeIngredients', 'productionBatches', 'recipePreparations', 'documents'].map((t) => [t, [] as object[]]));
  const text = JSON.stringify({ version: '1.0', exportedAt: '2026-01-01T00:00:00.000Z', ...data, products });
  const file = Object.assign(new File([text], 'dati.json', { type: 'application/json' }), { text: async () => text });
  fireEvent.change(document.getElementById('restore-file-input')!, { target: { files: [file] } });
};

beforeEach(() => resetFakeDb(fake));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Impostazioni: backup e vecchi dati del browser', () => {
  it('il backup vero è sul server; l\'export dice di non esserlo', async () => {
    render(<Settings />);
    expect(screen.getByTestId('server-backup')).toHaveTextContent('il backup si fa sul server');
    expect(screen.getByTestId('server-backup')).toHaveTextContent('./inventory backup');
    expect(screen.getByTestId('legacy-data')).toHaveTextContent('non contiene i dati del server');
    await screen.findByTestId('legacy-counts');
    expect(document.body.textContent).not.toContain('Esporta tutti i dati');
  });

  it('conta le vecchie tabelle, zero compresi, senza la cache dei dati del server', async () => {
    table('products').seed([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]);
    table('recipes').seed([{ id: 'r' }]);
    table('cache_products').seed([{ id: 1 }, { id: 2 }]);
    render(<Settings />);
    const counts = await screen.findByTestId('legacy-counts');
    expect(counts).toHaveTextContent('In questo browser ci sono:');
    expect([...counts.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Fornitori: 0', 'Prodotti: 4', 'Articoli di magazzino: 0', 'Lotti: 0', 'Movimenti: 0', 'Ricette: 1',
      'Ingredienti delle ricette: 0', 'Produzioni: 0', 'Preparazioni (etichette): 0', 'Documenti: 0',
    ]);
  });

  it('nessun vecchio dato: lo dice', async () => {
    render(<Settings />);
    expect(await screen.findByTestId('legacy-counts')).toHaveTextContent('non ci sono vecchi dati');
  });

  it('export: stesso contenuto, nome del file e messaggio che non lo chiamano backup', async () => {
    table('products').seed([{ id: 'a', name: 'Farina' }]);
    let blob: Blob | undefined;
    const names: string[] = [];
    Object.assign(URL, {
      createObjectURL: vi.fn((b: Blob) => { blob = b; return 'blob:x'; }),
      revokeObjectURL: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
    render(<Settings />);
    fireEvent.click(screen.getByRole('button', { name: 'Esporta i vecchi dati' }));
    expect(await screen.findByText(/Il file non contiene i dati del server/)).toBeInTheDocument();
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^lab-inventory-vecchi-dati-browser-\d{4}-\d{2}-\d{2}\.json$/);
    expect(blob!.type).toBe('application/json');
  });

  it('ripristino: conferma che parla solo di questo browser, poi scrive le vecchie tabelle', async () => {
    table('products').seed([{ id: 'vecchio' }]);
    table('cache_products').seed([{ id: 1 }]);
    render(<Settings />);
    fireEvent.click(screen.getByRole('button', { name: 'Ripristina i vecchi dati' }));
    expect(screen.getByText(/I vecchi dati di questo browser verranno sostituiti da quelli del file/)).toHaveTextContent('I dati del server non cambiano');
    chooseFile([{ id: 'nuovo' }]);
    expect(await screen.findByText(/Vecchi dati ripristinati in questo browser/)).toBeInTheDocument();
    await waitFor(() => expect([...table('products').rows.keys()]).toEqual(['nuovo']));
    expect([...table('cache_products').rows.keys()]).toEqual([1]);
  });

  it('ripristino fallito a metà: i vecchi dati restano, e la pagina lo dice', async () => {
    table('products').seed([{ id: 'a' }, { id: 'b' }]);
    table('recipes').seed([{ id: 'r' }]);
    // Due righe con lo stesso id: il file supera i controlli, il caricamento no.
    table('products').bulkAdd.mockRejectedValueOnce(new Error('products.bulkAdd(): 1 of 2 operations failed'));
    render(<Settings />);
    await screen.findByTestId('legacy-counts');
    chooseFile([{ id: 'z' }, { id: 'z' }]);
    expect(await screen.findByText(/Ripristino non riuscito: i vecchi dati di questo browser non sono cambiati\./)).toBeInTheDocument();
    expect([...table('products').rows.keys()]).toEqual(['a', 'b']);
    expect([...table('recipes').rows.keys()]).toEqual(['r']);
    expect(screen.getByTestId('legacy-counts')).toHaveTextContent('Prodotti: 2');
  });
});
