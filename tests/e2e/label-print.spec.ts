/**
 * E2E D39 e D40: anteprima e stampa dell'etichetta aperta da una ricetta (/labels?prep=).
 *
 *  - D39: "Chiudi" toglie ?prep= dall'URL (replace) e la modale non si riapre; la stampa
 *    automatica parte una sola volta.
 *  - D40: il PDF dell'etichetta è di 1 sola pagina in A6 e in A4, anche con un archivio lungo
 *    dietro la modale (page.pdf solo in Chromium: chromium-e2e e mobile-android).
 *
 * Stack E2E isolato (PostgreSQL 55433, backend 8010, frontend 5174). Credenziali dell'admin E2E
 * lette a runtime da .env.e2e (mai stampate), come negli altri spec.
 */
import { test, expect } from '@playwright/test';
const path = require('path');

const E2E_ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || 'e2e-admin@local.test';

function loadEnvPassword(): string | undefined {
  const fs = require('fs');
  const envPath = path.join(__dirname, '../../.env.e2e');
  if (!fs.existsSync(envPath)) return undefined;
  const m = fs.readFileSync(envPath, 'utf8').match(/^E2E_ADMIN_PASSWORD=(.*)$/m);
  return m ? m[1] : undefined;
}

const E2E_ADMIN_PASSWORD = loadEnvPassword() || process.env.E2E_ADMIN_PASSWORD;
if (!E2E_ADMIN_PASSWORD) {
  throw new Error('E2E_ADMIN_PASSWORD non impostato: npm run e2e:env:up (scrive .env.e2e).');
}

const FRONTEND_BASE = 'http://localhost:5174';
const BACKEND_BASE = 'http://localhost:8010';

async function login(page) {
  await page.goto(`${FRONTEND_BASE}/`);
  await page.waitForTimeout(500);
  if (!page.url().includes('/dashboard')) {
    await page.fill('input[type="text"]', E2E_ADMIN_EMAIL);
    await page.fill('input[type="password"]', E2E_ADMIN_PASSWORD);
    await page.click('button:has-text("Entra")');
    await expect(page).toHaveURL(/.*\/dashboard/, { timeout: 15000 });
  }
}

/** Navigazione client-side (il token di accesso vive in memoria). */
async function goTo(page, p: string) {
  await page.evaluate((url) => {
    window.history.pushState({}, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, p);
}

async function api(p: string, { method = 'GET', body, token }: { method?: string; body?: unknown; token?: string } = {}) {
  return fetch(`${BACKEND_BASE}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function created(res: Response): Promise<number> {
  expect(res.status, await res.clone().text()).toBe(201);
  return (await res.json()).id;
}

/** Prodotto, ricetta e preparazione via API: id della preparazione. */
async function makePreparation(): Promise<number> {
  const login = await api('/api/v1/auth/login', { method: 'POST', body: { username: E2E_ADMIN_EMAIL, password: E2E_ADMIN_PASSWORD } });
  expect(login.status).toBe(200);
  const t = (await login.json()).access_token;
  const stamp = `${Date.now()}`.slice(-7);
  const productId = await created(await api('/api/v1/products', {
    method: 'POST', token: t, body: { name: `E2E-LBL Farina ${stamp}`, default_unit: 'kg', allergens: ['cereals_containing_gluten'] },
  }));
  const recipeId = await created(await api('/api/v1/recipes', {
    method: 'POST', token: t,
    body: { name: `E2E Etichetta stampa ${stamp}`, expected_yield: 2, yield_unit: 'kg', ingredients: [{ product_id: productId, quantity: 1, unit: 'kg' }] },
  }));
  return created(await api(`/api/v1/recipes/${recipeId}/preparations`, {
    method: 'POST', token: t,
    body: { produced_quantity: 2, produced_unit: 'kg', shelf_life_preset: '3_days', date_type: 'use_by', storage_condition: 'refrigerated' },
  }));
}

const pdfPages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;

test.describe('E2E D39/D40 - Anteprima e stampa dell\'etichetta', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__prints = 0;
      window.print = () => { (window as any).__prints++; };
    });
    await page.context().clearCookies();
    await login(page);
  });

  test('D39: Chiudi toglie ?prep=, la modale non si riapre, una sola stampa automatica', async ({ page }) => {
    const prepId = await makePreparation();
    await goTo(page, `/labels?prep=${prepId}`);
    const title = page.getByRole('heading', { name: 'Anteprima etichetta' });
    await expect(title).toBeVisible({ timeout: 15000 });
    await expect.poll(() => page.evaluate(() => (window as any).__prints)).toBe(1);

    await page.locator('button:has-text("Chiudi")').last().click();
    await expect(title).toBeHidden();
    expect(new URL(page.url()).pathname).toBe('/labels');
    expect(new URL(page.url()).search).toBe('');
    await page.waitForTimeout(1500);
    await expect(title).toBeHidden();
    expect(await page.evaluate(() => (window as any).__prints)).toBe(1);
  });

  test('D40: PDF di 1 sola pagina in A6 e in A4; blocco di stampa nascosto a schermo', async ({ page, browserName }, info) => {
    test.skip(browserName !== 'chromium', 'page.pdf è disponibile solo in Chromium');
    const prepId = await makePreparation();
    await goTo(page, `/labels?prep=${prepId}`);
    await expect(page.getByRole('heading', { name: 'Anteprima etichetta' })).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.print-label')).toHaveCount(1);
    await expect(page.locator('.print-label')).toBeHidden();

    for (const format of ['A6', 'A4'] as const) {
      const pdf = await page.pdf({ format, printBackground: true });
      expect(pdfPages(pdf), `${info.project.name} ${format}`).toBe(1);
    }

    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.print-label')).toBeVisible();
    await expect(page.locator('#root')).toBeHidden();
    await expect(page.locator('.print-label .print-title')).toContainText('E2E Etichetta stampa');
    await page.emulateMedia({ media: 'screen' });
  });
});
