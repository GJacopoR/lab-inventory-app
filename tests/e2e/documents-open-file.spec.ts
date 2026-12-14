/**
 * E2E D41: un documento della cronologia si apre in una nuova scheda come blob scaricato con le
 * API autenticate (Bearer), non con una navigazione a /api/... (che il service worker della
 * build di produzione trasformava nell'app). Desktop, iPhone (WebKit) e Android.
 *
 * Il service worker non esiste nello stack E2E (server di sviluppo): la sua denylist è
 * controllata sul sw.js compilato da `npm run verify:pwa`.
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
// PNG 1x1 valido.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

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

test.describe('E2E D41 - Apertura del file di un documento', () => {
  test('clic sulla cronologia: nuova scheda blob: con il file, nessuna richiesta di navigazione a /api', async ({ page, context }, info) => {
    const loginRes = await fetch(`${BACKEND_BASE}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: E2E_ADMIN_EMAIL, password: E2E_ADMIN_PASSWORD }),
    });
    expect(loginRes.status).toBe(200);
    const token = (await loginRes.json()).access_token;
    const fileName = `e2e-open-${info.project.name}-${Date.now()}.png`;
    const form = new FormData();
    form.append('file', new Blob([PNG], { type: 'image/png' }), fileName);
    const up = await fetch(`${BACKEND_BASE}/api/v1/documents/upload`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
    expect(up.status).toBe(201);
    const docId = (await up.json()).id;

    const navigations: string[] = [];
    context.on('request', (r) => {
      if (r.isNavigationRequest() && r.url().includes('/api/')) navigations.push(r.url());
    });
    const fileRequests: { auth: boolean; status?: number }[] = [];
    context.on('response', (r) => {
      if (r.url().includes(`/api/v1/documents/${docId}/file`)) {
        fileRequests.push({ auth: !!r.request().headers()['authorization'], status: r.status() });
      }
    });

    await login(page);
    await goTo(page, '/documents');
    const entry = page.getByText(fileName).locator('visible=true').first();
    await expect(entry).toBeVisible({ timeout: 15000 });
    const [tab] = await Promise.all([context.waitForEvent('page'), entry.click()]);
    await expect.poll(() => tab.url(), { timeout: 15000 }).toMatch(/^blob:/);
    await tab.waitForLoadState();
    // Il blob è il file vero: un'immagine PNG 1x1, non l'app.
    const shown = await tab.evaluate(() => ({ type: document.contentType, img: document.images.length, root: !!document.getElementById('root') }));
    expect(shown.root).toBe(false);
    expect(shown.type === 'image/png' || shown.img === 1, JSON.stringify(shown)).toBe(true);

    expect(fileRequests).toEqual([{ auth: true, status: 200 }]);
    expect(navigations).toEqual([]);
    await expect(page.getByTestId('document-file-error')).toHaveCount(0);
  });
});
