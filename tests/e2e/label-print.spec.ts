/**
 * E2E D39 e D40: anteprima e stampa dell'etichetta aperta da una ricetta (/labels?prep=).
 *
 *  - D39: "Chiudi" toglie ?prep= dall'URL (replace) e la modale non si riapre; la stampa
 *    automatica parte una sola volta.
 *  - D43 (tutti i dispositivi): data di produzione visibile e modificabile, scadenza mostrata prima
 *    della conferma e uguale a quella stampata.
 *  - D40: il PDF dell'etichetta è di 1 sola pagina in A6 e in A4, anche con un archivio lungo
 *    dietro la modale (page.pdf solo in Chromium: chromium-e2e e mobile-android);
 *  - contenuto stampato (tutti i dispositivi): "Può contenere", testi italiani, ingredienti in
 *    ordine di peso anche con unità diverse, nessuna email dell'operatore;
 *  - D62: con una versione nuova dell'app in attesa non si stampa; dopo "Aggiorna ora" la pagina si
 *    ricarica sulla stessa etichetta e la stampa parte;
 *  - D67 (tutti i dispositivi): una preparazione annullata dice chi e perché e non si stampa, anche se
 *    l'ha annullata un altro telefono con l'archivio già aperto qui.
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

/** Prodotti e ricetta (30 g di sale scritti prima di 2 kg di farina) via API. */
async function makeRecipe(): Promise<{ recipeId: number; t: string }> {
  const login = await api('/api/v1/auth/login', { method: 'POST', body: { username: E2E_ADMIN_EMAIL, password: E2E_ADMIN_PASSWORD } });
  expect(login.status).toBe(200);
  const t = (await login.json()).access_token;
  const stamp = `${Date.now()}`.slice(-7);
  const productId = await created(await api('/api/v1/products', {
    method: 'POST', token: t, body: { name: `E2E-LBL Farina ${stamp}`, default_unit: 'kg', allergens: ['cereals_containing_gluten'], may_contain: ['nuts', 'soybeans'] },
  }));
  const saltId = await created(await api('/api/v1/products', {
    method: 'POST', token: t, body: { name: `E2E-LBL Sale ${stamp}`, default_unit: 'kg' },
  }));
  // Allergeni confermati: senza, il server rifiuta la preparazione (D49).
  for (const [id, body] of [
    [productId, { allergens: ['cereals_containing_gluten'], may_contain: ['nuts', 'soybeans'], no_allergens: false }],
    [saltId, { allergens: [], may_contain: [], no_allergens: true }],
  ] as const) {
    expect((await api(`/api/v1/products/${id}/allergens/confirm`, { method: 'POST', token: t, body })).status).toBe(200);
  }
  const recipeId = await created(await api('/api/v1/recipes', {
    method: 'POST', token: t,
    body: { name: `E2E Etichetta stampa ${stamp}`, expected_yield: 2, yield_unit: 'kg', ingredients: [{ product_id: saltId, quantity: 30, unit: 'g' }, { product_id: productId, quantity: 2, unit: 'kg' }] },
  }));
  return { recipeId, t };
}

