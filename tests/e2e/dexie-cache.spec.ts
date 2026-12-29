/**
 * E2E PR-5 (audit D05, D15, D29): cache Dexie sicura e migrazione idempotente.
 *
 * Gira su IndexedDB reale (Chromium) contro lo stack E2E isolato:
 *   - PostgreSQL 55433 (inventory_e2e), backend 8010, frontend 5174 (build di sviluppo).
 *
 * Scenari:
 *  1. Dexie v2: tabelle cache_* presenti, tabella users rimossa.
 *  2. Le tabelle legacy (suppliers, products, lots, movements, documents) restano intatte
 *     dopo aver visitato Movimenti e Documenti; la cache dei documenti (la pagina usa
 *     fetchAll) contiene esattamente gli id del backend, tutte le pagine; le cache di
 *     prodotti, fornitori, lotti e movimenti (una richiesta) contengono solo id del backend.
 *  3. Migrazione eseguita due volte: il primo run crea il fornitore e il prodotto legacy,
 *     il secondo non crea nulla; conteggio via API = 1 per ciascuno; il seed demo è ignorato.
 *
 * Credenziali: password dell'admin E2E letta da .env.e2e a runtime (mai stampata).
 */
import { test, expect, type Page } from '@playwright/test';
const path = require('path');

const E2E_ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || 'e2e-admin@local.test';

function loadEnvPassword(): string | undefined {
  const fs = require('fs');
  const envPath = path.join(__dirname, '../../.env.e2e');
  if (!fs.existsSync(envPath)) return undefined;
  const content = fs.readFileSync(envPath, 'utf8');
  const m = content.match(/^E2E_ADMIN_PASSWORD=(.*)$/m);
  return m ? m[1] : undefined;
}

const E2E_ADMIN_PASSWORD = loadEnvPassword() || process.env.E2E_ADMIN_PASSWORD;
if (!E2E_ADMIN_PASSWORD) {
  throw new Error('E2E_ADMIN_PASSWORD non impostato. Esegui prima: npm run e2e:env:up');
}

const FRONTEND_BASE = 'http://localhost:5174';
const BACKEND_BASE = 'http://localhost:8010';
const DB_NAME = 'lab-inventory-db';
const LEGACY_STORES = ['suppliers', 'products', 'lots', 'movements', 'documents'];
const CACHE_STORES = ['cache_products', 'cache_suppliers', 'cache_lots', 'cache_movements', 'cache_documents'];

async function login(page: Page) {
  await page.goto(`${FRONTEND_BASE}/`);
  await expect(page.locator('input[type="text"]')).toBeVisible({ timeout: 10000 });
  await page.fill('input[type="text"]', E2E_ADMIN_EMAIL);
  await page.fill('input[type="password"]', E2E_ADMIN_PASSWORD as string);
  await page.click('button:has-text("Entra")');
  await expect(page).toHaveURL(/.*\/dashboard/, { timeout: 15000 });
}

async function getAccessToken(): Promise<string> {
  const res = await fetch(`${BACKEND_BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: E2E_ADMIN_EMAIL, password: E2E_ADMIN_PASSWORD }),
  });
  expect(res.status).toBe(200);
  return (await res.json()).access_token;
}

/** Tutte le righe di una lista del backend (pagine da 100). */
async function apiListAll(token: string, entity: string, search?: string): Promise<any[]> {
  const all: any[] = [];
  for (let skip = 0; ; skip += 100) {
    const qs = new URLSearchParams({ skip: String(skip), limit: '100' });
    if (search) qs.set('search', search);
    const res = await fetch(`${BACKEND_BASE}/api/v1/${entity}?${qs}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status, `GET ${entity}`).toBe(200);
    const page = await res.json();
    all.push(...page);
    if (page.length < 100) return all;
  }
}

