/**
 * Migration: Dexie (IndexedDB) → PostgreSQL (backend).
 *
 * Reads suppliers and products from the local Dexie cache, compares them
 * against the backend, and creates only the records that are surely new.
 * Never overwrites, never deletes, never modifies Dexie records.
 *
 * The migration is idempotent: re-running it will find already-created
 * records in the backend and mark them as "already present" instead of
 * creating duplicates. Backend list responses are snake_case and are mapped
 * with the repository mappers before comparing (audit D15). The demo seed
 * records (development builds only) are recognised and skipped.
 *
 * Source: the legacy Dexie tables `suppliers` and `products`, which the
 * backend repositories no longer overwrite (their cache lives in `cache_*`).
 *
 * Report is saved to localStorage under key 'migration-report'. No secrets
 * or tokens are stored in the report.
 */

import apiClient from '../api/client';
import { db } from './db';
import type { SupplierListItem, ProductListItem } from '../models';
import { fetchAllPages } from './cacheSync';
import { mapProductListItem } from './productRepository';
import { mapSupplierListItem } from './supplierRepository';
import { isSeedProduct, isSeedSupplier } from '../seeds/seedData';

const SUPPLIERS_API = '/suppliers';
const PRODUCTS_API = '/products';

const REPORT_KEY = 'migration-report';

/** Normalizza un nome per il confronto: trim + lowercase. */
function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

/** Legge tutti i fornitori dal backend (tutte le pagine) nel formato del frontend. */
async function fetchAllSuppliersFromBackend(): Promise<SupplierListItem[]> {
  return (await fetchAllPages<unknown>(SUPPLIERS_API)).map(mapSupplierListItem);
}

/**
 * Legge tutti i prodotti dal backend (tutte le pagine) mappando `default_unit` e
 * `default_supplier_id` in camelCase: senza mappatura il confronto non trovava mai
 * il prodotto e la migrazione lo ricreava a ogni esecuzione (audit D15).
 */
async function fetchAllProductsFromBackend(): Promise<ProductListItem[]> {
  return (await fetchAllPages<unknown>(PRODUCTS_API)).map(mapProductListItem);
}

export interface MigrationReport {
  timestamp: string;
  suppliersExamined: number;
  productsExamined: number;
  suppliersCreated: number;
  suppliersAlreadyPresent: number;
  productsCreated: number;
  productsAlreadyPresent: number;
  /** Demo seed records (development builds only) skipped, never sent to the backend. */
  suppliersSeedSkipped: number;
  productsSeedSkipped: number;
  conflicts: Array<{
    entity: 'supplier' | 'product';
    name: string;
    reason: string;
  }>;
  errors: Array<{
    entity: 'supplier' | 'product';
    name: string;
    message: string;
  }>;
  durationMs: number;
}

function emptyReport(): MigrationReport {
  return {
    timestamp: new Date().toISOString(),
    suppliersExamined: 0,
    productsExamined: 0,
    suppliersCreated: 0,
    suppliersAlreadyPresent: 0,
    productsCreated: 0,
    productsAlreadyPresent: 0,
    suppliersSeedSkipped: 0,
    productsSeedSkipped: 0,
    conflicts: [],
    errors: [],
    durationMs: 0,
  }
}

/**
 * Esegue la migrazione Dexie → PostgreSQL per suppliers e products.
 * Restituisce il report e lo salva in localStorage.
 */
