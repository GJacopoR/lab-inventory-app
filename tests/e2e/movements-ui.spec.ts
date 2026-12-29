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
 *  9. Phone width (D52): cards inside the screen, refused OUT explained in the dialog,
 *     new movement at the top
 * 10. Phone width (D67): void a load with a reason → struck row, stock updated; refused when the
 *     goods were already used
 * 11. Phone width (D70): unit of a new product changed while "Nuovo movimento" is open → refused
 *     with a message, new unit shown, corrected and saved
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

/**
 * Apre /movements filtrata sul prodotto senza ricaricare la pagina (il token di accesso
 * vive in memoria): navigazione client-side di React Router via pushState + popstate.
 */
async function openMovementsFor(page, productId: number) {
  await page.evaluate((id) => {
    window.history.pushState({}, '', `/movements?product_id=${id}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, productId);
  await page.waitForURL(new RegExp(`/movements\\?product_id=${productId}$`));
  await expect(page.locator('h1:has-text("Movimenti di magazzino")').first()).toBeVisible({
    timeout: 10000,
  });
}

/** Quantità formattata come nella pagina (2 decimali, separatore locale). */
const qty = (n: number) => new RegExp(`^${Math.trunc(n)}[.,]${(n % 1).toFixed(2).slice(2)}$`);

test.describe('E2E Environment - Movements UI (M1B-B-SYNC-6)', () => {
  let token: string;
  let requestedUrls: string[] = [];

  test.beforeAll(async () => {
    token = await getAccessToken();
  });

  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
    requestedUrls = [];
    page.on('request', (r) => requestedUrls.push(r.url()));
  });

  test.afterEach(async () => {
    // Audit D02: nessuna richiesta del browser con il prefisso API duplicato.
    const doubled = requestedUrls.filter((u) => u.includes('/api/v1/api/v1'));
    expect(doubled, doubled.join('\n')).toEqual([]);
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
    await openMovementsFor(page, productId);

    // Righe: i due carichi del prodotto, con le quantità create via API.
    const rows = page.locator('[data-testid="movement-row"]');
    await expect(rows).toHaveCount(2, { timeout: 10000 });
    // Dal più recente (D52), con segno e unità.
    const qtyTexts = (await rows.locator('td:nth-child(5)').allInnerTexts()).map((t) => t.trim());
    expect(qtyTexts).toEqual(['+5 kg', '+10 kg']);
    await expect(rows.filter({ hasText: 'Entrata' })).toHaveCount(2);

    // Giacenza derivata: 10 + 5 = 15, una riga (prodotto senza lotto), nessun errore.
    await expect(page.locator('[data-testid="stock-total"]')).toHaveText(qty(15), { timeout: 10000 });
    await expect(page.locator('[data-testid="stock-rows"]')).toHaveText('1 righe');
    await expect(page.locator('[data-testid="stock-error"]')).toHaveCount(0);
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
    await openMovementsFor(page, productId);

    // Giacenza derivata aggiornata: 20 - 4 = 16; righe IN e OUT visibili.
    await expect(page.locator('[data-testid="stock-total"]')).toHaveText(qty(16), { timeout: 10000 });
    const rows = page.locator('[data-testid="movement-row"]');
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'Entrata' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Uscita' })).toHaveCount(1);
    await expect(page.locator('[data-testid="stock-error"]')).toHaveCount(0);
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

  test('E2E-MOV-UI-07. Dopo il login /auth/me viene chiamato al massimo 2 volte', async ({ page }) => {
    // Audit D13: con `user` tra le dipendenze dell'effect, useAuth richiamava /auth/me in ciclo.
    // Si contano solo le chiamate partite DOPO la richiesta di login (quelle al mount della
    // pagina di login, anonime, non contano).
    let loginSent = false;
    let beforeLogin = 0;
    const meCallsAfterLogin: string[] = [];
    page.on('request', (r) => {
      const { pathname } = new URL(r.url());
      if (pathname.endsWith('/auth/login')) loginSent = true;
      if (pathname.endsWith('/auth/me')) {
        if (loginSent) meCallsAfterLogin.push(r.url());
        else beforeLogin++;
      }
    });
    await login(page);
    await page.click('a[href="/movements"], nav a:has-text("Movimenti")');
    await page.waitForURL(/.*\/movements/);
    // Finestra di osservazione: un ciclo produrrebbe decine di chiamate in pochi secondi.
    await page.waitForTimeout(5000);
    console.log(`[E2E-MOV-UI-07] /auth/me prima del login: ${beforeLogin}, dopo il login: ${meCallsAfterLogin.length}`);
    expect(meCallsAfterLogin.length, `chiamate /auth/me dopo il login: ${meCallsAfterLogin.length}`).toBeLessThanOrEqual(2);
  });

  test('E2E-MOV-UI-08. Filtro fornitore con ricerca lato server e nome del prodotto oltre la prima pagina', async ({ page }) => {
    // D31: il fornitore si cerca nel backend; il prodotto (id oltre le prime 50 righe del
    // catalogo E2E) compare per nome nella tabella, non come "Prodotto #id".
    const stamp = Date.now().toString();
    const supplierRes = await apiFetch('/api/v1/suppliers', {
      method: 'POST',
      token,
      body: { name: `Fornitore D31 ${stamp}` },
    });
    expect(supplierRes.status).toBe(201);
    const supplierId = (await supplierRes.json()).id;
    const productId = await createProduct(token);
    const productName = (await (await apiFetch(`/api/v1/products/${productId}`, { token })).json()).name;
    const mov = await apiFetch('/api/v1/movements', {
      method: 'POST',
      token,
      body: { product_id: productId, supplier_id: supplierId, type: 'IN', quantity: 2.5 },
    });
    expect(mov.status).toBe(201);

    await login(page);
    await page.evaluate(() => {
      window.history.pushState({}, '', '/movements');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page.locator('h1:has-text("Movimenti di magazzino")').first()).toBeVisible({ timeout: 10000 });

    await page.getByLabel('Filtra per fornitore').fill(`Fornitore D31 ${stamp}`);
    await page.getByRole('button', { name: `Fornitore D31 ${stamp}` }).click();
    await expect(page.getByTestId('filter-supplier-selected')).toHaveText(`Fornitore D31 ${stamp}`);

    const rows = page.locator('[data-testid="movement-row"]');
    await expect(rows).toHaveCount(1, { timeout: 15000 });
    await expect(rows.first()).toContainText(productName, { timeout: 15000 });
    expect(requestedUrls.some((u) => u.includes('/suppliers?') && u.includes('search='))).toBe(true);
  });

  test('E2E-MOV-UI-09. Telefono: schede nello schermo, scarico rifiutato spiegato nella finestra, movimento nuovo in cima', async ({ page }) => {
    const productId = await createProduct(token);
    const productName = (await (await apiFetch(`/api/v1/products/${productId}`, { token })).json()).name;
    const first = await apiFetch('/api/v1/movements', {
      method: 'POST',
      token,
      body: { product_id: productId, type: 'IN', quantity: 1.125, note: 'Bolla 12' },
    });
    expect(first.status).toBe(201);

    await login(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await openMovementsFor(page, productId);
    const rows = page.getByTestId('movement-row');
    await expect(rows).toHaveCount(1, { timeout: 10000 });
    await expect(rows.first()).toContainText(productName);
    await expect(rows.first()).toContainText('+1,125 kg');
    await expect(rows.first()).toContainText('Bolla 12');
    await expect(rows.first()).toContainText(/\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}/);
    await expect(page.getByRole('table')).toHaveCount(0);
    const geometry = await page.evaluate(() => {
      const row = document.querySelector('[data-testid="movement-row"]')!;
      const vw = window.innerWidth;
      return {
        vw,
        scrollWidth: document.scrollingElement!.scrollWidth,
        overflowing: [row, ...Array.from(row.querySelectorAll('*'))]
          .filter((el) => el.getBoundingClientRect().right > vw + 0.5).length,
      };
    });
    expect(geometry.overflowing).toBe(0);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.vw);

    // Scarico oltre la giacenza: il motivo è nella finestra, che resta aperta con i dati.
    await page.getByRole('button', { name: '+ Nuovo movimento' }).click();
    const form = page.locator('form').filter({ has: page.getByLabel('Quantità *') });
    await form.getByLabel('Prodotto del movimento').fill(productName);
    await form.getByRole('button', { name: productName }).click();
    await expect(form.getByTestId('create-unit')).toHaveText('kg');
    await form.locator('select').selectOption('OUT');
    await form.getByLabel('Quantità *').fill('2');
    await form.getByRole('button', { name: 'Crea movimento' }).click();
    await expect(form.getByTestId('create-error')).toContainText('Giacenza insufficiente');
    await expect(form.getByTestId('create-error')).toBeInViewport();
    await expect(form.getByTestId('create-product-selected')).toHaveText(productName);

    // Corretta la quantità, il movimento si salva e compare in cima.
    await form.getByLabel('Quantità *').fill('0.005');
    await form.getByRole('button', { name: 'Crea movimento' }).click();
    await expect(form).toHaveCount(0);
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('-0,005 kg');
    await expect(rows.first()).toContainText('Uscita');
  });

  test('E2E-MOV-UI-10. Annullamento (D67): riga barrata con autore e motivo, giacenza aggiornata; merce già usata rifiutata', async ({ page }) => {
    const productId = await createProduct(token);
    const add = async (type: 'IN' | 'OUT', quantity: number) => {
      const res = await apiFetch('/api/v1/movements', {
        method: 'POST',
        token,
        body: { product_id: productId, type, quantity },
      });
      expect(res.status).toBe(201);
      return res.json();
    };
    await add('IN', 10);
    const author = (await add('IN', 50)).created_by_name; // caricato per errore
    expect(author).toBeTruthy();

    await login(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await openMovementsFor(page, productId);
    const rows = page.getByTestId('movement-row');
    await expect(rows).toHaveCount(2, { timeout: 10000 });
    await expect(rows.first()).toContainText(`Registrato da ${author}`);
    await expect(page.getByTestId('stock-total')).toHaveText(qty(60));

    // La finestra dice che cosa si annulla, sta nello schermo e vuole un motivo.
    const dialog = page.getByTestId('void-dialog');
    const confirm = dialog.getByRole('button', { name: 'Annulla movimento' });
    await rows.first().getByRole('button', { name: 'Annulla movimento' }).click();
    await expect(dialog).toContainText('+50 kg');
    await expect(confirm).toBeInViewport();
    await expect.poll(async () => (await confirm.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    await confirm.click();
    await expect(dialog.getByTestId('void-error')).toContainText('Scrivi il motivo');
    await dialog.getByLabel('Motivo *').fill('Quantità sbagliata');
    await confirm.click();
    await expect(dialog).toHaveCount(0);

    // La riga resta al suo posto, riconoscibile; la giacenza non la conta più.
    await expect(rows).toHaveCount(2);
    await expect(rows.first().locator('s')).toHaveText('+50 kg');
    await expect(rows.first().getByTestId('movement-voided')).toContainText('Annullato');
    await expect(rows.first().getByTestId('movement-voided')).toContainText(`da ${author} il`);
    await expect(rows.first().getByTestId('movement-voided')).toContainText('Quantità sbagliata');
    await expect(rows.first().getByRole('button')).toHaveCount(0);
    await expect(page.getByTestId('stock-total')).toHaveText(qty(10));
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth)).toBeLessThanOrEqual(375);

    // Intanto un altro telefono scarica 4 kg: il carico da 10 non si può più annullare.
    await add('OUT', 4);
    await rows.nth(1).getByRole('button', { name: 'Annulla movimento' }).click();
    await expect(dialog).toContainText('+10 kg');
    await dialog.getByLabel('Motivo *').fill('Carico doppio');
    await confirm.click();
    await expect(dialog.getByTestId('void-error')).toContainText('già stata usata');
    await expect(dialog.getByTestId('void-error')).toBeInViewport();
    await expect(dialog.getByLabel('Motivo *')).toHaveValue('Carico doppio');
    await dialog.getByRole('button', { name: 'Non annullare' }).click();

    // Alla chiusura l'elenco si rilegge: c'è lo scarico e il carico è rimasto valido.
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(2)).toContainText('+10 kg');
    await expect(rows.nth(2).locator('s')).toHaveCount(0);
    await expect(page.getByTestId('stock-total')).toHaveText(qty(6));

    // Sul computer la tabella sta nello schermo: "Annulla movimento", ultima colonna, si vede senza scorrere di lato.
    // Con lotto e fornitore dal nome lungo, come nei dati veri: sono le colonne che la allargano.
    const post = async (path: string, body: object) => {
      const res = await apiFetch(path, { method: 'POST', token, body });
      expect(res.status).toBe(201);
      return res.json();
    };
    const supplierId = (await post('/api/v1/suppliers', { name: `Fornitore ${Date.now()}` })).id;
    const lotNumber = `LOTTO-${Date.now()}`;
    const lotId = (await post('/api/v1/lots', { product_id: productId, supplier_id: supplierId, lot_number: lotNumber, quantity: 5 })).id;
    await post('/api/v1/movements', { product_id: productId, supplier_id: supplierId, lot_id: lotId, type: 'IN', quantity: 5 });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await expect(rows).toHaveCount(4);
    await expect(page.locator('table')).toContainText(lotNumber);
    await expect(rows.nth(2).getByTestId('movement-voided')).toContainText('Quantità sbagliata');
    const beyond = await page.locator('table').evaluate((t) => t.parentElement!.scrollWidth - t.parentElement!.clientWidth);
    expect(beyond).toBe(0);
  });

  test('E2E-MOV-UI-11. Unità cambiata a finestra aperta (D70): spiegata nella finestra, corretta e salvata', async ({ page }) => {
    const productId = await createProduct(token);
    const productName = (await (await apiFetch(`/api/v1/products/${productId}`, { token })).json()).name;

    await login(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await openMovementsFor(page, productId);
    await page.getByRole('button', { name: '+ Nuovo movimento' }).click();
    const form = page.locator('form').filter({ has: page.getByLabel('Quantità *') });
    await form.getByLabel('Prodotto del movimento').fill(productName);
    await form.getByRole('button', { name: productName }).click();
    await expect(form.getByTestId('create-unit')).toHaveText('kg');
    await form.getByLabel('Quantità *').fill('0.5');
    await form.getByPlaceholder('Es. Ricevuta merce').fill('Bolla 12');

    // Intanto un altro telefono corregge l'unità dal Catalogo.
    const changed = await apiFetch(`/api/v1/products/${productId}`, { method: 'PATCH', token, body: { default_unit: 'g' } });
    expect(changed.status).toBe(200);
    const save = form.getByRole('button', { name: 'Crea movimento' });
    // Invio premuto due volte: il secondo non salva 0,5 nell'unità appena cambiata.
    await form.getByLabel('Quantità *').press('Enter');
    await page.waitForTimeout(250);
    await form.getByLabel('Quantità *').press('Enter');

    // Niente di registrato: la finestra resta aperta con i dati, l'unità nuova e il motivo.
    const error = form.getByTestId('create-error');
    await expect(error).toContainText('è cambiata da kg a g');
    await expect(error).toBeInViewport();
    await expect(form.getByTestId('create-unit')).toHaveText('g');
    await expect(form.getByTestId('create-product-selected')).toHaveText(productName);
    await expect(form.getByLabel('Quantità *')).toHaveValue('0.5');
    await expect(form.getByPlaceholder('Es. Ricevuta merce')).toHaveValue('Bolla 12');
    expect(await (await apiFetch(`/api/v1/movements?product_id=${productId}`, { token })).json()).toEqual([]);
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth)).toBeLessThanOrEqual(375);

    // Il messaggio resta mentre si corregge; poi il movimento si salva nell'unità nuova.
    await form.getByLabel('Quantità *').fill('500');
    await expect(error).toContainText('è cambiata da kg a g');
    await save.click();
    await expect(form).toHaveCount(0);
    const rows = page.getByTestId('movement-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('+500 g');
    await expect(rows.first()).toContainText('Bolla 12');
  });

  test('E2E-MOV-UI-06. 401 per API non autenticate', async () => {
    const res = await apiFetch('/api/v1/movements');
    expect(res.status).toBe(401);
  });
});
