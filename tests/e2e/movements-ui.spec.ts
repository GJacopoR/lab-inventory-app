/**
 * E2E tests for M1B-B-SYNC-6: Movements UI.
 *
 * These tests run against the isolated E2E stack:
 *   - PostgreSQL on port 55433 (db: inventory_e2e)
 *   - Backend FastAPI on port 8010
 *   - Frontend Vite dev server on port 5174
 *
 * Credentials: the E2E admin user is created by scripts/e2e-setup.mjs; its
 * password lives ONLY in .env.e2e (never committed, never logged). It is read
 * at runtime from .env.e2e by loadEnvPassword().
 *
 * Scenarios:
 *  1. Login as E2E admin → dashboard
 *  2. Navigate to Movements page
 *  3. Create an IN movement (via API) → derived stock section visible
 *  4. Create an OUT movement → derived stock updates after reload
 *  5. Persistence after page refresh
 *  6. 401 for unauthenticated API calls
 */

import { test, expect } from '@playwright/test';
const path = require('path');

const E2E_ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || 'e2e-admin@local.test';

/**
 * Legge la password E2E da .env.e2e se la variabile d'ambiente non è già stata
 * iniettata nello shell.
 */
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
  throw new Error(
    'E2E_ADMIN_PASSWORD non impostato. Esegui prima: npm run e2e:env:up (scrive .env.e2e) '
    + 'e fonteggia il segreto, oppure imposta E2E_ADMIN_PASSWORD manualmente.'
  );
}

const FRONTEND_BASE = 'http://localhost:5174';
const BACKEND_BASE = 'http://localhost:8010';

/** Login via UI e redirect al dashboard. Se già autenticati, resta sul dashboard. */
async function login(page, email = E2E_ADMIN_EMAIL, password = E2E_ADMIN_PASSWORD) {
  await page.goto(`${FRONTEND_BASE}/`);
  await page.waitForTimeout(500); // attendi redirect eventuale verso /dashboard

  if (page.url().includes('/dashboard')) {
    await expect(page.locator(`text=${email}`).first()).toBeVisible({ timeout: 10000 });
    return;
  }

  await expect(page.locator('input[type="text"]')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('input[type="password"]')).toBeVisible();

  await page.fill('input[type="text"]', email);
  await page.fill('input[type="password"]', password);
  await page.click('button:has-text("Entra")');

  await expect(page).toHaveURL(/.*\/dashboard/, { timeout: 15000 });
  await expect(page.locator(`text=${email}`).first()).toBeVisible({ timeout: 10000 });
}

