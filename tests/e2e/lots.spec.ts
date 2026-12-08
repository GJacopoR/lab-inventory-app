/**
 * E2E tests for M1B-B-SYNC-3B: lots on the isolated E2E stack.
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
 *  2. Creation of a lot via POST /api/v1/lots
 *  3. Read of the lot via GET /api/v1/lots/{id}
 *  4. Persistence after page refresh
 *  5. Persistence after backend restart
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
  const path = require('path');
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

/** Attende che il backend risponda su /health. */
async function waitForBackend(retries = 30, delayMs = 1000): Promise<boolean> {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(`${BACKEND_BASE}/health`);
      if (res.ok) return true;
    } catch {
      /* not ready yet */
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return false;
}

/** Login via UI e redirect al dashboard. */
async function login(page, email = E2E_ADMIN_EMAIL, password = E2E_ADMIN_PASSWORD) {
  await page.goto(`${FRONTEND_BASE}/`);

  await expect(page.locator('input[type="text"]')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('input[type="password"]')).toBeVisible();

  await page.fill('input[type="text"]', email);
  await page.fill('input[type="password"]', password);
  await page.click('button:has-text("Entra")');

  await expect(page).toHaveURL(/.*\/dashboard/, { timeout: 15000 });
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

test.describe('E2E Environment - Lots (M1B-B-SYNC-3B)', () => {
  let token: string;
  let productId: number;
  let lotId: number;

  test.beforeAll(async () => {
    token = await getAccessToken();

    // Crea un prodotto di riferimento obbligatorio per i lotti.
    const res = await apiFetch('/api/v1/products', {
      method: 'POST',
      token,
      body: { name: 'Prodotto Lotto E2E', sku: `LOT-E2E-${Date.now()}`, default_unit: 'kg' },
    });
    expect(res.status).toBe(201);
    productId = (await res.json()).id;
  });

  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
  });

  test('E2E-LOT-01. Login as E2E admin → dashboard', async ({ page }) => {
    await login(page);
    await expect(page.locator('h1:has-text("Operazioni di Inventario")').first()).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator('text=e2e-admin@local.test').first()).toBeVisible({ timeout: 5000 });
  });

  test('E2E-LOT-02. Creazione lotto (POST /api/v1/lots)', async () => {
    const res = await apiFetch('/api/v1/lots', {
      method: 'POST',
      token,
      body: {
        product_id: productId,
        lot_number: 'LOT-E2E-CREATE',
        quantity: 10.5,
      },
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.product_id).toBe(productId);
    expect(data.lot_number).toBe('LOT-E2E-CREATE');
    expect(data.quantity).toBe(10.5);
    expect(data.supplier_id).toBe(null);
    expect(data.expiry_date).toBe(null);
    expect(typeof data.id).toBe('number');
    lotId = data.id;
  });

  test('E2E-LOT-03. Lettura lotto (GET /api/v1/lots/{id})', async () => {
    const res = await apiFetch(`/api/v1/lots/${lotId}`, { token });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.id).toBe(lotId);
    expect(data.lot_number).toBe('LOT-E2E-CREATE');
    expect(data.product_id).toBe(productId);
  });

  test('E2E-LOT-04. Persistenza dopo refresh', async ({ page }) => {
    await login(page);
    await page.reload();
    await expect(page).toHaveURL(/.*\/dashboard/, { timeout: 15000 });

    const res = await apiFetch(`/api/v1/lots/${lotId}`, { token });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.id).toBe(lotId);
    expect(data.lot_number).toBe('LOT-E2E-CREATE');
  });

  test('E2E-LOT-05. Persistenza dopo restart backend', async () => {
    const { execSync } = require('child_process');
    execSync('npm run e2e:restart:backend', {
      cwd: path.join(__dirname, '../../'),
      stdio: 'pipe',
    });

    expect(await waitForBackend()).toBe(true);

    const res = await apiFetch(`/api/v1/lots/${lotId}`, { token });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.id).toBe(lotId);
    expect(data.lot_number).toBe('LOT-E2E-CREATE');
  });

  test('E2E-LOT-06. 401 per API non autenticate', async () => {
    const res = await apiFetch('/api/v1/lots');
    expect(res.status).toBe(401);
  });
});
