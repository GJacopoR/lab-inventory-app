import { db } from '../repositories/db';
import { Supplier, Product, InventoryLot } from '../models';

/** Simple ID generator – uses the browser's crypto API when available. */
function genId(): string {
  return (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

/**
 * Demo suppliers and products seeded in development builds only (audit D29).
 * Exported so the Dexie → backend migration can recognise and skip them (audit D15).
 */
export const SEED_SUPPLIERS: ReadonlyArray<{ name: string; contact: string }> = [
  { name: 'Fornitore Uno', contact: 'info@fornitore1.it' },
  { name: 'Fornitore Due', contact: 'contatti@fornitore2.it' },
];

/** `supplier` is the index in SEED_SUPPLIERS. */
export const SEED_PRODUCTS: ReadonlyArray<{ name: string; unit: string; supplier: number }> = [
  { name: 'Farina 00', unit: 'kg', supplier: 0 },
  { name: 'Zucchero', unit: 'kg', supplier: 1 },
  { name: 'Uova', unit: 'pz', supplier: 0 },
  { name: 'Latte intero', unit: 'l', supplier: 1 },
];

/** True if the legacy supplier is one of the demo seed records (same name and contact). */
export function isSeedSupplier(s: { name: string; contact?: string }): boolean {
  return SEED_SUPPLIERS.some((seed) => seed.name === s.name && seed.contact === (s.contact ?? ''));
}

/**
 * True if the legacy product is one of the demo seed records: same name and unit,
 * and its default supplier is the matching seed supplier.
 */
export function isSeedProduct(
  p: { name: string; unit?: string },
  supplier: { name: string; contact?: string } | undefined,
): boolean {
  return SEED_PRODUCTS.some((seed) => {
    const seedSupplier = SEED_SUPPLIERS[seed.supplier];
    return seed.name === p.name
      && seed.unit === (p.unit ?? '')
      && supplier !== undefined
      && seedSupplier.name === supplier.name
      && seedSupplier.contact === (supplier.contact ?? '');
  });
}

/**
 * Seed the legacy demo suppliers, products and lots when those tables are empty.
 * Called by `initDb` in development builds only. No users are seeded: login is
 * server-side and the local `users` table was removed (Dexie v2).
 */
export async function seedIfEmpty(): Promise<void> {
  const existing = (await db.suppliers.count()) + (await db.products.count());
  if (existing > 0) return;

  const suppliers: Supplier[] = SEED_SUPPLIERS.map((s) => ({ id: genId(), name: s.name, contact: s.contact }));
  const products: Product[] = SEED_PRODUCTS.map((p) => ({
    id: genId(),
    name: p.name,
    unit: p.unit,
    defaultSupplierId: suppliers[p.supplier].id,
  }));

  const today = new Date();
  const addDays = (d: number) => new Date(today.getTime() + d * 24 * 60 * 60 * 1000);
  const lots: InventoryLot[] = [
    {
      id: genId(),
      productId: products[0].id,
      supplierId: suppliers[0].id,
      quantity: 100,
      expiryDate: addDays(180).toISOString(),
      lotNumber: 'FAR-001',
      createdAt: today.toISOString(),
    },
    {
      id: genId(),
      productId: products[1].id,
      supplierId: suppliers[1].id,
      quantity: 80,
      expiryDate: addDays(200).toISOString(),
      lotNumber: 'ZUC-022',
      createdAt: today.toISOString(),
    },
    {
      id: genId(),
      productId: products[2].id,
      supplierId: suppliers[0].id,
      quantity: 200,
      expiryDate: addDays(30).toISOString(),
      lotNumber: 'UOV-07',
      createdAt: today.toISOString(),
    },
  ];

  await db.transaction('rw', [db.suppliers, db.products, db.lots], async () => {
    await db.suppliers.bulkAdd(suppliers);
    await db.products.bulkAdd(products);
    await db.lots.bulkAdd(lots);
  });
}
