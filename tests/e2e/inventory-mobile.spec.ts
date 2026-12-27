/**
 * E2E D38: Inventario su telefono (progetti mobile-iphone = WebKit iPhone 13, mobile-android =
 * Chromium Pixel 7 in playwright.e2e.config.ts). I lotti con giacenza sono schede impilate che
 * restano dentro lo schermo; date nella lingua dell'app (it-IT).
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

async function token(): Promise<string> {
  const res = await api('/api/v1/auth/login', { method: 'POST', body: { username: E2E_ADMIN_EMAIL, password: E2E_ADMIN_PASSWORD } });
  expect(res.status).toBe(200);
  return (await res.json()).access_token;
}

async function created(res: Response): Promise<number> {
  expect(res.status, await res.clone().text()).toBe(201);
  return (await res.json()).id;
}

test.describe('E2E D56 - Testi onesti su telefono', () => {
  test('banner offline sotto l\'intestazione: il menu si apre; Impostazioni distingue backup e vecchi dati', async ({ page }, info) => {
    await login(page);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    const banner = page.getByTestId('offline-banner');
    await expect(banner).toContainText('non puoi salvare nulla');
    const header = (await page.locator('header').first().boundingBox())!;
    expect((await banner.boundingBox())!.y, info.project.name).toBeGreaterThanOrEqual(header.y + header.height);
    // Il clic fallisce se qualcosa copre il pulsante.
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.locator('nav').getByRole('link', { name: 'Impostazioni' }).click();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(banner).toHaveCount(0);

    await expect(page.getByTestId('server-backup')).toContainText('./inventory backup');
    await expect(page.getByTestId('legacy-counts').getByRole('listitem')).toHaveCount(10);
    await expect(page.getByTestId('legacy-data')).toContainText('non contiene i dati del server');
    const overflow = await page.evaluate(() => document.scrollingElement!.scrollWidth - window.innerWidth);
    expect(overflow, info.project.name).toBeLessThanOrEqual(0);
  });
});

test.describe('E2E D38 - Inventario su telefono', () => {
  test('lotti con giacenza in schede dentro lo schermo, date it-IT', async ({ page }, info) => {
    const stamp = `${Date.now()}`.slice(-7);
    const t = await token();
    // Valori lunghi come quelli del pilota: numero di lotto, nome del fornitore, nome del prodotto.
    const supplierId = await created(await api('/api/v1/suppliers', {
      method: 'POST', token: t, body: { name: `Ortofrutta Mediterranea Società Agricola Srl ${stamp}` },
    }));
    const productName = `E2E-MOB Pomodori pelati in latta da 2,5 kg ${stamp}`;
    const productId = await created(await api('/api/v1/products', {
      method: 'POST', token: t, body: { name: productName, default_unit: 'kg' },
    }));
    const lotNumbers = [`L2026-12-${stamp}-A-LUNGO`, `FT-000123/2026-${stamp}`];
    for (const lotNumber of lotNumbers) {
      const lotId = await created(await api('/api/v1/lots', {
        method: 'POST', token: t,
        body: { product_id: productId, lot_number: lotNumber, quantity: 12.5, supplier_id: supplierId, expiry_date: '2027-03-31' },
      }));
      await created(await api('/api/v1/movements', {
        method: 'POST', token: t,
        body: { product_id: productId, lot_id: lotId, supplier_id: supplierId, type: 'IN', quantity: 12.5 },
      }));
    }

    await login(page);
    await goTo(page, '/inventory');
    await page.getByTestId('inventory-search').fill(productName);
    const card = page.locator('.md\\:hidden > div').filter({ hasText: productName });
    await expect(card).toBeVisible({ timeout: 15000 });
    await expect(card).toContainText('Scadenza più vicina: 31/03/2027');
    await card.getByRole('button', { name: 'Dettagli' }).click();

    const lotCards = card.getByTestId('inventory-lot-row');
    await expect(lotCards).toHaveCount(2);
    await expect(card.getByRole('table')).toHaveCount(0);
    await expect(lotCards.first()).toContainText('31/03/2027');
    await expect(lotCards.first()).toContainText('Ortofrutta Mediterranea');

    // Niente esce dallo schermo: né la pagina né le schede dei lotti né il loro contenuto.
    const geometry = await page.evaluate(() => {
      const vw = window.innerWidth;
      const rows = Array.from(document.querySelectorAll('[data-testid="inventory-lot-row"]'))
        .filter((el) => (el as HTMLElement).offsetParent !== null);
      const overflowing = rows.flatMap((row) => [row, ...Array.from(row.querySelectorAll('*'))])
        .filter((el) => el.getBoundingClientRect().right > vw + 0.5).length;
      return { vw, scrollWidth: document.scrollingElement!.scrollWidth, overflowing, visibleRows: rows.length };
    });
    expect(geometry.visibleRows, info.project.name).toBe(2);
    expect(geometry.overflowing, info.project.name).toBe(0);
    expect(geometry.scrollWidth, info.project.name).toBeLessThanOrEqual(geometry.vw);
  });
});
