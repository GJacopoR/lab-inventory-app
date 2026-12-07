/**
 * Local inventory (Dexie `inventoryItems` / `inventoryLots`), kept read-only for Recipes until
 * PR-12 (14F). Since PR-6 the Inventory page reads the backend (`inventoryBackendRepository`)
 * and the local lot/item writes are no longer reachable from the UI: only the development seed
 * writes these tables.
 */
import { db } from './db';
import { InventoryItem, InventoryLot, InventoryMovement, UnitOfMeasure, AllergenTag } from '../domain/inventoryTypes';
import apiClient from '../api/client';

/** Summary of stock movements per document. */
export interface StockByDocument {
  document_id: number;
  document_number: string | null;
  total_in: number;
  total_out: number;
  net_quantity: number;
  movements_count: number;
  last_movement_at: string | null;
}

/** Simple ID generator – uses browser crypto if available. */
export function genId(): string {
  // In node (seed script) crypto.randomUUID may be unavailable, fallback to timestamp.
  // At runtime in the browser this will always exist.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cryptoObj: any = (typeof crypto !== 'undefined' && crypto) || {};
  return typeof cryptoObj.randomUUID === 'function'
    ? cryptoObj.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

/** Aggregated inventory item – used for list view */
export interface AggregatedItem {
  id: string;
  name: string;
  totalQuantity: number;
  unit: string;
  earliestExpiry?: string | null;
  lotCount: number;
}

/**
 * Local (Dexie) inventory items with aggregation – still used by Recipes until PR-12 (14F).
 * The Inventory page no longer uses it: it reads GET /inventory (inventoryBackendRepository).
 */
export async function listAggregatedItems(): Promise<AggregatedItem[]> {
  const items = await db.inventoryItems.toArray();
  const lots = await db.inventoryLots.toArray();
  return items.map((item) => {
    const itemLots = lots.filter((l) => l.itemId === item.id);
    const totalQuantity = itemLots.reduce((sum, l) => sum + l.quantity, 0);
    const expiryDates = itemLots
      .map((l) => l.expiryDate)
      .filter((d): d is string => !!d);
    const earliestExpiry = expiryDates.length
      ? expiryDates.reduce((a, b) => (a < b ? a : b))
      : null;
    return {
      id: item.id,
      name: item.name,
      totalQuantity,
      unit: item.defaultUnit,
      earliestExpiry,
      lotCount: itemLots.length,
    };
  });
}

/** Create a local inventory item – used only by the development seed (not exported, PR-6). */
async function createItem(data: { name: string; sku?: string; defaultUnit: string; notes?: string; labelMetadata?: { labelName?: string; allergenTags: AllergenTag[]; mayContain?: AllergenTag[] } }): Promise<InventoryItem> {
  const now = new Date().toISOString();
  const newItem: InventoryItem = {
    id: genId(),
    name: data.name,
    sku: data.sku,
    defaultUnit: data.defaultUnit as any,
    notes: data.notes,
    labelMetadata: data.labelMetadata,
    createdAt: now,
    updatedAt: now,
  };
  await db.inventoryItems.add(newItem);
  return newItem;
}

/**
 * Create a local lot – used only by the development seed (not exported, PR-6).
 * The Inventory page reads lots from the backend; local lot writes are disabled (audit D06).
 */
async function createLot(params: {
  itemId: string;
  lotNumber?: string;
  quantity: number;
  unit: string;
  expiryDate?: string | null;
  supplier?: string;
  purchaseDocumentRef?: string;
  documentId?: string | null;
}): Promise<InventoryLot> {
  const now = new Date().toISOString();
  const lot: InventoryLot = {
    id: genId(),
    itemId: params.itemId,
    lotNumber: params.lotNumber,
    quantity: params.quantity,
    unit: params.unit as UnitOfMeasure,
    expiryDate: params.expiryDate ?? null,
    supplier: params.supplier,
    purchaseDocumentRef: params.purchaseDocumentRef,
    createdAt: now,
    updatedAt: now,
  };
  await db.inventoryLots.add(lot);
  const movement: InventoryMovement = {
    id: genId(),
    itemId: params.itemId,
    lotId: lot.id,
    type: 'create_lot',
    quantityDelta: params.quantity,
    unit: params.unit as UnitOfMeasure,
    createdAt: now,
    documentId: params.documentId ?? null,
  };
  await db.inventoryMovements.add(movement);
  return lot;
}

/** Get stock summary for a document from the backend API. */
export async function getStockByDocument(documentId: string): Promise<StockByDocument | null> {
  const response = await apiClient.get<StockByDocument>('/movements/stock-by-document', {
    params: { document_id: documentId },
  });
  return response.data;
}

/** Seed demo inventory data – called only if inventory tables are empty */
export async function seedDemoInventory(): Promise<void> {
  const count = await db.inventoryItems.count();
  if (count > 0) return;
  const now = new Date().toISOString();
  // Create items with allergen metadata
  const item1 = await createItem({
    name: 'Farina 00',
    sku: 'FAR-00',
    defaultUnit: 'kg',
    labelMetadata: { labelName: 'Farina di frumento', allergenTags: ['cereals_containing_gluten'], mayContain: [] },
  });
  const item2 = await createItem({
    name: 'Zucchero',
    sku: 'ZUC',
    defaultUnit: 'kg',
    labelMetadata: { labelName: 'Zucchero semolato', allergenTags: [], mayContain: [] },
  });
  const item3 = await createItem({
    name: 'Uova',
    sku: 'UOV',
    defaultUnit: 'pz',
    labelMetadata: { labelName: 'Uova', allergenTags: ['eggs'], mayContain: [] },
  });
  const item4 = await createItem({
    name: 'Latte intero',
    sku: 'LAT',
    defaultUnit: 'l',
    labelMetadata: { labelName: 'Latte intero', allergenTags: ['milk'], mayContain: [] },
  });

  const addDays = (d: number) => new Date(Date.now() + d * 24 * 60 * 60 * 1000).toISOString();
  // Use createLot to add lots (which also records movements)
  await createLot({ itemId: item1.id, quantity: 100, unit: 'kg', expiryDate: addDays(180), supplier: 'Fornitore Uno' });
  await createLot({ itemId: item2.id, quantity: 80, unit: 'kg', expiryDate: addDays(200), supplier: 'Fornitore Due' });
  await createLot({ itemId: item3.id, quantity: 200, unit: 'pz', expiryDate: addDays(30), supplier: 'Fornitore Uno' });
}
