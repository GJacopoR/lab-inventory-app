import Dexie, { Table } from 'dexie';
import {
  Supplier,
  Product,
  InventoryLot,
  InventoryMovement,
  ProductListItem,
  SupplierListItem,
  LotListItem,
  MovementListItem,
  DocumentListItem,
} from '../models';
import { Document } from '../domain/documentTypes';
import { Recipe as DomainRecipe, RecipeIngredient as DomainRecipeIngredient, ProductionBatch as DomainProductionBatch, RecipePreparation as DomainRecipePreparation } from '../domain/recipeTypes';
import { InventoryItem, InventoryLot as DomainInventoryLot, InventoryMovement as DomainInventoryMovement, UnitOfMeasure } from '../domain/inventoryTypes';

/**
 * Dexie database definition.
 *
 * Version 1 contains the legacy local tables. Version 2 (PR-5, audit D05/D29):
 * - adds the read-only cache of backend entities in separate `cache_*` tables
 *   (keyed by the backend numeric id, rows in the backend list shape). The legacy
 *   tables `suppliers`, `products`, `lots`, `movements`, `documents` are no longer
 *   written by the backend repositories: they keep the pre-backend local data used
 *   by the migration page and the JSON backup;
 * - drops the `users` table (demo password hashes; login is server-side).
 */
export class LabInventoryDB extends Dexie {
  // Legacy local tables (pre-backend data, never written by backend repositories)
  suppliers!: Table<Supplier, string>;
  products!: Table<Product, string>;
  lots!: Table<InventoryLot, string>;
  movements!: Table<InventoryMovement, string>;
  // New recipe tables
  recipes!: Table<DomainRecipe, string>;
  recipeIngredients!: Table<DomainRecipeIngredient, string>;
  productionBatches!: Table<DomainProductionBatch, string>;
  recipePreparations!: Table<DomainRecipePreparation, string>;
  // New inventory tables
  inventoryItems!: Table<InventoryItem, string>;
  inventoryLots!: Table<DomainInventoryLot, string>;
  inventoryMovements!: Table<DomainInventoryMovement, string>;
  // New documents table
  documents!: Table<Document, string>;
  // Read-only cache of backend entities (PostgreSQL is the source of truth)
  cache_products!: Table<ProductListItem, number>;
  cache_suppliers!: Table<SupplierListItem, number>;
  cache_lots!: Table<LotListItem, number>;
  cache_movements!: Table<MovementListItem, number>;
  cache_documents!: Table<DocumentListItem, number>;

  constructor() {
    super('lab-inventory-db');
    this.version(1).stores({
      // version 1 – initial schema (productId not indexed in movements)

      users: 'id, username, role', // index role for permission checks
      suppliers: 'id, name',
      products: 'id, name, unit, defaultSupplierId', // index supplierId
      lots: 'id, productId, expiryDate', // index productId & expiryDate (used as expiresAt)
      movements: 'id, lotId, type, timestamp', // timestamp index for history
      // Recipe tables (combined) - defined later
      // Inventory tables
      inventoryItems: 'id, name, defaultUnit',
      inventoryLots: 'id, itemId, expiryDate',
      inventoryMovements: 'id, itemId, lotId, type, createdAt',
      // Recipe tables (combined)
      recipes: 'id, name, expectedYield, yieldUnit, createdAt, updatedAt',
      recipeIngredients: 'id, recipeId, inventoryItemId, quantity, unit',
      productionBatches: 'id, recipeId, producedQuantity, producedUnit, notes, createdAt',
      recipePreparations: 'id, recipeId, lotCode, producedAt, expiresAt, createdAt',
      // Documents table
      documents: 'id, fileName, createdAt'
    });
    // version 2 – backend cache in separate tables; users table removed (D05, D29).
    // Legacy tables are carried over unchanged.
    this.version(2).stores({
      users: null,
      cache_products: 'id, name, defaultSupplierId',
      cache_suppliers: 'id, name',
      cache_lots: 'id, product_id, supplier_id, expiry_date',
      cache_movements: 'id, product_id, lot_id, type',
      cache_documents: 'id, status',
    });
  }
}

// Export a singleton instance so every part of the app shares the same DB.
export const db = new LabInventoryDB();

// ---------------------------------------------------------------------------
// Seed‑on‑first‑launch helper – called once the DB is opened.
// ---------------------------------------------------------------------------
import { seedIfEmpty } from '../seeds/seedData';
import { seedDemoInventory } from './inventoryRepository';

/**
 * Open the DB and, only in development builds (`import.meta.env.DEV`), seed the
 * demo data on empty tables (audit D29). Production builds never seed.
 * Intended to be called once at app start (`main.tsx`).
 */
export async function initDb(seedDemo: boolean = import.meta.env.DEV): Promise<void> {
  await db.open();
  if (!seedDemo) return;
  await seedIfEmpty();
  await seedDemoInventory();
}
