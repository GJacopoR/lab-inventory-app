// D29: il seed demo gira solo nelle build di sviluppo; Dexie v2 non ha più la tabella users.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../seeds/seedData', () => ({ seedIfEmpty: vi.fn(async () => undefined) }));
vi.mock('./inventoryRepository', () => ({ seedDemoInventory: vi.fn(async () => undefined) }));

import { db, initDb } from './db';
import { seedIfEmpty } from '../seeds/seedData';
import { seedDemoInventory } from './inventoryRepository';

beforeEach(() => {
  vi.clearAllMocks();
  // jsdom non ha IndexedDB: si verifica solo la logica di initDb.
  vi.spyOn(db, 'open').mockResolvedValue(db as never);
});

describe('initDb', () => {
  it('build di produzione: apre il DB senza seed demo', async () => {
    await initDb(false);
    expect(db.open).toHaveBeenCalledTimes(1);
    expect(seedIfEmpty).not.toHaveBeenCalled();
    expect(seedDemoInventory).not.toHaveBeenCalled();
  });

  it('build di sviluppo: esegue il seed demo sulle tabelle vuote', async () => {
    await initDb(true);
    expect(seedIfEmpty).toHaveBeenCalledTimes(1);
    expect(seedDemoInventory).toHaveBeenCalledTimes(1);
  });
});

describe('schema Dexie v2', () => {
  it('ha le tabelle cache_* separate dalle legacy e non ha più users', () => {
    const names = db.tables.map((t) => t.name);
    for (const t of ['cache_products', 'cache_suppliers', 'cache_lots', 'cache_movements', 'cache_documents',
      'products', 'suppliers', 'lots', 'movements', 'documents']) {
      expect(names).toContain(t);
    }
    expect(names).not.toContain('users');
    expect(db.verno).toBe(2);
  });
});
