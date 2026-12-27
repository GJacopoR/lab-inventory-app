/**
 * E2E PR-12b: Ricette ed Etichette dal backend (API di PR-12a).
 *
 * Stack E2E isolato (PostgreSQL 55433, backend 8010, frontend 5174). Credenziali dell'admin E2E
 * lette a runtime da .env.e2e (mai stampate), come negli altri spec.
 *
 *  (a) crea ricetta dall'interfaccia (ingrediente = prodotto del magazzino) → prepara →
 *      anteprima dell'etichetta con codice lotto del server, ingredienti e allergeni;
 *  (b) modifica nome in etichetta e allergeni del prodotto dal dettaglio ricetta → la nuova
 *      preparazione li riporta in etichetta.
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
  const res = await fetch(`${BACKEND_BASE}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

async function token(): Promise<string> {
  const res = await api('/api/v1/auth/login', { method: 'POST', body: { username: E2E_ADMIN_EMAIL, password: E2E_ADMIN_PASSWORD } });
  expect(res.status).toBe(200);
  return (await res.json()).access_token;
}

async function createProduct(t: string, name: string, extra: Record<string, unknown> = {}): Promise<number> {
  const res = await api('/api/v1/products', { method: 'POST', token: t, body: { name, default_unit: 'kg', ...extra } });
  expect(res.status).toBe(201);
  return (await res.json()).id;
}

/** Prepara dalla pagina della ricetta e restituisce la modale di anteprima su /labels?prep=. */
async function prepareFromDetail(page) {
  await page.getByRole('button', { name: 'Prepara e stampa etichetta' }).click();
  await page.getByRole('button', { name: 'Prepara etichetta' }).click();
  await expect(page).toHaveURL(/\/labels\?prep=\d+$/, { timeout: 15000 });
  const preview = page.locator('.print-none.border-2');
  await expect(preview).toBeVisible({ timeout: 15000 });
  return preview;
}