export async function runMigration(): Promise<MigrationReport> {
  const start = Date.now();
  const report = emptyReport();

  try {
    // 1. Leggi i fornitori da Dexie (cache locale, sola lettura).
    const dexieSuppliers = await db.suppliers.toArray();
    report.suppliersExamined = dexieSuppliers.length;

    // 2. Leggi tutti i fornitori già presenti nel backend.
    const backendSuppliers = await fetchAllSuppliersFromBackend();
    const backendByName = new Map<string, SupplierListItem[]>();
    for (const s of backendSuppliers) {
      const key = normalizeName(s.name);
      const existing = backendByName.get(key);
      if (existing) existing.push(s);
      else backendByName.set(key, [s]);
    }

    // 3. Per ogni fornitore Dexie: salta il seed demo, crea se assente, conflitto se ambiguo.
    for (const s of dexieSuppliers) {
      if (isSeedSupplier(s)) {
        report.suppliersSeedSkipped++;
        continue;
      }
      const key = normalizeName(s.name);
      const matches = backendByName.get(key);
      if (!matches || matches.length === 0) {
        try {
          await apiClient.post(SUPPLIERS_API, { name: s.name, contact: s.contact });
          report.suppliersCreated++;
        } catch (err: any) {
          report.errors.push({
            entity: 'supplier',
            name: s.name,
            message: err?.response?.data?.detail || err?.message || String(err),
          });
        }
      } else if (matches.length === 1) {
        report.suppliersAlreadyPresent++;
      } else {
        report.conflicts.push({
          entity: 'supplier',
          name: s.name,
          reason: `Multiple backend matches (${matches.length}) for normalized name '${key}'`,
        });
      }
    }

    // Dopo aver creato i fornitori, rifetchiamo la lista completa dal backend
    // così i prodotti possono fare riferimento ai fornitori appena creati.
    const refreshedSuppliers = await fetchAllSuppliersFromBackend();
    const backendByNameRefreshed = new Map<string, SupplierListItem[]>();
    for (const s of refreshedSuppliers) {
      const key = normalizeName(s.name);
      const existing = backendByNameRefreshed.get(key);
      if (existing) existing.push(s);
      else backendByNameRefreshed.set(key, [s]);
    }

    // 4. Leggi i prodotti da Dexie.
    const dexieProducts = await db.products.toArray();
    report.productsExamined = dexieProducts.length;

    // 5. Leggi tutti i prodotti già presenti nel backend.
    const backendProducts = await fetchAllProductsFromBackend();
    const backendProductsByName = new Map<string, ProductListItem[]>();
    for (const p of backendProducts) {
      const key = `${normalizeName(p.name)}|${(p.defaultUnit ?? '').trim().toLowerCase()}`;
      const existing = backendProductsByName.get(key);
      if (existing) existing.push(p);
      else backendProductsByName.set(key, [p]);
    }

    // 6. Per ogni prodotto Dexie: crea se assente, conflitto se ambiguo o fornitore non mappabile.
    for (const p of dexieProducts) {
      // Mappa defaultSupplierId Dexie (string uuid) → nome supplier nel backend.
      const dexieSupplier = p.defaultSupplierId
        ? dexieSuppliers.find((s) => s.id === p.defaultSupplierId)
        : undefined;
      if (isSeedProduct(p, dexieSupplier)) {
        report.productsSeedSkipped++;
        continue;
      }
      const supplierName: string | undefined = dexieSupplier?.name;

      if (!supplierName) {
        report.conflicts.push({
          entity: 'product',
          name: p.name,
          reason: `Default supplier '${p.defaultSupplierId ?? 'none'}' not found in Dexie suppliers`,
        });
        continue;
      }

      const supplierKey = normalizeName(supplierName);
      const supplierMatches = backendByNameRefreshed.get(supplierKey);
      if (!supplierMatches || supplierMatches.length === 0) {
        report.conflicts.push({
          entity: 'product',
          name: p.name,
          reason: `Supplier '${supplierName}' not present in backend`,
        });
        continue;
      }
      if (supplierMatches.length > 1) {
        report.conflicts.push({
          entity: 'product',
          name: p.name,
          reason: `Multiple backend matches for supplier '${supplierName}'`,
        });
        continue;
      }
      const backendSupplierId = supplierMatches[0].id;

      const productMatches = backendProductsByName.get(
        `${normalizeName(p.name)}|${(p.unit ?? '').trim().toLowerCase()}`
      );
      // Filtra per supplier.
      const sameSupplier = productMatches?.filter((pm) => pm.defaultSupplierId === backendSupplierId) ?? [];

      if (sameSupplier.length === 0) {
        try {
          await apiClient.post(PRODUCTS_API, {
            name: p.name,
            sku: undefined,
            default_unit: p.unit,
            default_supplier_id: backendSupplierId,
          });
          report.productsCreated++;
        } catch (err: any) {
          report.errors.push({
            entity: 'product',
            name: p.name,
            message: err?.response?.data?.detail || err?.message || String(err),
          });
        }
      } else if (sameSupplier.length === 1) {
        report.productsAlreadyPresent++;
      } else {
        report.conflicts.push({
          entity: 'product',
          name: p.name,
          reason: `Multiple backend product matches for name '${p.name}' and supplier '${supplierName}'`,
        });
      }
    }
  } catch (err: any) {
    report.errors.push({
      entity: 'supplier',
      name: 'migration',
      message: err?.message || String(err),
    });
  }

  report.durationMs = Date.now() - start;

  // Salva il report in localStorage (nessun segreto).
  try {
    localStorage.setItem(REPORT_KEY, JSON.stringify(report, null, 2));
  } catch {
    // localStorage potrebbe non essere disponibile in alcuni ambienti.
  }

  return report;
}

/** Legge l'ultimo report di migrazione salvato in localStorage. */
export function getLastMigrationReport(): MigrationReport | null {
  try {
    const raw = localStorage.getItem(REPORT_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as MigrationReport;
  } catch {
    return null;
  }
}

/** Cancella il report di migrazione da localStorage. */
export function clearMigrationReport(): void {
  try {
    localStorage.removeItem(REPORT_KEY);
  } catch {
    /* ignora */
  }
}