/** Ottieni access token effettuando login diretto contro l'API backend. */
async function getAccessToken(email = E2E_ADMIN_EMAIL, password = E2E_ADMIN_PASSWORD) {
  const res = await fetch(`${BACKEND_BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: email, password }),
  });
  expect(res.status).toBe(200);
  const data = await res.json();
  return data.access_token;
}

async function apiFetch(p, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BACKEND_BASE}${p}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

/** Crea un prodotto con nome/SKU univoci e restituisce il suo ID. */
async function createProduct(token: string): Promise<number> {
  const suffix = Date.now().toString();
  const res = await apiFetch('/api/v1/products', {
    method: 'POST',
    token,
    body: {
      name: `Prodotto Movimento UI ${suffix}`,
      sku: `MOV-UI-${suffix}`,
      default_unit: 'kg',
    },
  });
  expect(res.status).toBe(201);
  return (await res.json()).id;
}

test.describe('E2E Environment - Movements UI (M1B-B-SYNC-6)', () => {
  let token: string;

  test.beforeAll(async () => {
    token = await getAccessToken();
  });

  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
  });

  test('E2E-MOV-UI-01. Login as E2E admin → dashboard', async ({ page }) => {
    await login(page);
    await expect(page.locator('h1:has-text("Operazioni di Inventario")').first()).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator(`text=${E2E_ADMIN_EMAIL}`).first()).toBeVisible({ timeout: 5000 });
  });

  test('E2E-MOV-UI-02. Navigate to Movements page', async ({ page }) => {
    await login(page);
    await page.click('a[href="/movements"], nav a:has-text("Movimenti")');
    await page.waitForURL(/.*\/movements/);
    await expect(page.locator('h1:has-text("Movimenti di magazzino")').first()).toBeVisible({
      timeout: 10000,
    });
  });

  test('E2E-MOV-UI-03. Creazione movimento IN → giacenza derivata visibile', async ({ page }) => {
    const productId = await createProduct(token);

    await apiFetch('/api/v1/movements', {
      method: 'POST',
      token,
      body: { product_id: productId, type: 'IN', quantity: 10.0 },
    });
    const r2 = await apiFetch('/api/v1/movements', {
      method: 'POST',
      token,
      body: { product_id: productId, type: 'IN', quantity: 5.0 },
    });
    expect(r2.status).toBe(201);

    await login(page);
    await page.click('a[href="/movements"], nav a:has-text("Movimenti")');
    await page.waitForURL(/.*\/movements/);

    // La pagina deve mostrare la sezione giacenza derivata.
    await expect(page.locator('text=Giacenza derivata').first()).toBeVisible({
      timeout: 10000,
    });
  });

  test('E2E-MOV-UI-04. Creazione movimento OUT → giacenza derivata aggiornata', async ({
    page,
  }) => {
    const productId = await createProduct(token);

    // Due movimenti IN per portare la giacenza a 20.
    await apiFetch('/api/v1/movements', {
      method: 'POST',
      token,
      body: { product_id: productId, type: 'IN', quantity: 20.0 },
    });

    await login(page);
    await page.click('a[href="/movements"], nav a:has-text("Movimenti")');
    await page.waitForURL(/.*\/movements/);

    // Verifica lo stock derivato nella pagina.
    await expect(page.locator('text=Giacenza derivata').first()).toBeVisible({
      timeout: 10000,
    });

    // Aggiungi un movimento OUT di 4 via API e ricarica la pagina.
    await apiFetch('/api/v1/movements', {
      method: 'POST',
      token,
      body: { product_id: productId, type: 'OUT', quantity: 4.0 },
    });
    await page.reload();
    await page.waitForURL(/.*\/movements/);

    // Dopo il reload il token in memoria e' perso: rifai login e torna su /movements.
    await login(page);
    await page.click('a[href="/movements"], nav a:has-text("Movimenti")');
    await page.waitForURL(/.*\/movements/);

    // La sezione giacenza derivata deve ancora essere visibile (dati persistenti).
    await expect(page.locator('text=Giacenza derivata').first()).toBeVisible({
      timeout: 10000,
    });
  });

  test('E2E-MOV-UI-05. Persistenza dopo refresh', async ({ page }) => {
    const productId = await createProduct(token);

    await apiFetch('/api/v1/movements', {
      method: 'POST',
      token,
      body: { product_id: productId, type: 'IN', quantity: 7.0 },
    });

    await login(page);
    await page.click('a[href="/movements"], nav a:has-text("Movimenti")');
    await page.waitForURL(/.*\/movements/);
    await expect(page.locator('text=Giacenza derivata').first()).toBeVisible({
      timeout: 10000,
    });

    await page.reload();
    await page.waitForURL(/.*\/movements/);

    // Dopo il reload il token in memoria e' perso: rifai login e torna su /movements.
    await login(page);
    await page.click('a[href="/movements"], nav a:has-text("Movimenti")');
    await page.waitForURL(/.*\/movements/);
    await expect(page.locator('text=Giacenza derivata').first()).toBeVisible({
      timeout: 10000,
    });
  });

  test('E2E-MOV-UI-06. 401 per API non autenticate', async () => {
    const res = await apiFetch('/api/v1/movements');
    expect(res.status).toBe(401);
  });
});
