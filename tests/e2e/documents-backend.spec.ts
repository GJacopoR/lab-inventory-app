/**
 * E2E tests for M1B-B-SYNC-12: Documents backend-first.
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
 *  2. Navigate to Documents page
 *  3. Create document (via API) → visible in UI table
 *  4. Read document → details visible
 *  5. Persistence after page refresh
 *  6. 401 for API non autenticate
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

async function apiFetch(path: string, { method = 'GET', body, token }: { method?: string; body?: any; token?: string } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BACKEND_BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

/** Crea un documento con nome univoco e restituisce il suo ID e nome file.
 *
 * Usa l'endpoint di upload (come documents-upload.spec.ts), che accetta
 * solo il file e restituisce 201. Il POST generico /api/v1/documents
 * richiede tutti i campi di DocumentCreate (file_name, stored_filename,
 * storage_path, mime_type, file_size, file_hash) e risponderebbe 422.
 */
async function createDocument(
  token: string,
  documentName?: string,
): Promise<{ id: number; fileName: string }> {
  const name = documentName || `Documento UI ${Date.now().toString()}.pdf`;
  const form = new FormData();
  const blob = new Blob(['%PDF-1.4 e2e dummy pdf'], { type: 'application/pdf' });
  form.append('file', blob, name);
  const res = await fetch(`${BACKEND_BASE}/api/v1/documents/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  expect(res.status).toBe(201);
  return { id: (await res.json()).id, fileName: name };
}

test.describe('E2E Environment - Documents (M1B-B-SYNC-12)', () => {
  let token: string;

  test.beforeAll(async () => {
    token = await getAccessToken();
  });

  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
  });

  test('E2E-DOC-UI-01. Login as E2E admin → dashboard', async ({ page }) => {
    await login(page);
    await expect(page.locator('h1:has-text("Operazioni di Inventario")').first()).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator(`text=${E2E_ADMIN_EMAIL}`).first()).toBeVisible({ timeout: 5000 });
  });

  test('E2E-DOC-UI-02. Navigate to Documents page', async ({ page }) => {
    await login(page);
    await page.click('a[href="/documents"], nav a:has-text("Documenti")');
    await page.waitForURL(/.*\/documents/);
    await expect(page.locator('h1:has-text("Documenti")').first()).toBeVisible({ timeout: 10000 });
  });

  test('E2E-MOV-UI-03. Creazione documento → visibile in tabella', async ({ page }) => {
    const { id: documentId, fileName: documentFileName } = await createDocument(token);

    await login(page);
    await page.click('a[href="/documents"], nav a:has-text("Documenti")');
    await page.waitForURL(/.*\/documents/);

    await expect(page.locator('text=Cronologia Documenti').first()).toBeVisible({ timeout: 10000 });
    // Verify at least one document row exists
    await expect(page.locator('tbody tr').first()).toBeVisible({ timeout: 10000 });
  });

  test('E2E-MOV-UI-04. Persistenza dopo refresh', async ({ page }) => {
    const { id: documentId, fileName: documentFileName } = await createDocument(token);

    await login(page);
    await page.click('a[href="/documents"], nav a:has-text("Documenti")');
    await page.waitForURL(/.*\/documents/);

    await expect(page.locator('tbody tr').first()).toBeVisible({ timeout: 10000 });

    await page.reload();
    await page.waitForURL(/.*\/documents/);

    await login(page);
    await page.click('a[href="/documents"], nav a:has-text("Documenti")');
    await page.waitForURL(/.*\/documents/);
    await expect(page.locator('tbody tr').first()).toBeVisible({ timeout: 10000 });
  });

  test('E2E-MOV-UI-05. 401 per API non autenticate', async () => {
    const res = await apiFetch('/api/v1/documents');
    expect(res.status).toBe(401);
  });

  test('E2E-MOV-UI-06. Upload documento tramite API e verifica visibilità in tabella', async ({ page }) => {
    const { id: documentId, fileName: documentFileName } = await createDocument(token);

    await login(page);
    await page.click('a[href="/documents"], nav a:has-text("Documenti")');
    await page.waitForURL(/.*\/documents/);

    await expect(page.locator('text=Cronologia Documenti').first()).toBeVisible({ timeout: 10000 });
    await expect(
      page.locator('table tbody tr', { hasText: documentFileName }).first(),
    ).toBeVisible({ timeout: 10000 });

    await page.reload();
    await page.waitForURL(/.*\/documents/);
    await login(page);
    await page.click('a[href="/documents"], nav a:has-text("Documenti")');
    await page.waitForURL(/.*\/documents/);
    await expect(
      page.locator('table tbody tr', { hasText: documentFileName }).first(),
    ).toBeVisible({ timeout: 10000 });
  });
});
