/**
 * E2E tests for M1B-INFRA-E2E-1: isolated E2E environment.
 *
 * These tests run against the isolated E2E stack:
 *   - PostgreSQL on port 55433 (db: inventory_e2e)
 *   - Backend FastAPI on port 8010
 *   - Frontend Vite dev server on port 5174 (served via scripts/e2e-serve.mjs)
 *
 * Credentials: the E2E admin user (e2e-admin@local.test, role admin) is created
 * by scripts/e2e-setup.mjs; its password lives ONLY in .env.e2e (never committed,
 * never logged). The password is read at runtime from .env.e2e by loadEnvPassword().
 *
 * Scenarios:
 *  1. Login as E2E admin → dashboard
 *  2. Role-based navigation: Settings visible for admin
 *  3. Main pages accessible (inventory, recipes, documents, labels)
 *  4. Suppliers catalog API: CRUD via direct fetch
 *  5. Products catalog API: CRUD via direct fetch
 *  6. Unauthenticated API calls return 401
 *  7. Catalog page at 375 px (D68): product to verify, name, lot expiry, new supplier
 */

import { test, expect } from '@playwright/test';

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

test.describe('E2E Environment - Auth & Navigation', () => {
  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
  });

  test('E2E-01. Login as E2E admin → dashboard', async ({ page }) => {
    await login(page);
    await expect(page.locator('h1:has-text("Operazioni di Inventario")').first()).toBeVisible({
      timeout: 10000,
    });
    // La dashboard mostra l'email dell'utente loggato (non lo username "e2e_admin").
    // L'utente E2E ha email e2e-admin@local.test, che appare nel body dopo il login.
    await expect(page.locator('text=e2e-admin@local.test').first()).toBeVisible({ timeout: 5000 });
  });

  test('E2E-02. Admin sees Settings in navigation', async ({ page }) => {
    await login(page);
    await expect(
      page.locator('a[href="/settings"], nav a:has-text("Impostazioni")').first()
    ).toBeVisible({ timeout: 5000 });
  });

  test('E2E-03. Main pages accessible for admin', async ({ page }) => {
    await login(page);

    await page.click('a[href="/inventory"], nav a:has-text("Inventario")');
    await page.waitForURL(/.*\/inventory/);
    await expect(page.locator('h1:has-text("Inventario")').first()).toBeVisible({ timeout: 10000 });

    await page.click('a[href="/recipes"], nav a:has-text("Ricette")');
    await page.waitForURL(/.*\/recipes/);
    await expect(page.locator('h1:has-text("Ricette")').first()).toBeVisible({ timeout: 10000 });

    await page.click('a[href="/documents"], nav a:has-text("Documenti")');
    await page.waitForURL(/.*\/documents/);
    await expect(page.locator('h1:has-text("Documenti")').first()).toBeVisible({ timeout: 10000 });

    await page.click('a[href="/labels"], nav a:has-text("Etichette")');
    await page.waitForURL(/.*\/labels/);
    await expect(page.locator('h1:has-text("Archivio etichette")').first()).toBeVisible({
      timeout: 10000,
    });
  });

  test('E2E-04. Session persists across reload', async ({ page }) => {
    await login(page);
    await page.reload();
    await expect(page).toHaveURL(/.*\/dashboard/);
    await expect(page.locator('h1:has-text("Operazioni di Inventario")').first()).toBeVisible({
      timeout: 10000,
    });
  });
});