test.describe('E2E PR-12b - Ricette ed Etichette dal backend', () => {
  test.beforeEach(async ({ page }) => {
    // La pagina Etichette aperta con ?prep= stampa dopo 500 ms: niente dialogo di stampa nel test.
    await page.addInitScript(() => {
      window.print = () => undefined;
    });
    await page.context().clearCookies();
    await login(page);
  });

  test('(a) crea ricetta -> prepara -> anteprima etichetta', async ({ page }) => {
    const stamp = Date.now().toString();
    const t = await token();
    const productName = `E2E-REC Farina ${stamp}`;
    await createProduct(t, productName, { label_name: `farina e2e ${stamp}`, allergens: ['cereals_containing_gluten'], may_contain: ['soybeans', 'milk'] });
    const recipeName = `E2E Ricetta ${stamp}`;

    await goTo(page, '/recipes');
    await page.getByRole('button', { name: 'Nuova ricetta' }).click();
    const modal = page.locator('form').filter({ hasText: 'Ingredienti' });
    await modal.locator('input').first().fill(recipeName);
    await modal.getByLabel('Value').first().fill('5');
    await modal.locator('select').first().selectOption('kg');
    await modal.getByRole('button', { name: 'Aggiungi' }).click();
    // Ingrediente cercato nel backend (D31), non scelto da un elenco precaricato.
    await modal.getByLabel('Prodotto ingrediente 1').fill(productName);
    await modal.getByRole('button', { name: new RegExp(productName) }).click();
    await expect(modal.getByTestId('ingredient-product-1-selected')).toHaveText(productName);
    await modal.getByLabel('Value').nth(1).fill('3');
    await modal.locator('select').nth(1).selectOption('kg');
    await modal.getByRole('button', { name: 'Crea' }).click();

    await page.getByRole('link', { name: recipeName }).click();
    await expect(page.locator('h1', { hasText: recipeName })).toBeVisible({ timeout: 15000 });
    await expect(page.locator('table').getByText(productName)).toBeVisible();

    const preview = await prepareFromDetail(page);
    await expect(preview.locator('.print-title')).toHaveText(recipeName);
    // Data UTC, come il server (recipes.py: produced_at = datetime.now(timezone.utc).date() quando il
    // client non la invia). Con la data locale il test falliva tra le 00:00 e le 01:00 ora italiana
    // (le 02:00 con l'ora legale): il lotto era già "di ieri" in UTC.
    const today = new Date();
    const ymd = `${today.getUTCFullYear()}${String(today.getUTCMonth() + 1).padStart(2, '0')}${String(today.getUTCDate()).padStart(2, '0')}`;
    await expect(preview.locator('.print-lot')).toHaveText(new RegExp(`^L${ymd}-\\d{2,}$`));
    await expect(preview).toContainText(`farina e2e ${stamp}`);
    await expect(preview).toContainText('Cereali contenenti glutine');
    await expect(preview.locator('.print-may-contain')).toHaveText('Può contenere: Soia, Latte');
    // L'operatore (email) non è in etichetta, né in anteprima né in stampa: solo una nota a schermo.
    await expect(preview).not.toContainText(E2E_ADMIN_EMAIL);
    await expect(page.locator('.print-label')).not.toContainText(E2E_ADMIN_EMAIL);
    await expect(page.getByTestId('label-screen-notes')).toContainText(E2E_ADMIN_EMAIL);

    // La preparazione è nel backend con lo stesso codice lotto.
    const prepId = Number(new URL(page.url()).searchParams.get('prep'));
    const saved = await (await api(`/api/v1/preparations/${prepId}`, { token: t })).json();
    await expect(preview.locator('.print-lot')).toHaveText(saved.lot_code);
    // Codice lotto e data di produzione usano lo stesso giorno.
    expect(saved.lot_code.slice(1, 9)).toBe(String(saved.produced_at).replace(/-/g, ''));
  });

  test('(b) allergeni modificati sul prodotto compaiono nell\'etichetta', async ({ page }) => {
    const stamp = Date.now().toString();
    const t = await token();
    const productName = `E2E-REC Crema ${stamp}`;
    const productId = await createProduct(t, productName);
    const res = await api('/api/v1/recipes', {
      method: 'POST', token: t,
      body: { name: `E2E Ricetta allergeni ${stamp}`, expected_yield: 2, yield_unit: 'kg',
        ingredients: [{ product_id: productId, quantity: 1, unit: 'kg' }] },
    });
    expect(res.status).toBe(201);
    const recipeId = (await res.json()).id;

    await goTo(page, `/recipes/${recipeId}`);
    await expect(page.locator('table').getByText(productName)).toBeVisible({ timeout: 15000 });
    await page.locator('table').getByRole('button', { name: 'Allergeni' }).click();
    await page.getByLabel('Nome in etichetta').fill(`crema e2e ${stamp}`);
    await page.getByLabel('Contiene Uova').check();
    await page.getByLabel('Contiene Latte').check();
    await page.getByLabel('Può contenere Frutta a guscio').check();
    await page.getByRole('button', { name: 'Salva' }).click();
    await expect(page.getByLabel('Contiene Uova')).toHaveCount(0);

    const product = await (await api(`/api/v1/products/${productId}`, { token: t })).json();
    expect(product.allergens).toEqual(['eggs', 'milk']);
    expect(product.may_contain).toEqual(['nuts']);
    expect(product.label_name).toBe(`crema e2e ${stamp}`);

    const preview = await prepareFromDetail(page);
    await expect(preview).toContainText(`crema e2e ${stamp}`);
    await expect(preview).toContainText('(Uova, Latte)');
    await expect(preview.locator('.print-may-contain')).toHaveText('Può contenere: Frutta a guscio');
  });

  test('(d) finestra Allergeni: caricamento fallito, nessun salvataggio possibile, "Riprova" recupera', async ({ page }) => {
    const stamp = Date.now().toString();
    const t = await token();
    const productId = await createProduct(t, `E2E-REC Latte ${stamp}`, { allergens: ['milk'], may_contain: ['nuts'] });
    const res = await api('/api/v1/recipes', {
      method: 'POST', token: t,
      body: { name: `E2E Ricetta rete ${stamp}`, expected_yield: 1, yield_unit: 'kg',
        ingredients: [{ product_id: productId, quantity: 1, unit: 'kg' }] },
    });
    expect(res.status).toBe(201);
    const patches: string[] = [];
    page.on('request', (r) => { if (r.method() === 'PATCH') patches.push(r.url()); });
    const productUrl = new RegExp(`/api/v1/products/${productId}$`);
    await page.route(productUrl, (r) => (r.request().method() === 'GET' ? r.abort() : r.continue()));

    await goTo(page, `/recipes/${(await res.json()).id}`);
    await page.locator('table').getByRole('button', { name: 'Allergeni' }).click();
    const loadError = page.getByTestId('product-label-load-error');
    await expect(loadError).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: 'Salva' })).toHaveCount(0);
    await expect(page.getByLabel('Contiene Latte')).toHaveCount(0);

    await page.unroute(productUrl);
    // "Riprova" della finestra: con la rete assente anche il banner dell'app ne ha uno.
    await loadError.locator('..').getByRole('button', { name: 'Riprova' }).click();
    await expect(page.getByLabel('Contiene Latte')).toBeChecked({ timeout: 15000 });
    await expect(page.getByLabel('Può contenere Frutta a guscio')).toBeChecked();
    const product = await (await api(`/api/v1/products/${productId}`, { token: t })).json();
    expect(product.allergens).toEqual(['milk']);
    expect(product.may_contain).toEqual(['nuts']);
    expect(patches).toEqual([]);
  });

  test('(c) ingrediente digitato e non scelto: errore bloccante, nessuna ricetta salvata', async ({ page }) => {
    const stamp = Date.now().toString();
    const t = await token();
    const productName = `E2E-REC Pasta ${stamp}`;
    await createProduct(t, productName);
    const recipeName = `E2E Ricetta incompleta ${stamp}`;
    const posts: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/api\/v1\/recipes$/.test(r.url())) posts.push(r.url());
    });

    await goTo(page, '/recipes');
    await page.getByRole('button', { name: 'Nuova ricetta' }).click();
    const modal = page.locator('form').filter({ hasText: 'Ingredienti' });
    await modal.locator('input').first().fill(recipeName);
    await modal.getByLabel('Value').first().fill('5');
    await modal.locator('select').first().selectOption('kg');
    await modal.getByRole('button', { name: 'Aggiungi' }).click();
    await modal.getByLabel('Prodotto ingrediente 1').fill(productName);
    await modal.getByRole('button', { name: new RegExp(productName) }).click();
    await modal.getByLabel('Value').nth(1).fill('3');
    await modal.getByRole('button', { name: 'Aggiungi' }).click();
    const missing = modal.getByLabel('Prodotto ingrediente 2');
    await missing.fill(`Cozze non in catalogo ${stamp}`);
    // Invio nel campo di ricerca non invia il modulo.
    await missing.press('Enter');
    await modal.getByLabel('Value').nth(2).fill('2');
    await modal.locator('select').nth(2).selectOption('kg');
    await modal.getByRole('button', { name: 'Crea' }).click();

    await expect(page.getByTestId('recipe-form-errors')).toContainText(`Riga 2: «Cozze non in catalogo ${stamp}»`);
    await expect(missing).toHaveAttribute('aria-invalid', 'true');
    await expect(modal).toBeVisible();
    expect(posts).toEqual([]);
    const list = await (await api('/api/v1/recipes', { token: t })).json();
    expect(list.some((r: { name: string }) => r.name === recipeName)).toBe(false);

    // Tolta la riga incompleta, la ricetta si salva con l'unico ingrediente scelto.
    await modal.getByRole('button', { name: 'Rimuovi ingrediente' }).nth(1).click();
    await modal.getByRole('button', { name: 'Crea' }).click();
    await page.getByRole('link', { name: recipeName }).click();
    await expect(page.locator('table').getByText(productName)).toBeVisible({ timeout: 15000 });
  });
});