/** Ricetta e preparazione di oggi via API: id della preparazione. */
async function makePreparation(date_type = 'use_by', storage_condition = 'refrigerated'): Promise<number> {
  const { recipeId, t } = await makeRecipe();
  return created(await api(`/api/v1/recipes/${recipeId}/preparations`, {
    method: 'POST', token: t,
    body: { produced_quantity: 2, produced_unit: 'kg', shelf_life_preset: '3_days', date_type, storage_condition },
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

  test('D62: versione nuova in attesa: nessuna stampa; "Aggiorna ora" ricarica la stessa etichetta e stampa', async ({ page }) => {
    const prepId = await makePreparation();
    // Lo stack E2E non ha un service worker: se ne simula uno con un aggiornamento in attesa. Dopo la
    // ricarica torna quello vero (assente), come con la versione nuova già in uso.
    await page.evaluate(() => {
      const container = new EventTarget() as any;
      const reg = new EventTarget() as any;
      reg.update = async () => undefined;
      reg.waiting = { postMessage: () => container.dispatchEvent(new Event('controllerchange')) };
      container.controller = reg.active = {};
      container.getRegistration = async () => reg;
      Object.defineProperty(navigator, 'serviceWorker', { value: container, configurable: true });
    });
    await goTo(page, `/labels?prep=${prepId}`);
    const notice = page.getByTestId('label-update-needed');
    await expect(notice).toContainText('aggiorna prima di stampare', { timeout: 15000 });
    await expect(notice).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Stampa etichetta' })).toBeDisabled();
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => (window as any).__prints)).toBe(0);

    await Promise.all([page.waitForEvent('load'), notice.getByRole('button', { name: 'Aggiorna ora' }).click()]);
    await expect(page.getByRole('heading', { name: 'Anteprima etichetta' })).toBeVisible({ timeout: 15000 });
    expect(new URL(page.url()).search).toBe(`?prep=${prepId}`);
    await expect.poll(() => page.evaluate(() => (window as any).__prints)).toBe(1);
    await expect(notice).toHaveCount(0);
  });

  test('contenuto stampato: può contenere, testi italiani, ordine di peso, nessun operatore', async ({ page }) => {
    const prepId = await makePreparation('best_before', 'dry_place');
    await goTo(page, `/labels?prep=${prepId}`);
    await expect(page.getByRole('heading', { name: 'Anteprima etichetta' })).toBeVisible({ timeout: 15000 });
    for (const block of ['.print-none.border-2', '.print-label']) {
      const text = (await page.locator(block).textContent()) ?? '';
      expect(text, block).toContain('Può contenere: Soia, Frutta a guscio');
      expect(text, block).toMatch(/Da consumarsi preferibilmente entro il \d{1,2}\/\d{1,2}\/\d{4}/);
      expect(text, block).toContain('Conservare in luogo fresco e asciutto');
      expect(text, block).toMatch(/Farina \d+ \(Cereali contenenti glutine\), E2E-LBL Sale/);
      expect(text, block).not.toContain(E2E_ADMIN_EMAIL);
      expect(text, block).not.toMatch(/Best before|aspro/);
    }
    await expect(page.getByTestId('label-wrong-order')).toHaveCount(0);
    await expect(page.getByTestId('label-unverified')).toHaveCount(0);
  });

  test('D43: etichetta fatta il giorno dopo la produzione, scadenza mostrata e stampata', async ({ page }) => {
    const { recipeId, t } = await makeRecipe();
    // Giorni di calendario del browser: AAAA-MM-GG, GG/MM/AAAA (modulo) e come stampati in etichetta.
    const day = (offset: number) => page.evaluate((n) => {
      const now = new Date();
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, 12);
      const [y, m, g] = [`${d.getFullYear()}`, `${d.getMonth() + 1}`.padStart(2, '0'), `${d.getDate()}`.padStart(2, '0')];
      return { iso: `${y}-${m}-${g}`, shown: `${g}/${m}/${y}`, printed: d.toLocaleDateString('it-IT') };
    }, offset);
    const [today, tomorrow, yesterday] = [await day(0), await day(1), await day(-1)];

    await goTo(page, `/recipes/${recipeId}`);
    await page.getByRole('button', { name: 'Prepara e stampa etichetta' }).click();
    const field = page.getByLabel('Data di produzione');
    const expiry = page.getByTestId('prep-expiry');
    await expect(field).toHaveValue(today.iso);
    await expect(expiry).toHaveText(`Scadenza: ${(await day(7)).shown}`);

    // Campo comodo da toccare (finita l'animazione della finestra) e dentro la finestra sul telefono.
    const form = page.locator('form').filter({ has: field });
    await expect.poll(async () => (await field.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const [box, formBox] = [(await field.boundingBox())!, (await form.boundingBox())!];
    expect(box.x).toBeGreaterThanOrEqual(formBox.x - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(formBox.x + formBox.width + 1);

    await field.fill(tomorrow.iso);
    await expect(form.getByText('La data di produzione non può essere nel futuro.').first()).toBeVisible();
    await expect(expiry).toHaveCount(0);
    await page.getByRole('button', { name: 'Prepara etichetta' }).click();
    await expect(field).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/recipes/${recipeId}$`));

    await field.fill(yesterday.iso);
    const expires = await day(6);
    await expect(expiry).toHaveText(`Scadenza: ${expires.shown}`);
    await page.getByRole('button', { name: 'Prepara etichetta' }).click();
    await page.getByRole('button', { name: 'Prepara lo stesso' }).click(); // prodotti senza lotti (D69)
    await expect(page).toHaveURL(/\/labels\?prep=\d+$/, { timeout: 15000 });
    await expect(page.getByRole('heading', { name: 'Anteprima etichetta' })).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.print-label')).toContainText(`entro il ${expires.printed}`);
    await expect(page.locator('.print-label')).toContainText(`L${yesterday.iso.replace(/-/g, '')}-`);

    const prepId = Number(new URL(page.url()).searchParams.get('prep'));
    const saved = await (await api(`/api/v1/preparations/${prepId}`, { token: t })).json();
    expect([saved.produced_at, saved.expires_at]).toEqual([yesterday.iso, expires.iso]);
  });

  test('D67: preparazione annullata dalla lista: scheda con autore e motivo, etichetta non più stampabile', async ({ page }) => {
    const prepId = await makePreparation();
    const login = await api('/api/v1/auth/login', { method: 'POST', body: { username: E2E_ADMIN_EMAIL, password: E2E_ADMIN_PASSWORD } });
    const saved = await (await api(`/api/v1/preparations/${prepId}`, { token: (await login.json()).access_token })).json();
    await goTo(page, '/labels');
    // Il codice lotto riparte ogni giorno: con il nome della ricetta la scheda è una sola.
    await page.getByPlaceholder('Nome prodotto o numero lotto...').fill(saved.label.foodNameSnapshot);
    const card = page.getByTestId('preparation-card');
    await expect(card).toHaveCount(1, { timeout: 15000 });
    await expect(card).toContainText(saved.lot_code);

    await card.getByRole('button', { name: 'Annulla preparazione' }).click();
    const dialog = page.getByTestId('void-dialog');
    await expect(dialog).toContainText(saved.lot_code);
    await expect(page.getByRole('heading', { name: 'Anteprima etichetta' })).toHaveCount(0);
    await dialog.getByLabel('Motivo *').fill('Etichetta errata');
    await dialog.getByRole('button', { name: 'Annulla preparazione' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(card).toContainText(/Annullata da .+ il \d{2}\/\d{2}\/\d{4} alle \d{2}:\d{2}: Etichetta errata/);
    await expect(card.getByRole('button')).toHaveCount(0);

    // Anche dal collegamento che stampa da solo: avviso e nessuna stampa.
    await goTo(page, `/labels?prep=${prepId}`);
    await expect(page.getByTestId('label-voided')).toContainText('non usare questa etichetta', { timeout: 15000 });
    await expect(page.getByTestId('label-voided')).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Stampa etichetta' })).toBeDisabled();
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => (window as any).__prints)).toBe(0);
  });

  test('D67: annullata da un altro telefono con l\'archivio già aperto: l\'anteprima se ne accorge e non stampa', async ({ page }) => {
    const prepId = await makePreparation();
    const login = await api('/api/v1/auth/login', { method: 'POST', body: { username: E2E_ADMIN_EMAIL, password: E2E_ADMIN_PASSWORD } });
    const token = (await login.json()).access_token;
    const saved = await (await api(`/api/v1/preparations/${prepId}`, { token })).json();
    await goTo(page, '/labels');
    await page.getByPlaceholder('Nome prodotto o numero lotto...').fill(saved.label.foodNameSnapshot);
    const card = page.getByTestId('preparation-card');
    await expect(card).toHaveCount(1, { timeout: 15000 });
    const print = page.getByRole('button', { name: 'Stampa etichetta' });

    // Ancora valida: si stampa con un tocco.
    await card.click({ position: { x: 20, y: 20 } });
    await expect(print).toBeEnabled({ timeout: 15000 });
    await print.click();
    await expect.poll(() => page.evaluate(() => (window as any).__prints)).toBe(1);
    await page.locator('button:has-text("Chiudi")').last().click();
    await expect(print).toHaveCount(0);

    const voided = await api(`/api/v1/preparations/${prepId}/void`, { method: 'POST', token, body: { reason: 'Allergeni sbagliati' } });
    expect(voided.status, await voided.clone().text()).toBe(200);
    await expect(card).not.toContainText('Annullata');
    await card.click({ position: { x: 20, y: 20 } });
    await expect(page.getByTestId('label-voided')).toContainText('Allergeni sbagliati', { timeout: 15000 });
    await expect(page.getByTestId('label-voided')).toBeInViewport();
    await expect(print).toBeDisabled();
    expect(await page.evaluate(() => (window as any).__prints)).toBe(1);
    await page.locator('button:has-text("Chiudi")').last().click();
    await expect(card).toContainText('Allergeni sbagliati');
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