test.describe('E2E D53 - Modifica, archiviazione e ripristino di una ricetta', () => {
  /** Ricetta di un ingrediente creata via API. */
  async function makeRecipe(token, name: string) {
    const product = await apiFetch('/api/v1/products', { method: 'POST', token, body: { name: `${name} farina`, default_unit: 'kg' } });
    expect(product.status).toBe(201);
    const body = { name, description: 'Nota della ricetta', expected_yield: 5, yield_unit: 'kg',
      ingredients: [{ product_id: (await product.json()).id, quantity: 3, unit: 'kg' }] };
    const res = await apiFetch('/api/v1/recipes', { method: 'POST', token, body });
    expect(res.status).toBe(201);
    return { id: (await res.json()).id, body };
  }

  /** Navigazione client-side (il token di accesso vive in memoria). */
  async function goTo(page, path: string) {
    await page.evaluate((url) => {
      window.history.pushState({}, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, path);
  }

  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
    await login(page);
  });

  test('modifica dal dettaglio: chiede prima di chiudere, conserva la descrizione, non sovrascrive un altro', async ({ page }) => {
    const token = await getAccessToken();
    const name = `E2E D53 Pane ${Date.now()}`;
    const { id, body } = await makeRecipe(token, name);
    await goTo(page, `/recipes/${id}`);
    await page.getByRole('button', { name: 'Modifica ricetta' }).click({ timeout: 15000 });
    const form = page.locator('form').filter({ hasText: 'Ingredienti' });
    const quantities = form.locator('input[type="number"], input[inputmode="decimal"]');
    await expect(form.locator('input').first()).toHaveValue(name);
    await expect(quantities.nth(1)).toHaveValue('3');
    await expect(form.getByTestId('ingredient-product-1-selected')).toHaveText(`${name} farina`);

    // Esc con una modifica: domanda nella pagina, quanto scritto resta.
    await form.locator('input').first().fill(`${name} bis`);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('recipe-unsaved')).toBeVisible();
    await expect(form).toBeHidden();
    await page.getByRole('button', { name: 'Continua a modificare' }).click();
    await expect(form.locator('input').first()).toHaveValue(`${name} bis`);
    await quantities.nth(1).fill('4');
    await page.getByRole('button', { name: 'Salva modifiche' }).click();
    await expect(page.locator('h1', { hasText: `${name} bis` })).toBeVisible({ timeout: 15000 });
    const saved = await (await apiFetch(`/api/v1/recipes/${id}`, { token })).json();
    expect([saved.name, saved.description, saved.ingredients[0].quantity]).toEqual([`${name} bis`, 'Nota della ricetta', 4]);

    // Un altro dispositivo salva mentre la finestra è aperta: il secondo salvataggio è rifiutato.
    await page.getByRole('button', { name: 'Modifica ricetta' }).click();
    const other = await apiFetch(`/api/v1/recipes/${id}`, { method: 'PUT', token, body: { ...body, name: `${name} di Anna` } });
    expect(other.status).toBe(200);
    await form.locator('input').first().fill(`${name} di Luca`);
    await page.getByRole('button', { name: 'Salva modifiche' }).click();
    await expect(page.getByTestId('recipe-save-error')).toContainText('La ricetta è cambiata');
    await page.getByRole('button', { name: 'Ricarica la ricetta' }).click();
    await expect(page.locator('h1', { hasText: `${name} di Anna` })).toBeVisible({ timeout: 15000 });
    expect((await (await apiFetch(`/api/v1/recipes/${id}`, { token })).json()).name).toBe(`${name} di Anna`);
  });

  test('archivia con conferma, "Mostra archiviate", ripristino (375 px)', async ({ page }) => {
    const token = await getAccessToken();
    const name = `E2E D53 Torta ${Date.now()}`;
    const { id } = await makeRecipe(token, name);
    await page.setViewportSize({ width: 375, height: 812 });
    await goTo(page, `/recipes/${id}`);
    const archive = page.getByRole('button', { name: 'Archivia ricetta' });
    await expect(archive).toBeVisible({ timeout: 15000 });
    for (const button of [archive, page.getByRole('button', { name: 'Modifica ricetta' })]) {
      const box = (await button.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
    }
    await archive.click();
    await expect(page.getByTestId('recipe-archive-confirm')).toContainText('si possono ristampare');
    await page.getByRole('button', { name: 'Archivia', exact: true }).click();
    await expect(page.getByTestId('recipe-archived')).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: 'Prepara e stampa etichetta' })).toHaveCount(0);

    await goTo(page, '/recipes');
    const card = page.getByRole('link', { name: new RegExp(name) });
    await expect(page.getByText('Caricamento…')).toHaveCount(0, { timeout: 15000 });
    await expect(card).toHaveCount(0);
    await page.getByLabel('Mostra archiviate').check();
    await expect(card).toContainText('Archiviata', { timeout: 15000 });
    await card.click();
    await page.getByRole('button', { name: 'Ripristina ricetta' }).click({ timeout: 15000 });
    await expect(page.getByTestId('recipe-archived')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Modifica ricetta' })).toBeVisible();
    expect((await (await apiFetch(`/api/v1/recipes/${id}`, { token })).json()).archived_at).toBeNull();
  });
});

