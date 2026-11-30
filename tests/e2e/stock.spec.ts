/**
 * E2E tests for M1B-B-SYNC-5: stock derivation from movements.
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
 *  2. Create product + IN movements → stock increases
 *  3. Create OUT movement → stock decreases
 *  4. Stock endpoint returns derived stock (sum IN - sum OUT)
 *  5. 401 for unauthenticated API calls
 */

import { test, expect } from '@playwright/test';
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
  throw new Error(
    'E2E_ADMIN_PASSWORD non impostato. Esegui prima: npm run e2e:env:up (scrive .env.e2e) '
    + 'e fonteggia il segreto, oppure imposta E2E_ADMIN_PASSWORD manualmente.'
  );
}

const FRONTEND_BASE = 'http://localhost:5174';
const BACKEND_BASE = 'http://localhost:8010';

async function login(page, email = E2E_ADMIN_EMAIL, password = E2E_ADMIN_PASSWORD) {
  await page.goto(`${FRONTEND_BASE}/`);
  await expect(page.locator('input[type="text"]')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('input[type="password"]')).toBeVisible();
  await page.fill('input[type="text"]', email);
  await page.fill('input[type="password"]', password);
  await page.click('button:has-text("Entra")');
  await expect(page).toHaveURL(/.*\/dashboard/, { timeout: 15000 });
}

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

async function apiFetch(path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BACKEND_BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

/** Crea un prodotto con SKU univoco e restituisce il suo ID. */
async function createProduct(token: string): Promise<number> {
  const suffix = Date.now().toString();
  const res = await apiFetch('/api/v1/products', {
    method: 'POST',
    token,
    body: { name: `Prodotto Stock E2E ${suffix}`, sku: `STOCK-E2E-${suffix}`, default_unit: 'kg' },
  });
  expect(res.status).toBe(201);
  return (await res.json()).id;
}

function assertStockTotal(data: any[], expected: number) {
  const total = data.reduce((sum: number, i: any) => sum + i.quantity, 0);
  expect(total).toBe(expected);
}

test.describe('E2E Environment - Stock (M1B-B-SYNC-5)', () => {
  let token: string;

  test.beforeAll(async () => {
    token = await getAccessToken();
  });

  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
  });

  test('E2E-STOCK-01. Login as E2E admin → dashboard', async ({ page }) => {
    await login(page);
    await expect(page.locator('h1:has-text("Operazioni di Inventario")').first()).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator('text=e2e-admin@local.test').first()).toBeVisible({ timeout: 5000 });
  });

  test('E2E-STOCK-02. Create IN movements → stock increases', async () => {
    const productId = await createProduct(token);

    const r1 = await apiFetch('/api/v1/movements', {
      method: 'POST',
      token,
      body: { product_id: productId, type: 'IN', quantity: 10.0 },
    });
    expect(r1.status).toBe(201);

    const r2 = await apiFetch('/api/v1/movements', {
      method: 'POST',
      token,
      body: { product_id: productId, type: 'IN', quantity: 5.0 },
    });
    expect(r2.status).toBe(201);

    const res = await apiFetch(`/api/v1/movements/stock?product_id=${productId}`, { token });
    expect(res.status).toBe(200);
    const data = await res.json();
    assertStockTotal(data, 15.0);
  });

  test('E2E-STOCK-03. Create OUT movement → stock decreases', async () => {
    const productId = await createProduct(token);

    const r1 = await apiFetch('/api/v1/movements', {
      method: 'POST',
      token,
      body: { product_id: productId, type: 'IN', quantity: 15.0 },
    });
    expect(r1.status).toBe(201);

    const res = await apiFetch('/api/v1/movements', {
      method: 'POST',
      token,
      body: { product_id: productId, type: 'OUT', quantity: 4.0 },
    });
    expect(res.status).toBe(201);

    const stock = await apiFetch(`/api/v1/movements/stock?product_id=${productId}`, { token });
    expect(stock.status).toBe(200);
    const data = await stock.json();
    assertStockTotal(data, 11.0); // 15 - 4
  });

  test('E2E-STOCK-04. Stock is derived read-only (no stored column)', async () => {
    const productId = await createProduct(token);

    await apiFetch('/api/v1/movements', {
      method: 'POST',
      token,
      body: { product_id: productId, type: 'IN', quantity: 7.0 },
    });

    const res = await apiFetch(`/api/v1/movements/stock?product_id=${productId}`, { token });
    expect(res.status).toBe(200);
    const data = await res.json();
    for (const item of data) {
      expect(item.movements_count).toBeGreaterThan(0);
      expect(item.product_id).toBe(productId);
    }
    const total = data.reduce((sum: number, i: any) => sum + i.quantity, 0);
    expect(total).toBe(7.0);
  });

  test('E2E-STOCK-05. 401 per API non autenticate', async () => {
    const productId = await createProduct(token);
    const res = await apiFetch(`/api/v1/movements/stock?product_id=${productId}`);
    expect(res.status).toBe(401);
  });
});
