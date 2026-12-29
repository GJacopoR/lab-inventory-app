/**
 * Domain models for the Lab Inventory PWA.
 * All models are simple TypeScript interfaces that match the Dexie schema.
 * The app is Italian‑first, so sample data will be in Italian.
 */

import type { AllergenTag } from './domain/inventoryTypes';

export type Role = 'admin' | 'operatore' | 'lettura';

export interface User {
  id: string; // uuid
  username: string;
  passwordHash: string; // bcrypt hash (local‑only security)
  role: Role;
}

export interface Supplier {
  id: string;
  name: string;
  contact?: string;
}

export interface Product {
  id: string;
  name: string;
  unit: string; // e.g. "kg", "l", "pz"
  defaultSupplierId?: string;
}

export interface InventoryLot {
  id: string;
  productId: string;
  supplierId?: string;
  quantity: number;
  expiryDate: string; // ISO string
  lotNumber: string;
  createdAt: string; // ISO string
}

export type MovementType = 'in' | 'out' | 'adjust' | 'production';

export interface InventoryMovement {
  id: string;
  lotId: string;
  productId: string; // direct reference for reporting
  type: MovementType;
  quantity: number;
  timestamp: string; // ISO string
  note?: string;
  userId: string;
}

export interface RecipeIngredient {
  productId: string;
  quantity: number;
  unit: string;
}

export interface Recipe {
  id: string;
  name: string;
  ingredients: RecipeIngredient[]; // stored as JSON string in Dexie
  yieldQuantity: number;
  yieldUnit: string;
  allergens?: string[];
}

/** Supplier — mirrors backend /api/v1/suppliers entity. Source of truth: PostgreSQL. */
export interface SupplierDto {
  id: number;
  name: string;
  contact?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Product — mirrors backend /api/v1/products entity. Source of truth: PostgreSQL. */
export interface ProductDto {
  id: number;
  name: string;
  sku?: string;
  defaultUnit: string;
  defaultSupplierId?: number;
  createdAt?: string;
  updatedAt?: string;
  /** Solo nelle risposte del server, mai nella cache (D68). */
  allergens?: AllergenTag[];
  mayContain?: AllergenTag[];
  /** Assente = allergeni da verificare (D49). */
  allergensVerifiedAt?: string;
  /** Ha lotti o movimenti: il server rifiuta un'altra unità. Assente (server precedente) = da trattare come bloccata. */
  unitLocked?: boolean;
}

/** Paginated/supplier list item used by UI list views. */
export interface SupplierListItem {
  id: number;
  name: string;
  contact?: string;
}

/** Product list item used by UI list views. */
export interface ProductListItem {
  id: number;
  name: string;
  sku?: string;
  defaultUnit: string;
  defaultSupplierId?: number;
  /** Solo nelle risposte del server, mai nella cache (D68). */
  defaultSupplierName?: string;
  allergens?: AllergenTag[];
  mayContain?: AllergenTag[];
  /** Assente = allergeni da verificare (D49). */
  allergensVerifiedAt?: string;
}

/** Lot — mirrors backend /api/v1/lots entity. Source of truth: PostgreSQL. */
export interface LotDto {
  id: number;
  product_id: number;
  supplier_id?: number;
  quantity: number;
  expiry_date?: string;
  lot_number: string;
  created_at?: string;
  updated_at?: string;
}

/** Lot list item used by UI list views. */
export interface LotListItem {
  id: number;
  product_id: number;
  supplier_id?: number;
  quantity: number;
  expiry_date?: string;
  lot_number: string;
  /** Solo nelle risposte del server, mai nella cache (D68). */
  no_expiry?: boolean;
  supplier_name?: string;
}

/** Input for creating a lot. */
export interface LotCreateInput {
  product_id: number;
  supplier_id?: number;
  quantity: number;
  expiry_date?: string;
  lot_number: string;
}

/** Movement — mirrors backend /api/v1/movements entity. Source of truth: PostgreSQL. */
export interface MovementDto {
  id: number;
  product_id: number;
  supplier_id?: number;
  lot_id?: number;
  type: string;
  quantity: number;
  note?: string;
  created_at?: string;
  updated_at?: string;
}

/** Movement list item used by UI list views. */
export interface MovementListItem {
  id: number;
  product_id: number;
  supplier_id?: number;
  lot_id?: number;
  type: string;
  quantity: number;
  note?: string;
  created_at?: string;
  /** Nomi già pronti nella risposta di `GET /movements` (D52); assenti nelle righe di cache. */
  product_name?: string;
  product_unit?: string;
  lot_number?: string;
  supplier_name?: string;
  /** Chi l'ha registrato; assente = sconosciuto. */
  created_by_name?: string;
  /** Annullamento (D67): con `voided_at` la riga resta in elenco ma non conta nella giacenza. */
  voided_at?: string;
  voided_by_name?: string;
  void_reason?: string;
}

/** Input for creating a movement. */
export interface MovementCreateInput {
  product_id: number;
  supplier_id?: number;
  lot_id?: number;
  type: string;
  quantity: number;
  /** Unità mostrata accanto alla quantità (D70): se intanto è cambiata il server rifiuta il movimento. */
  unit?: string;
  note?: string;
}

/** Document — mirrors backend /api/v1/documents entity. Source of truth: PostgreSQL. */
export interface DocumentDto {
  id: number;
  file_name: string;
  stored_filename?: string;
  storage_path?: string;
  mime_type?: string;
  file_size?: number;
  file_hash?: string;
  status: string;
  created_at?: string;
  updated_at?: string;
}

/** Document list item used by UI list views. */
export interface DocumentListItem {
  id: number;
  file_name: string;
  status: string;
  created_at?: string;
  updated_at?: string;
  file_name_original?: string;
  stored_filename?: string;
  file_size?: number;
  mime_type?: string;
  storage_path?: string;
  file_hash?: string;
}

/** Storage info for a document file, returned by /api/v1/documents/{id}/file metadata. */
export interface StorageInfo {
  id: number;
  file_name: string;
  storage_path: string;
  mime_type: string;
  file_size: number;
  file_hash: string;
  status: string;
  created_at?: string;
  updated_at?: string;
}

/** Filter options for document listing. */
export interface DocumentFilter {
  search?: string;
  skip?: number;
  limit?: number;
}

/** Filter options for document listing. */
export interface DocumentFilter {
  search?: string;
  skip?: number;
  limit?: number;
}

/** Filter options for product listing. */
export interface ProductFilter {
  search?: string;
  supplierId?: number;
  /** Ordine per nome; assente = per id. */
  order?: 'name';
  /** Solo i prodotti con gli allergeni da verificare. */
  allergensUnverified?: boolean;
  skip?: number;
  limit?: number;
}

export interface ProductionBatch {
  id: string;
  recipeId: string;
  producedLotId: string;
  quantity: number;
  timestamp: string;
  userId: string;
}