test.describe('E2E D68 - Catalogo', () => {
  /** Nessuna parte della pagina o della finestra aperta esce di lato. */
  async function expectNoOverflow(page, where: string) {
    const wide = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('main, .fixed .overflow-y-auto')]
        .filter((el) => el.scrollWidth > el.clientWidth)
        .map((el) => `${el.tagName} ${el.scrollWidth} > ${el.clientWidth}`));
    expect(wide, where).toEqual([]);
  }

  test('375 px: prodotto da verificare, allergeni, nome, lotto "Senza scadenza", nuovo fornitore', async ({ page }) => {
    const token = await getAccessToken();
    const tag = Date.now();
    const name = `E2E D68 Farina ${tag}`;
    const post = async (path: string, body: unknown) => {
      const res = await apiFetch(path, { method: 'POST', token, body });
      expect(res.status).toBe(201);
      return res.json();
    };
    const product = await post('/api/v1/products', { name, default_unit: 'kg', allergens: ['cereals_containing_gluten'] });
    // Numero lungo e senza spazi: è il caso che allarga la pagina.
    const lotNumber = `L${tag}-0123456789-ABCDEFGHIJ-0123456789`;
    const lot = await post('/api/v1/lots', { product_id: product.id, lot_number: lotNumber, quantity: 2.5 });

    await page.context().clearCookies();
    await login(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.locator('nav').getByRole('link', { name: 'Catalogo' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Catalogo' })).toBeVisible();

    // Il prodotto si trova con il filtro, senza passare da una ricetta.
    await page.getByLabel('Allergeni da verificare').check();
    await page.getByLabel('Cerca prodotto').fill(name);
    const card = page.getByTestId('catalog-product');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('Da verificare');
    await expectNoOverflow(page, 'elenco dei prodotti');

    await card.getByRole('button').click();
    const form = page.getByTestId('product-form');
    await expect(form.getByLabel('Nome', { exact: true })).toHaveValue(name);
    await expect(form.getByTestId('unit-locked')).toContainText('scritte in kg');
    await expect(page.getByTestId('catalog-lot')).toContainText('Non indicata');
    await expectNoOverflow(page, 'finestra del prodotto');

    await page.getByRole('button', { name: 'Allergeni', exact: true }).click();
    await page.getByRole('button', { name: 'Confermo gli allergeni' }).click();
    await expect(page.getByTestId('product-allergens')).toContainText('Cereali contenenti glutine');

    // Esc con una modifica: domanda, e quanto scritto resta.
    const renamed = `${name} integrale`;
    await form.getByLabel('Nome', { exact: true }).fill(renamed);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('catalog-unsaved')).toBeVisible();
    await page.getByRole('button', { name: 'Continua a modificare' }).click();
    const save = form.getByRole('button', { name: 'Salva prodotto' });
    expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await save.click();
    await expect(form.getByRole('status')).toHaveText('Modifiche salvate.');

    await page.getByRole('button', { name: `Modifica lotto ${lotNumber}` }).click();
    const lotForm = page.getByTestId('lot-form');
    await expectNoOverflow(page, 'finestra del lotto');
    await lotForm.getByLabel('Senza scadenza').check();
    await expect(lotForm.getByLabel('Scadenza', { exact: true })).toBeDisabled();
    await lotForm.getByRole('button', { name: 'Salva lotto' }).click();
    await expect(lotForm).toHaveCount(0);
    await expect(page.getByTestId('catalog-lot')).toContainText('Senza scadenza');

    const savedProduct = await (await apiFetch(`/api/v1/products/${product.id}`, { token })).json();
    expect([savedProduct.name, savedProduct.default_unit]).toEqual([renamed, 'kg']);
    expect(savedProduct.allergens_verified_at).not.toBeNull();
    const savedLot = await (await apiFetch(`/api/v1/lots/${lot.id}`, { token })).json();
    expect([savedLot.no_expiry, savedLot.expiry_date, savedLot.quantity]).toEqual([true, null, 2.5]);

    // Verificato: non è più nell'elenco filtrato.
    await page.getByTestId('product-window').getByRole('button', { name: 'Chiudi' }).click();
    await expect(page.getByText('Nessun prodotto trovato.')).toBeVisible();

    await page.getByRole('button', { name: 'Fornitori', exact: true }).click();
    await expect(page).toHaveURL(/\/catalog\?view=suppliers$/);
    const supplier = `E2E D68 Molino ${tag}`;
    await page.getByRole('button', { name: 'Nuovo fornitore' }).click();
    const supplierForm = page.getByTestId('supplier-form');
    await supplierForm.getByLabel('Nome', { exact: true }).fill(supplier);
    await supplierForm.getByLabel('Contatto (facoltativo)').fill('Telefono del magazzino');
    await expectNoOverflow(page, 'finestra del fornitore');
    await supplierForm.getByRole('button', { name: 'Aggiungi fornitore' }).click();
    await expect(page.getByText(`Fornitore «${supplier}» aggiunto.`)).toBeVisible();
    await page.getByLabel('Cerca fornitore').fill(supplier);
    await expect(page.getByTestId('catalog-supplier')).toHaveCount(1);
    await expect(page.getByTestId('catalog-supplier')).toContainText('Telefono del magazzino');
    await expectNoOverflow(page, 'elenco dei fornitori');

    // Lo stesso nome non si aggiunge due volte.
    await page.getByRole('button', { name: 'Nuovo fornitore' }).click();
    await supplierForm.getByLabel('Nome', { exact: true }).fill(supplier.toUpperCase());
    await supplierForm.getByRole('button', { name: 'Aggiungi fornitore' }).click();
    await expect(page.getByTestId('supplier-twins')).toContainText('già in elenco');
    const listed = await (await apiFetch(`/api/v1/suppliers?search=${encodeURIComponent(supplier)}`, { token })).json();
    expect(listed).toHaveLength(1);
  });
});

