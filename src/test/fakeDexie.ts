/**
 * Finto Dexie in memoria per i test vitest (jsdom non ha IndexedDB e il progetto non
 * dipende da fake-indexeddb). Implementa solo i metodi di tabella usati dai repository:
 * get, put, bulkPut, bulkAdd, delete, bulkDelete, clear, count, toArray,
 * orderBy(...).toArray, toCollection().primaryKeys e db.transaction.
 * Ogni metodo è un `vi.fn` che esegue l'operazione reale, così i test possono sia
 * controllare lo stato delle tabelle sia verificare quali metodi sono stati chiamati.
 */
import { vi, type Mock } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fn = Mock<any[], any>;

type Key = string | number;
type Row = { id: Key } & Record<string, unknown>;

export interface FakeTable {
  rows: Map<Key, Row>;
  db: FakeDb;
  get: Fn;
  put: Fn;
  bulkPut: Fn;
  bulkAdd: Fn;
  delete: Fn;
  bulkDelete: Fn;
  clear: Fn;
  count: Fn;
  toArray: Fn;
  orderBy: Fn;
  toCollection: Fn;
  /** Riempie la tabella senza registrare chiamate (preparazione del test). */
  seed: (rows: Row[]) => void;
  /** Svuota la tabella e azzera i contatori delle chiamate. */
  reset: () => void;
}

export interface FakeDb {
  transaction: Fn;
  [table: string]: FakeTable | Fn;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

function sortRows(rows: Row[], key: string): Row[] {
  return [...rows].sort((a, b) => {
    const x = a[key] as Key;
    const y = b[key] as Key;
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

function createFakeTable(db: FakeDb): FakeTable {
  const rows = new Map<Key, Row>();
  const table: FakeTable = {
    rows,
    db,
    get: vi.fn(async (id: Key) => (rows.has(id) ? clone(rows.get(id)) : undefined)),
    put: vi.fn(async (row: Row) => { rows.set(row.id, clone(row)); return row.id; }),
    bulkPut: vi.fn(async (list: Row[]) => { for (const r of list) rows.set(r.id, clone(r)); }),
    bulkAdd: vi.fn(async (list: Row[]) => {
      for (const r of list) {
        if (rows.has(r.id)) throw new Error(`ConstraintError: key ${String(r.id)} already exists`);
      }
      for (const r of list) rows.set(r.id, clone(r));
      return list.at(-1)?.id; // come Dexie: l'ultima chiave, undefined se la lista è vuota
    }),
    delete: vi.fn(async (id: Key) => { rows.delete(id); }),
    bulkDelete: vi.fn(async (ids: Key[]) => { for (const id of ids) rows.delete(id); }),
    clear: vi.fn(async () => { rows.clear(); }),
    count: vi.fn(async () => rows.size),
    toArray: vi.fn(async () => clone([...rows.values()])),
    orderBy: vi.fn((key: string) => ({
      toArray: async () => clone(sortRows([...rows.values()], key)),
    })),
    toCollection: vi.fn(() => ({
      primaryKeys: async () => [...rows.keys()],
    })),
    seed: (list: Row[]) => { for (const r of list) rows.set(r.id, clone(r)); },
    reset: () => {
      rows.clear();
      for (const fn of [table.get, table.put, table.bulkPut, table.bulkAdd, table.delete,
        table.bulkDelete, table.clear, table.count, table.toArray, table.orderBy, table.toCollection]) {
        fn.mockClear();
      }
    },
  };
  return table;
}

/**
 * Crea un finto db con le tabelle indicate; `transaction(mode, tables..., fn)` esegue `fn` e, come
 * Dexie, se `fn` fallisce rimette le tabelle com'erano.
 */
export function createFakeDb(tableNames: string[]): FakeDb {
  const db = {
    transaction: vi.fn(async (...args: unknown[]) => {
      const fn = args[args.length - 1];
      if (typeof fn !== 'function') return undefined;
      const before = tableNames.map((name) => [db[name] as FakeTable, new Map((db[name] as FakeTable).rows)] as const);
      try {
        return await (fn as () => unknown)();
      } catch (err) {
        for (const [table, rows] of before) {
          table.rows.clear();
          rows.forEach((row, id) => table.rows.set(id, row));
        }
        throw err;
      }
    }),
  } as FakeDb;
  for (const name of tableNames) db[name] = createFakeTable(db);
  return db;
}

/** Svuota tutte le tabelle del finto db e azzera i contatori. */
export function resetFakeDb(db: FakeDb): void {
  for (const value of Object.values(db)) {
    if (value && typeof value === 'object' && 'reset' in value) (value as FakeTable).reset();
  }
  db.transaction.mockClear();
}
