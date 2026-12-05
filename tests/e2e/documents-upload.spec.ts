/**
 * E2E tests for M1B-B-SYNC-13: Document upload via UI (backend-first).
 *
 * These tests run against the isolated E2E stack:
 *   - PostgreSQL on port 55433 (db: inventory_e2e)
 *   - Backend FastAPI on port 8010
 *   - Frontend Vite dev server on port 5174
 *
 * The E2E test uses the UI to create the document (no direct API calls for
 * document creation), as required. API calls are used only for:
 *   - obtaining an access token (to verify 401/403 via API where UI can't)
 *   - checking unauthenticated API access returns 401
 *
 * Credentials: the E2E admin user is created by scripts/e2e-setup.mjs; its
 * password lives ONLY in .env.e2e.
 */

import { test, expect } from '@playwright/test';
const path = require('path');
const fs = require('fs');

const E2E_ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || 'e2e-admin@local.test';

function loadEnvPassword(): string | undefined {
  const envPath = path.join(__dirname, '../../.env.e2e');
  if (!fs.existsSync(envPath)) return undefined;
  const content = fs.readFileSync(envPath, 'utf8');
  const m = content.match(/^E2E_ADMIN_PASSWORD=(.*)$/m);
  return m ? m[1] : undefined;
}

const E2E_ADMIN_PASSWORD = loadEnvPassword() || process.env.E2E_ADMIN_PASSWORD;

if (!E2E_ADMIN_PASSWORD) {
  throw new Error(
    'E2E_ADMIN_PASSWORD non impostato. Esegui prima: npm run e2e:env:up '
    + 'e fonteggia il segreto, oppure imposta E2E_ADMIN_PASSWORD manualmente.',
  );
}

const FRONTEND_BASE = 'http://localhost:5174';
const BACKEND_BASE = 'http://localhost:8010';

async function login(page: any, email: string = E2E_ADMIN_EMAIL, password: string = E2E_ADMIN_PASSWORD) {
  await page.goto(`${FRONTEND_BASE}/`);
  await page.waitForTimeout(500);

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

async function getAccessToken(email: string = E2E_ADMIN_EMAIL, password: string = E2E_ADMIN_PASSWORD) {
  const res = await fetch(`${BACKEND_BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: email, password }),
  });
  expect(res.status).toBe(200);
  const data = await res.json();
  return data.access_token;
}

async function apiFetch(p: string, { method = 'GET', body, token }: { method?: string; body?: any; token?: string } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BACKEND_BASE}${p}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

/** Crea un file temporaneo unico per l'upload E2E. */
function makeTempFile(ext: string, mime: string, content: string): string {
  const dir = path.join(__dirname, '../../tmp');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `e2e-upload-${Date.now()}-${uuidv4()}${ext}`);
  fs.writeFileSync(filePath, content);
  return filePath;
}

function uuidv4(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

async function gotoDocuments(page: any) {
  await page.click('a[href="/documents"], nav a:has-text("Documenti")');
  await page.waitForURL(/.*\/documents/);
  await expect(page.locator('h1:has-text("Documenti")').first()).toBeVisible({ timeout: 10000 });
}

test.describe('E2E - Document upload via UI (M1B-B-SYNC-13)', () => {
  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
  });

  test('E2E-UPLOAD-01. Login as E2E admin → dashboard', async ({ page }) => {
    await login(page);
    await expect(page.locator('h1:has-text("Operazioni di Inventario")').first()).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator(`text=${E2E_ADMIN_EMAIL}`).first()).toBeVisible({ timeout: 5000 });
  });

  test('E2E-UPLOAD-02. Upload PDF tramite UI e verifica documento creato', async ({ page }) => {
    await login(page);
    await gotoDocuments(page);

    const filePath = makeTempFile('.pdf', 'application/pdf', '%PDF-1.4 e2e dummy pdf');

    // Carica il file tramite il pulsante "Carica documento" (backend-first).
    await page.setInputFiles('input#document-file-upload', filePath);

    // Il file viene caricato appena selezionato (onChange handler).
    // Attendiamo che il nome del file compaia accanto al pulsante "Apri file".
    await expect(page.locator(`text=${path.basename(filePath)}`).first()).toBeVisible({ timeout: 15000 });

    // Il documento dovrebbe apparire nella tabella della cronologia.
    await expect(page.locator('text=Cronologia Documenti').first()).toBeVisible({ timeout: 10000 });
    await expect(page.locator(`text=${path.basename(filePath)}`).first()).toBeVisible({ timeout: 10000 });

    // Pulizia file temporaneo.
    fs.unlinkSync(filePath);
  });

  test('E2E-UPLOAD-03. Apertura/visualizzazione del file caricato', async ({ page }) => {
    await login(page);
    await gotoDocuments(page);

    const filePath = makeTempFile('.pdf', 'application/pdf', '%PDF-1.4 e2e view dummy');
    await page.setInputFiles('input#document-file-upload', filePath);
    await expect(page.locator(`text=${path.basename(filePath)}`).first()).toBeVisible({ timeout: 15000 });

    // Clicca su "Apri file" per aprire il documento in una nuova scheda.
    // Il backend serve il file come allegato (Content-Disposition): il popup diventa un
    // download e non completa la navigazione, quindi si intercetta la richiesta del file.
    const [newPage, fileReq] = await Promise.all([
      page.waitForEvent('popup'),
      page.context().waitForEvent('request', (r) => /\/documents\/\d+\/file$/.test(r.url())),
      page.click('button:has-text("Apri file")'),
    ]);
    // Un solo prefisso /api/v1 (prima del fix D02 la richiesta passava dal proxy Vite e
    // finiva su /api/v1/api/v1/..., con risposta 404 JSON).
    expect(fileReq.url()).toMatch(/\/api\/v1\/documents\/\d+\/file$/);
    expect(fileReq.url()).not.toContain('/api/v1/api/v1');
    // Il file deve essere servito davvero.
    const fileRes = await page.context().request.get(fileReq.url());
    expect(fileRes.status()).toBe(200);
    expect(fileRes.headers()['content-type']).toContain('application/pdf');
    await newPage.close();

    fs.unlinkSync(filePath);
  });

  test('E2E-UPLOAD-04. Persistenza dopo refresh', async ({ page }) => {
    await login(page);
    await gotoDocuments(page);

    const filePath = makeTempFile('.pdf', 'application/pdf', '%PDF-1.4 e2e persist dummy');
    await page.setInputFiles('input#document-file-upload', filePath);
    await expect(page.locator(`text=${path.basename(filePath)}`).first()).toBeVisible({ timeout: 15000 });

    await page.reload();
    await page.waitForURL(/.*\/documents/);
    await login(page);
    await gotoDocuments(page);

    // Il documento caricato deve ancora essere visibile dopo il refresh.
    await expect(
      page
        .locator('table tbody tr td', {
          hasText: path.basename(filePath),
        })
        .first()
    ).toBeVisible({ timeout: 10000 });

    fs.unlinkSync(filePath);
  });

  test('E2E-UPLOAD-05. 401 per API non autenticate', async () => {
    const res = await apiFetch('/api/v1/documents');
    expect(res.status).toBe(401);
  });
});