/** Navigazione client-side (il token di accesso vive in memoria: niente page.goto). */
async function apiPost(token: string, entity: string, body: Record<string, unknown>): Promise<any> {
  const res = await fetch(`${BACKEND_BASE}/api/v1/${entity}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  expect(res.status, `POST /${entity}`).toBe(201);
  return res.json();
}

async function navigate(page: Page, to: string, heading: string) {
  await page.evaluate((url) => {
    window.history.pushState({}, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, to);
  await expect(page.locator(`h1:has-text("${heading}")`).first()).toBeVisible({ timeout: 15000 });
}

/** Attende che Dexie abbia aperto (e aggiornato) il DB, poi restituisce i nomi degli store. */
async function waitForDexie(page: Page): Promise<string[]> {
  let names: string[] = [];
  await expect.poll(async () => {
    names = await page.evaluate(async (dbName) => {
      const dbs = await indexedDB.databases();
      if (!dbs.some((d) => d.name === dbName)) return [];
      return new Promise<string[]>((resolve, reject) => {
        const req = indexedDB.open(dbName);
        req.onsuccess = () => {
          const list = Array.from(req.result.objectStoreNames);
          req.result.close();
          resolve(list);
        };
        req.onerror = () => reject(req.error);
      });
    }, DB_NAME);
    return names.includes('cache_products');
  }, { timeout: 15000 }).toBe(true);
  return names;
}

/** Legge tutte le righe degli store indicati (IndexedDB reale, connessione chiusa subito). */
async function readStores(page: Page, stores: string[]): Promise<Record<string, any[]>> {
  return page.evaluate(async ({ dbName, stores }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const out: Record<string, any[]> = {};
    for (const s of stores) {
      out[s] = await new Promise<any[]>((resolve, reject) => {
        const q = db.transaction(s).objectStore(s).getAll();
        q.onsuccess = () => resolve(q.result);
        q.onerror = () => reject(q.error);
      });
    }
    db.close();
    return out;
  }, { dbName: DB_NAME, stores });
}

/** Scrive righe in uno store legacy, come farebbe una versione pre-backend dell'app. */
async function putLegacy(page: Page, store: string, rows: any[]) {
  await page.evaluate(async ({ dbName, store, rows }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      for (const r of rows) tx.objectStore(store).put(r);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, { dbName: DB_NAME, store, rows });
}

const ids = (rows: any[]) => rows.map((r) => r.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

test.describe('E2E PR-5 - Cache Dexie sicura e migrazione idempotente', () => {
  let token: string;

  test.beforeAll(async () => {
    token = await getAccessToken();
  });

  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
  });

  test('E2E-CACHE-01. Dexie v2: tabelle cache_* presenti, tabella users rimossa', async ({ page }) => {
    await login(page);
    const stores = await waitForDexie(page);
    for (const s of [...CACHE_STORES, ...LEGACY_STORES]) expect(stores, s).toContain(s);
    expect(stores).not.toContain('users');
  });

  test('E2E-CACHE-02. Tabelle legacy intatte dopo Movimenti e Documenti; cache = totale backend', async ({ page }) => {
    await login(page);
    await waitForDexie(page);

    const run = Date.now().toString();
    await putLegacy(page, 'suppliers', [{ id: `legacy-s-${run}`, name: `Fornitore legacy ${run}`, contact: 'tel' }]);
    await putLegacy(page, 'products', [{ id: `legacy-p-${run}`, name: `Prodotto legacy ${run}`, unit: 'kg', defaultSupplierId: `legacy-s-${run}` }]);
    await putLegacy(page, 'lots', [{ id: `legacy-l-${run}`, productId: `legacy-p-${run}`, quantity: 3, expiryDate: '2030-01-01', lotNumber: 'OLD-1', createdAt: '2025-01-01' }]);
    await putLegacy(page, 'movements', [{ id: `legacy-m-${run}`, lotId: `legacy-l-${run}`, type: 'IN', quantity: 3, timestamp: '2025-01-01' }]);
    await putLegacy(page, 'documents', [{ id: `legacy-d-${run}`, fileName: 'vecchio.pdf', status: 'saved', createdAt: '2025-01-01' }]);
    const before = await readStores(page, LEGACY_STORES);

    // Dati backend propri (nomi univoci per run): lo spec non dipende da dati lasciati da
    // altri spec, e funziona anche su un DB appena ricreato (e2e:db:reset).
    const supplier = await apiPost(token, 'suppliers', { name: `Fornitore cache ${run}` });
    const product = await apiPost(token, 'products', { name: `Prodotto cache ${run}`, sku: `CACHE-${run}`, default_unit: 'kg', default_supplier_id: supplier.id });
    const lot = await apiPost(token, 'lots', { product_id: product.id, supplier_id: supplier.id, lot_number: `CACHE-${run}`, quantity: 1 });
    await apiPost(token, 'movements', { product_id: product.id, lot_id: lot.id, supplier_id: supplier.id, type: 'IN', quantity: 1 });

    // Movimenti: una richiesta per l'elenco, e una per ogni menu dei filtri quando si apre (D52);
    // la cache riceve solo righe del backend (upsert).
    await navigate(page, '/movements', 'Movimenti di magazzino');
    for (const label of ['Filtra per prodotto', 'Filtra per fornitore', 'Filtra per lotto']) {
      await page.getByRole('searchbox', { name: label }).click();
      await expect(page.getByRole('listbox', { name: label })).toBeVisible({ timeout: 15000 });
    }
    for (const entity of ['products', 'suppliers', 'lots', 'movements']) {
      const store = `cache_${entity}`;
      const backendIds = new Set((await apiListAll(token, entity)).map((r) => r.id));
      await expect.poll(async () => (await readStores(page, [store]))[store].length, { timeout: 15000 }).toBeGreaterThan(0);
      const cached = (await readStores(page, [store]))[store];
      expect(cached.filter((r) => !backendIds.has(r.id)), `${store} contiene solo id del backend`).toEqual([]);
    }

    // Documenti: la pagina carica tutta la cronologia (fetchAll) e scrive solo in cache_documents.
    await navigate(page, '/documents', 'Documenti');
    const docsBackend = await apiListAll(token, 'documents');
    await expect.poll(async () => ids((await readStores(page, ['cache_documents'])).cache_documents), {
      message: 'cache_documents = totale backend',
      timeout: 15000,
    }).toEqual(ids(docsBackend));

    const after = await readStores(page, LEGACY_STORES);
    for (const s of LEGACY_STORES) {
      expect(after[s], `tabella legacy ${s}`).toEqual(before[s]);
    }
    expect(after.products.some((p) => p.id === `legacy-p-${run}`)).toBe(true);
  });

  test('E2E-CACHE-03. Migrazione due volte: 0 creati al secondo run, conteggio via API = 1', async ({ page }) => {
    await login(page);
    await waitForDexie(page);

    // Il seed demo (solo build di sviluppo) deve essere già scritto prima di aggiungere i record legacy.
    await expect.poll(async () => (await readStores(page, ['products'])).products.length, { timeout: 15000 }).toBe(4);

    const run = Date.now().toString();
    const supplierName = `Fornitore migrazione ${run}`;
    const productName = `Prodotto migrazione ${run}`;
    await putLegacy(page, 'suppliers', [{ id: `mig-s-${run}`, name: supplierName, contact: 'tel' }]);
    await putLegacy(page, 'products', [{ id: `mig-p-${run}`, name: productName, unit: 'kg', defaultSupplierId: `mig-s-${run}` }]);

    // Visitare Movimenti prima della migrazione non deve più cancellare i dati legacy (D05).
    await navigate(page, '/movements', 'Movimenti di magazzino');
    await navigate(page, '/migration', 'Migrazione dati nel backend');

    const runOnce = async () => {
      await page.click('button:has-text("Esegui migrazione")');
      await expect(page.locator('button:has-text("Esegui migrazione")')).toBeEnabled({ timeout: 30000 });
      return page.evaluate(() => JSON.parse(localStorage.getItem('migration-report') || 'null'));
    };

    try {
      const first = await runOnce();
      expect(first.errors).toEqual([]);
      expect(first.suppliersCreated).toBe(1);
      expect(first.productsCreated).toBe(1);
      // Seed demo (build di sviluppo): riconosciuto e ignorato, mai inviato al backend.
      expect(first.suppliersSeedSkipped).toBe(2);
      expect(first.productsSeedSkipped).toBe(4);

      const second = await runOnce();
      expect(second.errors).toEqual([]);
      expect(second.conflicts).toEqual([]);
      expect(second.suppliersCreated).toBe(0);
      expect(second.productsCreated).toBe(0);
      expect(second.suppliersAlreadyPresent).toBe(1);
      expect(second.productsAlreadyPresent).toBe(1);

      const suppliers = (await apiListAll(token, 'suppliers', supplierName)).filter((s) => s.name === supplierName);
      const products = (await apiListAll(token, 'products', productName)).filter((p) => p.name === productName);
      expect(suppliers).toHaveLength(1);
      expect(products).toHaveLength(1);
      expect(products[0].default_unit).toBe('kg');
      expect(products[0].default_supplier_id).toBe(suppliers[0].id);
    } finally {
      // Pulizia anche se il test fallisce: i record con il nome univoco di questo run
      // sono creati solo da questo test e non hanno lotti né movimenti.
      const headers = { Authorization: `Bearer ${token}` };
      for (const p of (await apiListAll(token, 'products', productName)).filter((x) => x.name === productName)) {
        await fetch(`${BACKEND_BASE}/api/v1/products/${p.id}`, { method: 'DELETE', headers });
      }
      for (const s of (await apiListAll(token, 'suppliers', supplierName)).filter((x) => x.name === supplierName)) {
        await fetch(`${BACKEND_BASE}/api/v1/suppliers/${s.id}`, { method: 'DELETE', headers });
      }
    }
  });

  test('E2E-CACHE-04. Ripristino dei vecchi dati: se una riga non entra non cambia nulla; tabelle vuote ammesse (D56)', async ({ page }) => {
    await login(page);
    await waitForDexie(page);
    // Il seed demo (solo build di sviluppo) deve essere finito: i movimenti dei 3 lotti sono l'ultima scrittura.
    await expect.poll(async () => (await readStores(page, ['inventoryMovements'])).inventoryMovements.length, { timeout: 15000 }).toBe(3);
    await navigate(page, '/settings', 'Impostazioni');

    const stores = ['suppliers', 'products', 'inventoryItems', 'inventoryLots', 'inventoryMovements',
      'recipes', 'recipeIngredients', 'productionBatches', 'recipePreparations', 'documents'];
    const restore = (products: object[]) => page.setInputFiles('#restore-file-input', {
      name: 'vecchi-dati.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({
        version: '1.0', exportedAt: '2026-01-01T00:00:00.000Z',
        ...Object.fromEntries(stores.map((s) => [s, []])), products,
      })),
    });
    const before = await readStores(page, stores);
    const row = { id: 'ripristinato', name: 'Farina vecchia', unit: 'kg', defaultSupplierId: '' };

    await restore([row, row]);
    await expect(page.getByText('i vecchi dati di questo browser non sono cambiati')).toBeVisible();
    expect(await readStores(page, stores)).toEqual(before);

    await restore([row]);
    await expect(page.getByText('Vecchi dati ripristinati in questo browser')).toBeVisible();
    expect((await readStores(page, ['products', 'suppliers']))).toEqual({ products: [row], suppliers: [] });
  });
});