test.describe('E2E Environment - Catalog API (backend-first suppliers/products)', () => {
  let token;

  test.beforeAll(async () => {
    token = await getAccessToken();
  });

  test('E2E-05. Unauthenticated API call returns 401', async () => {
    const res = await apiFetch('/api/v1/suppliers');
    expect(res.status).toBe(401);
  });

  test('E2E-06. Suppliers: list empty, create, get, update, delete', async () => {
    const suffix = Date.now().toString();
    const supplierName = `Fornitore E2E ${suffix}`;

    // List: il fornitore appena creato deve essere presente (filtro per nome univoco).
    let res = await apiFetch('/api/v1/suppliers', { token });
    expect(res.status).toBe(200);

    // Create
    res = await apiFetch('/api/v1/suppliers', {
      method: 'POST',
      token,
      body: { name: supplierName, contact: 'e2e@test.it' },
    });
    expect(res.status).toBe(201);
    const created = await res.json();
    expect(created.name).toBe(supplierName);
    expect(created.contact).toBe('e2e@test.it');
    const supplierId = created.id;

    // Verifica che sia recuperabile tramite search sul nome univoco.
    res = await apiFetch(`/api/v1/suppliers?search=${supplierName}`, { token });
    expect(res.status).toBe(200);
    const listed = await res.json();
    expect(listed.some((s: any) => s.id === supplierId)).toBe(true);

    // Get
    res = await apiFetch(`/api/v1/suppliers/${supplierId}`, { token });
    expect(res.status).toBe(200);
    const got = await res.json();
    expect(got.id).toBe(supplierId);

    // Update
    res = await apiFetch(`/api/v1/suppliers/${supplierId}`, {
      method: 'PATCH',
      token,
      body: { name: 'Fornitore E2E Aggiornato' },
    });
    expect(res.status).toBe(200);
    const updated = await res.json();
    expect(updated.name).toBe('Fornitore E2E Aggiornato');

    // Delete
    res = await apiFetch(`/api/v1/suppliers/${supplierId}`, { method: 'DELETE', token });
    expect(res.status).toBe(204);

    res = await apiFetch(`/api/v1/suppliers/${supplierId}`, { token });
    expect(res.status).toBe(404);
  });

  test('E2E-07. Products: list empty, create, get, update, delete', async () => {
    const suffix = Date.now().toString();
    const productName = `Prodotto E2E ${suffix}`;

    let res = await apiFetch('/api/v1/products', { token });
    expect(res.status).toBe(200);

    res = await apiFetch('/api/v1/products', {
      method: 'POST',
      token,
      body: { name: productName, sku: `E2E-${suffix}`, default_unit: 'kg' },
    });
    expect(res.status).toBe(201);
    const created = await res.json();
    expect(created.name).toBe(productName);
    expect(created.sku).toBe(`E2E-${suffix}`);
    const productId = created.id;

    res = await apiFetch(`/api/v1/products/${productId}`, { token });
    expect(res.status).toBe(200);

    res = await apiFetch(`/api/v1/products/${productId}`, {
      method: 'PATCH',
      token,
      body: { name: 'Prodotto E2E Aggiornato' },
    });
    expect(res.status).toBe(200);
    const updated = await res.json();
    expect(updated.name).toBe('Prodotto E2E Aggiornato');

    res = await apiFetch(`/api/v1/products/${productId}`, { method: 'DELETE', token });
    expect(res.status).toBe(204);

    res = await apiFetch(`/api/v1/products/${productId}`, { token });
    expect(res.status).toBe(404);
  });
});
