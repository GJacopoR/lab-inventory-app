/**
 * E2E PR-12b: Ricette ed Etichette dal backend (API di PR-12a).
 *
 * Stack E2E isolato (PostgreSQL 55433, backend 8010, frontend 5174). Credenziali dell'admin E2E
 * lette a runtime da .env.e2e (mai stampate), come negli altri spec.
 *
 *  (a) crea ricetta dall'interfaccia (ingrediente = prodotto del magazzino) → prepara →
 *      anteprima dell'etichetta con codice lotto del server, ingredienti e allergeni;
 *  (b) modifica nome in etichetta e allergeni del prodotto dal dettaglio ricetta → la nuova
 *      preparazione li riporta in etichetta;
 *  (c) ingrediente digitato e non scelto; (d) finestra Allergeni con la rete interrotta;
 *  (e) allergeni da verificare: preparazione bloccata, collegamento alla finestra, conferma (D49);
 *  D69: lotti usati, scelti a mano, e dal lotto del fornitore alle etichette (pagina Tracciabilità).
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

/** Conferma via API gli allergeni del prodotto con questo nome (D49). */
async function confirmAllergens(t: string, name: string, allergens: string[], may_contain: string[]) {
  const [product] = await (await api(`/api/v1/products?search=${encodeURIComponent(name)}`, { token: t })).json();
  const res = await api(`/api/v1/products/${product.id}/allergens/confirm`, {
    method: 'POST', token: t, body: { allergens, may_contain, no_allergens: allergens.length === 0 },
  });
  expect(res.status).toBe(200);
}

/** Prepara dalla pagina della ricetta e restituisce la modale di anteprima su /labels?prep=. */
async function prepareFromDetail(page) {
  await page.getByRole('button', { name: 'Prepara e stampa etichetta' }).click();
  await page.getByRole('button', { name: 'Prepara etichetta' }).click();
  // Nessun prodotto di questi test ha lotti: l'app avvisa e non blocca (D69).
  await page.getByRole('button', { name: 'Prepara lo stesso' }).click();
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
    await confirmAllergens(t, productName, ['cereals_containing_gluten'], ['soybeans', 'milk']);

    await goTo(page, '/recipes');
    await page.getByRole('button', { name: 'Nuova ricetta' }).click();
    const modal = page.locator('form').filter({ hasText: 'Ingredienti' });
    await modal.locator('input').first().fill(recipeName);
    // Quantità con la virgola (D50): il browser rifiutava 1,5 e 0,5.
    await modal.getByLabel('Resa prevista', { exact: true }).fill('1,5');
    await modal.locator('select').first().selectOption('kg');
    await modal.getByRole('button', { name: 'Aggiungi' }).click();
    // Ingrediente cercato nel backend (D31), non scelto da un elenco precaricato.
    await modal.getByLabel('Prodotto ingrediente 1').fill(productName);
    await modal.getByRole('button', { name: new RegExp(productName) }).click();
    await expect(modal.getByTestId('ingredient-product-1-selected')).toHaveText(productName);
    await modal.getByLabel('Quantità ingrediente 1', { exact: true }).fill('0,5');
    await modal.locator('select').nth(1).selectOption('kg');
    await modal.getByRole('button', { name: 'Crea' }).click();

    await page.getByRole('link', { name: recipeName }).click();
    await expect(page.locator('h1', { hasText: recipeName })).toBeVisible({ timeout: 15000 });
    await expect(page.locator('table').getByText(productName)).toBeVisible();

    // Quantità svuotata: resta vuota e la preparazione è rifiutata (prima usava la resa).
    await page.getByRole('button', { name: 'Prepara e stampa etichetta' }).click();
    const prepared = page.getByLabel('Quantità preparata', { exact: true });
    await expect(prepared).toHaveValue('1,5');
    await prepared.fill('');
    await page.getByRole('button', { name: 'Prepara etichetta' }).click();
    await expect(page.getByTestId('prep-quantity-error')).toBeInViewport();
    await expect(prepared).toBeFocused();
    await expect(prepared).toHaveValue('');
    await prepared.fill('0,75');
    await page.getByRole('button', { name: 'Annulla' }).click();

    const preview = await prepareFromDetail(page);
    await expect(preview.locator('.print-title')).toHaveText(recipeName);
    // Il giorno del browser, proposto nel modulo e inviato al server (D43): non quello UTC, che in
    // Italia è ancora il giorno prima tra le 00:00 e le 01:00 (le 02:00 con l'ora legale).
    const ymd = await page.evaluate(() => {
      const d = new Date();
      return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    });
    await expect(preview.locator('.print-lot')).toHaveText(new RegExp(`^L${ymd}-\\d{2,}$`));
    await expect(preview).toContainText(`farina e2e ${stamp}`);
    await expect(preview).toContainText('Cereali contenenti glutine');
    await expect(preview.locator('.print-may-contain')).toHaveText('Può contenere: Soia, Latte');
    await expect(preview.locator('.print-qty')).toHaveText('Quantità netta: 0,75 kg');
    // L'operatore (email) non è in etichetta, né in anteprima né in stampa: solo una nota a schermo.
    await expect(preview).not.toContainText(E2E_ADMIN_EMAIL);
    await expect(page.locator('.print-label')).not.toContainText(E2E_ADMIN_EMAIL);
    await expect(page.getByTestId('label-screen-notes')).toContainText(E2E_ADMIN_EMAIL);

    // La preparazione è nel backend con lo stesso codice lotto.
    const prepId = Number(new URL(page.url()).searchParams.get('prep'));
    const saved = await (await api(`/api/v1/preparations/${prepId}`, { token: t })).json();
    await expect(preview.locator('.print-lot')).toHaveText(saved.lot_code);
    expect(saved.produced_quantity).toBe(0.75);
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
    // Secondo passo nella stessa finestra: riepilogo e conferma.
    await expect(page.getByTestId('allergens-confirm')).toContainText('Contiene: Uova, Latte. Può contenere: Frutta a guscio.');
    await page.getByRole('button', { name: 'Confermo gli allergeni' }).click();
    await expect(page.getByLabel('Contiene Uova')).toHaveCount(0);

    const product = await (await api(`/api/v1/products/${productId}`, { token: t })).json();
    expect(product.allergens).toEqual(['eggs', 'milk']);
    expect(product.may_contain).toEqual(['nuts']);
    expect(product.label_name).toBe(`crema e2e ${stamp}`);
    expect(product.allergens_verified_at).not.toBeNull();
    expect(product.allergens_verified_by_name).toBe(E2E_ADMIN_EMAIL);

    const preview = await prepareFromDetail(page);
    await expect(preview).toContainText(`crema e2e ${stamp}`);
    await expect(preview).toContainText('(Uova, Latte)');
    await expect(preview.locator('.print-may-contain')).toHaveText('Può contenere: Frutta a guscio');
  });

  test('due dispositivi sullo stesso prodotto: nessun allergene cancellato, pagina della ricetta aggiornata (D58)', async ({ page }) => {
    const stamp = Date.now().toString();
    const t = await token();
    const productId = await createProduct(t, `E2E-REC Farina due ${stamp}`, { allergens: ['cereals_containing_gluten'] });
    const productUrl = `/api/v1/products/${productId}`;
    const res = await api('/api/v1/recipes', {
      method: 'POST', token: t,
      body: { name: `E2E Ricetta due dispositivi ${stamp}`, expected_yield: 1, yield_unit: 'kg',
        ingredients: [{ product_id: productId, quantity: 1, unit: 'kg' }] },
    });
    expect(res.status).toBe(201);

    // Questo dispositivo apre la finestra; l'altro (API) aggiunge la soia e conferma.
    await goTo(page, `/recipes/${(await res.json()).id}`);
    const prepare = page.getByRole('button', { name: 'Prepara e stampa etichetta' });
    await expect(prepare).toBeDisabled({ timeout: 15000 });
    await page.locator('table').getByRole('button', { name: 'Allergeni' }).click();
    await expect(page.getByLabel('Contiene Cereali contenenti glutine')).toBeChecked({ timeout: 15000 });
    const both = ['cereals_containing_gluten', 'soybeans'];
    expect((await api(productUrl, { method: 'PATCH', token: t, body: { allergens: both } })).status).toBe(200);
    expect((await api(`${productUrl}/allergens/confirm`, {
      method: 'POST', token: t, body: { allergens: both, may_contain: [], no_allergens: false },
    })).status).toBe(200);

    await page.getByLabel('Contiene Uova').check();
    await page.getByRole('button', { name: 'Salva' }).click();
    const conflict = page.getByTestId('allergens-conflict');
    await expect(conflict).toContainText('Le tue modifiche non sono state salvate');
    await expect(conflict).toContainText('Contiene Uova: da aggiungere');
    await expect(page.getByLabel('Contiene Soia')).toBeChecked();
    await expect(page.getByLabel('Contiene Uova')).not.toBeChecked();
    await expect(page.getByTestId('allergens-state')).toContainText('Allergeni confermati il');
    const product = await (await api(productUrl, { token: t })).json();
    expect(product.allergens).toEqual(both);
    expect(product.allergens_verified_at).not.toBeNull();

    // Chiusa senza salvare: la ricetta mostra la conferma dell'altro dispositivo e si sblocca.
    await page.locator('form').getByRole('button', { name: 'Chiudi' }).click();
    await expect(page.getByTestId('allergens-to-verify')).toHaveCount(0);
    await expect(page.locator('table')).toContainText('Soia');
    await expect(prepare).toBeEnabled();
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

  test('D60: ricetta importata senza ingredienti: segnalata nel rapporto, non si può preparare', async ({ page }) => {
    const stamp = Date.now().toString();
    const t = await token();
    const name = `E2E Ricetta vuota ${stamp}`;
    const imported = await api('/api/v1/recipes/import', {
      method: 'POST', token: t,
      body: { recipes: [{ legacy_id: `e2e-vuota-${stamp}`, name, expected_yield: 1, yield_unit: 'kg',
        ingredients: [{ product_name: `E2E prodotto inesistente ${stamp}`, quantity: 1, unit: 'kg' }] }] },
    });
    expect(imported.status).toBe(200);
    expect((await imported.json()).recipes_without_ingredients).toEqual([name]);
    const [recipe] = await (await api(`/api/v1/recipes?search=${encodeURIComponent(name)}`, { token: t })).json();
    const refused = await api(`/api/v1/recipes/${recipe.id}/preparations`, {
      method: 'POST', token: t,
      body: { produced_quantity: 1, shelf_life_preset: '3_days', date_type: 'use_by', storage_condition: 'refrigerated' },
    });
    expect(refused.status).toBe(409);
    expect((await refused.json()).detail.code).toBe('recipe_without_ingredients');

    await goTo(page, `/recipes/${recipe.id}`);
    await expect(page.getByTestId('recipe-without-ingredients')).toContainText('non ha ingredienti', { timeout: 15000 });
    await expect(page.getByRole('button', { name: 'Prepara e stampa etichetta' })).toBeDisabled();
  });

  test('(e) allergeni da verificare: preparazione bloccata, collegamento, conferma, modifica che riblocca', async ({ page }) => {
    const stamp = Date.now().toString();
    const t = await token();
    const flour = await createProduct(t, `E2E-VER Farina ${stamp}`, { allergens: ['cereals_containing_gluten'] });
    const salt = await createProduct(t, `E2E-VER Sale ${stamp}`);
    const res = await api('/api/v1/recipes', {
      method: 'POST', token: t,
      body: { name: `E2E Ricetta verifica ${stamp}`, expected_yield: 1, yield_unit: 'kg',
        ingredients: [{ product_id: flour, quantity: 1, unit: 'kg' }, { product_id: salt, quantity: 20, unit: 'g' }] },
    });
    expect(res.status).toBe(201);
    const recipeId = (await res.json()).id;
    const refused = await api(`/api/v1/recipes/${recipeId}/preparations`, {
      method: 'POST', token: t,
      body: { produced_quantity: 1, shelf_life_preset: '3_days', date_type: 'use_by', storage_condition: 'refrigerated' },
    });
    expect(refused.status).toBe(409);
    expect((await refused.json()).detail.products.map((p: any) => p.id)).toEqual([flour, salt]);

    await goTo(page, `/recipes/${recipeId}`);
    const panel = page.getByTestId('allergens-to-verify');
    const prepare = page.getByRole('button', { name: 'Prepara e stampa etichetta' });
    await expect(panel).toBeVisible({ timeout: 15000 });
    await expect(prepare).toBeDisabled();

    await panel.getByRole('button', { name: `Verifica E2E-VER Farina ${stamp}` }).click();
    await page.getByRole('button', { name: 'Confermo gli allergeni' }).click();
    await expect(panel.getByRole('button')).toHaveCount(1);
    await panel.getByRole('button', { name: `Verifica E2E-VER Sale ${stamp}` }).click();
    const confirm = page.getByRole('button', { name: 'Confermo gli allergeni' });
    await expect(confirm).toBeDisabled();
    await page.getByLabel('Non contiene nessuno dei 14 allergeni').check();
    await confirm.click();
    await expect(panel).toHaveCount(0);

    // Pagina aperta da prima: un altro dispositivo cambia gli allergeni, il server rifiuta.
    await prepare.click();
    await api(`/api/v1/products/${salt}`, { method: 'PATCH', token: t, body: { may_contain: ['celery'] } });
    await page.getByRole('button', { name: 'Prepara etichetta' }).click();
    await page.getByRole('button', { name: 'Prepara lo stesso' }).click();
    await expect(panel).toContainText('Preparazione non creata.');
    await expect(page).toHaveURL(new RegExp(`/recipes/${recipeId}$`));
    await panel.getByRole('button', { name: `Verifica E2E-VER Sale ${stamp}` }).click();
    await page.getByLabel('Non contiene nessuno dei 14 allergeni').check();
    await page.getByRole('button', { name: 'Confermo gli allergeni' }).click();
    await expect(panel).toHaveCount(0);
    const preview = await prepareFromDetail(page);
    await expect(preview.locator('.print-may-contain')).toHaveText('Può contenere: Sedano');
    await expect(page.getByTestId('label-unverified')).toHaveCount(0);
  });

  test('D69: lotti usati nella preparazione, poi dal lotto del fornitore alle etichette (375 px)', async ({ page }) => {
    /** Nessuna parte della pagina o della finestra aperta esce di lato. */
    const expectNoOverflow = async (where: string) => {
      const wide = await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('main, .fixed .overflow-y-auto')]
          .filter((el) => el.scrollWidth > el.clientWidth)
          .map((el) => `${el.tagName} ${el.scrollWidth} > ${el.clientWidth}`));
      expect(wide, where).toEqual([]);
    };
    const stamp = Date.now().toString();
    const t = await token();
    const post = async (p: string, body: unknown) => {
      const res = await api(p, { method: 'POST', token: t, body });
      expect(res.status, await res.clone().text()).toBe(201);
      return res.json();
    };
    const [flourName, saltName] = [`E2E-LOT Farina di grano tenero ${stamp}`, `E2E-LOT Sale ${stamp}`];
    const flour = await createProduct(t, flourName, { allergens: ['cereals_containing_gluten'] });
    const salt = await createProduct(t, saltName);
    await confirmAllergens(t, flourName, ['cereals_containing_gluten'], []);
    await confirmAllergens(t, saltName, [], []);
    // Numero lungo e senza spazi: è il caso che allarga la pagina.
    const lotNumber = `F${stamp}-0123456789-ABCDEFGHIJ-0123456789`;
    const lot = await post('/api/v1/lots', { product_id: flour, lot_number: lotNumber, quantity: 5, expiry_date: '2030-06-30T00:00:00Z' });
    await post('/api/v1/movements', { product_id: flour, lot_id: lot.id, type: 'IN', quantity: 5 });
    const recipe = await post('/api/v1/recipes', {
      name: `E2E Ricetta lotti ${stamp}`, expected_yield: 1, yield_unit: 'kg',
      ingredients: [{ product_id: flour, quantity: 1, unit: 'kg' }, { product_id: salt, quantity: 20, unit: 'g' }],
    });

    await page.setViewportSize({ width: 375, height: 667 });
    await goTo(page, `/recipes/${recipe.id}`);
    await page.getByRole('button', { name: 'Prepara e stampa etichetta' }).click({ timeout: 15000 });
    const row = page.getByTestId('ingredient-lot');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(lotNumber);
    await expect(row).toContainText('Scade il 30/06/2030 · Giacenza 5 kg');
    await expect(row.getByRole('checkbox')).not.toBeChecked();
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.getByRole('button', { name: `Altri lotti di ${flourName}` }).click();
    const search = page.getByRole('searchbox', { name: `Cerca un lotto di ${flourName}` });
    await search.fill(stamp);
    await expect(page.getByTestId('ingredient-lots').getByRole('option')).toContainText(lotNumber);
    await expectNoOverflow('modulo con i lotti');
    await search.press('Escape');
    await row.click();
    await expect(row.getByRole('checkbox')).toBeChecked();
    // Un tocco sul bordo, fuori dalla finestra: chiede prima di perdere i lotti scelti.
    await page.mouse.click(4, 330);
    await expect(page.getByTestId('lots-unsaved')).toBeVisible();
    await page.getByRole('button', { name: 'Torna ai lotti' }).click();

    // Doppio tocco sul pulsante e poi su «Torna ai lotti»: il secondo tocco non risponde e non toglie il lotto.
    await page.getByRole('button', { name: 'Prepara etichetta' }).dblclick();
    const question = page.getByTestId('lots-confirm');
    await expect(question).toBeVisible();
    await question.getByRole('button', { name: 'Torna ai lotti' }).dblclick();
    await expect(question).toHaveCount(0);
    await expect(row.getByRole('checkbox')).toBeChecked();
    await page.getByRole('button', { name: 'Prepara etichetta' }).click();
    await expect(question).toContainText(`Senza lotto: ${saltName}`);
    await expect(question).not.toContainText('Scaduti');
    await expectNoOverflow('domanda sui lotti');
    await question.getByRole('button', { name: 'Prepara lo stesso' }).click();
    await expect(page).toHaveURL(/\/labels\?prep=\d+$/, { timeout: 15000 });
    await expect(page.locator('.print-none.border-2')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.print-label')).not.toContainText(lotNumber);
    const preparationsUrl = `/api/v1/recipes/${recipe.id}/preparations`;
    const first = await (await api(`/api/v1/preparations/${new URL(page.url()).searchParams.get('prep')}`, { token: t })).json();
    expect(first.ingredient_lots.map((l: any) => l.lot_id)).toEqual([lot.id]);
    await page.locator('button:has-text("Chiudi")').last().click();
    // La seconda da un telefono con l'app di prima, che non manda i lotti.
    const second = await post(preparationsUrl, {
      produced_quantity: 1, shelf_life_preset: '3_days', date_type: 'use_by', storage_condition: 'refrigerated',
    });
    // Una parte esce senza etichetta: dov'è andata è scritto solo nella nota.
    const note = `ceduti al ristorante Da Gino ${stamp}`;
    await post('/api/v1/movements', { product_id: flour, lot_id: lot.id, type: 'OUT', quantity: 1.5, note });

    // Menu su uno schermo basso: scorre fino in fondo.
    await page.setViewportSize({ width: 375, height: 480 });
    await page.getByRole('button', { name: 'Menu' }).click();
    const exit = page.locator('nav.fixed').getByRole('button', { name: 'Esci' });
    await exit.scrollIntoViewIfNeeded();
    await expect(exit).toBeInViewport({ ratio: 1 });
    await page.locator('nav.fixed').getByRole('link', { name: 'Tracciabilità' }).click();
    await page.setViewportSize({ width: 375, height: 667 });

    // Come viene scritto al telefono: spazi al posto dei trattini.
    await page.getByLabel('Numero di lotto').fill(`f${stamp} 0123456789 abc`);
    await expect(page.getByTestId('found-lot')).toHaveCount(1);
    await expectNoOverflow('risultati');
    await page.getByTestId('found-lot').click();
    const warning = page.getByTestId('possible-warning');
    await expect(warning).toContainText(`Un'altra preparazione con ${flourName} potrebbe averlo usato`);
    await expect(warning).toBeInViewport();
    const used = page.getByRole('region', { name: 'Usato in' }).getByTestId('traced-preparation');
    const possible = page.getByRole('region', { name: 'Potrebbero averlo usato' }).getByTestId('traced-preparation');
    await expect(used).toHaveCount(1);
    await expect(used).toContainText(first.lot_code);
    await expect(possible).toHaveCount(1);
    await expect(possible).toContainText(second.lot_code);
    const unloads = page.getByRole('region', { name: 'Uscite registrate a mano' }).getByTestId('lot-unload');
    await expect(unloads).toHaveCount(1);
    await expect(unloads).toContainText(note);
    await expect(unloads).toContainText('1,5 kg');
    await expectNoOverflow('pagina del lotto');

    // Il lotto dimenticato si aggiunge dopo: l'avviso sparisce.
    await possible.click();
    const ingredients = page.getByTestId('traced-ingredient');
    await expect(ingredients).toHaveCount(2);
    await expect(ingredients.nth(0)).toContainText('Lotto non indicato');
    await page.getByRole('button', { name: 'Correggi lotti' }).click();
    await expect(row).toHaveCount(1);
    await expectNoOverflow('finestra di correzione');
    await row.click();
    await page.getByRole('button', { name: 'Salva lotti' }).click();
    await expect(page.getByTestId('correct-lots')).toHaveCount(0);
    await expect(ingredients.nth(0)).toContainText(lotNumber);
    await expect(ingredients.nth(1)).toContainText('Lotto non indicato');
    await expectNoOverflow('lotti della preparazione');
    await page.getByRole('button', { name: 'Indietro' }).click();
    await expect(used).toHaveCount(2);
    await expect(warning).toHaveCount(0);

    // Tolto con una correzione: esce da «Usato in», ma la pagina del lotto lo dice.
    await used.filter({ hasText: second.lot_code }).click();
    await page.getByRole('button', { name: 'Correggi lotti' }).click();
    await expect(row.getByRole('checkbox')).toBeChecked();
    await row.click();
    await expect(row.getByRole('checkbox')).not.toBeChecked();
    await page.getByRole('button', { name: 'Salva lotti' }).click();
    await expect(page.getByTestId('correct-lots')).toHaveCount(0);
    await expect(ingredients.nth(0)).toContainText('Lotto non indicato');
    await expect(ingredients.nth(0).getByTestId('removed-lot')).toContainText(`Tolto: ${lotNumber}, da `);
    await expectNoOverflow('preparazione con un lotto tolto');
    await page.getByRole('button', { name: 'Indietro' }).click();
    await expect(used).toHaveCount(1);
    await expect(page.getByTestId('removed-warning')).toBeVisible();
    const removed = page.getByRole('region', { name: 'Tolto con una correzione' }).getByTestId('traced-preparation');
    await expect(removed).toHaveCount(1);
    await expect(removed).toContainText(second.lot_code);
    await expect(removed).toContainText('Tolto da ');
    await expect(possible).toContainText(second.lot_code);
    await expectNoOverflow('lotto tolto con una correzione');

    // Dall'archivio delle etichette: si trova anche con il lotto del fornitore e apre i lotti, non l'anteprima.
    await goTo(page, '/labels');
    await page.getByPlaceholder('Nome prodotto o numero lotto...').fill(`f${stamp} 0123456789`);
    await expect(page.getByTestId('preparation-card')).toHaveCount(1, { timeout: 15000 });
    await expect(page.getByTestId('card-lot')).toHaveText(`Contiene il lotto ${lotNumber} di ${flourName}`);
    await expect(page.getByRole('link', { name: 'Cerca questo numero in Tracciabilità' })).toBeVisible();
    await expectNoOverflow('etichette con quel lotto');
    await page.getByPlaceholder('Nome prodotto o numero lotto...').fill(recipe.name);
    const link = page.getByRole('link', { name: `Lotti usati: ${first.lot_code}` });
    await expect(link).toBeVisible({ timeout: 15000 });
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expectNoOverflow('archivio etichette');
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/traceability\\?preparation=${first.id}$`));
    await expect(page.getByTestId('preparation-lots')).toContainText(lotNumber);
    // Nelle giacenze manca solo la merce uscita a mano: le preparazioni non scaricano.
    const stock = await (await api(`/api/v1/movements/stock?product_id=${flour}`, { token: t })).json();
    expect(stock.map((s: any) => s.quantity)).toEqual([3.5]);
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
    await modal.getByLabel('Resa prevista', { exact: true }).fill('5');
    await modal.locator('select').first().selectOption('kg');
    await modal.getByRole('button', { name: 'Aggiungi' }).click();
    await modal.getByLabel('Prodotto ingrediente 1').fill(productName);
    await modal.getByRole('button', { name: new RegExp(productName) }).click();
    await modal.getByLabel('Quantità ingrediente 1', { exact: true }).fill('3');
    await modal.getByRole('button', { name: 'Aggiungi' }).click();
    const missing = modal.getByLabel('Prodotto ingrediente 2');
    await missing.fill(`Cozze non in catalogo ${stamp}`);
    // Invio nel campo di ricerca non invia il modulo.
    await missing.press('Enter');
    await modal.getByLabel('Quantità ingrediente 2', { exact: true }).fill('2');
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

  test('(D53) ingrediente che manca: creato dalla ricetta, allergeni confermati, ricetta pronta da preparare', async ({ page }) => {
    const stamp = Date.now().toString();
    const t = await token();
    const productName = `E2E-NEW Sale fino ${stamp}`;
    const recipeName = `E2E Ricetta prodotto nuovo ${stamp}`;

    await goTo(page, '/recipes');
    await page.getByRole('button', { name: 'Nuova ricetta' }).click();
    const modal = page.locator('form').filter({ hasText: 'Ingredienti' });
    // Campi delle quantità, con il tipo numerico o con la tastiera decimale (D50).
    const quantities = modal.locator('input[type="number"], input[inputmode="decimal"]');
    await modal.locator('input').first().fill(recipeName);
    await quantities.first().fill('5');
    await modal.locator('select').first().selectOption('kg');
    await modal.getByRole('button', { name: 'Aggiungi' }).click();
    const search = modal.getByLabel('Prodotto ingrediente 1');
    await search.fill(productName);
    const create = modal.getByRole('button', { name: `Crea «${productName}» come nuovo prodotto` });
    const dialog = page.getByTestId('quick-product-form');

    // Esc chiude solo la finestra del prodotto: la ricetta resta com'era.
    await create.click();
    await expect(dialog.getByLabel('Nome del prodotto')).toHaveValue(productName);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(modal.locator('input').first()).toHaveValue(recipeName);
    await expect(search).toHaveValue(productName);

    // Rete assente: errore nella finestra, il nome e l'unità restano.
    await search.click();
    await create.click();
    await dialog.getByLabel('Unità di misura').selectOption('g');
    const productsUrl = /\/api\/v1\/products$/;
    await page.route(productsUrl, (r) => (r.request().method() === 'POST' ? r.abort() : r.continue()));
    await dialog.getByRole('button', { name: 'Crea prodotto' }).click();
    await expect(page.getByTestId('quick-product-error')).toBeVisible();
    await expect(dialog.getByLabel('Nome del prodotto')).toHaveValue(productName);
    await page.unroute(productsUrl);
    await dialog.getByRole('button', { name: 'Crea prodotto' }).click();

    // Prodotto scelto nella riga e finestra degli allergeni aperta su di lui.
    await expect(modal.getByTestId('ingredient-product-1-selected')).toHaveText(productName);
    await page.getByLabel('Non contiene nessuno dei 14 allergeni').check();
    await page.getByRole('button', { name: 'Confermo gli allergeni' }).click();
    await expect(page.getByTestId('allergens-state')).toHaveCount(0);
    await expect(modal.locator('select').nth(1)).toHaveValue('g');
    await quantities.nth(1).fill('20');
    await modal.getByRole('button', { name: 'Crea', exact: true }).click();

    const list = await (await api(`/api/v1/products?search=${encodeURIComponent(productName)}`, { token: t })).json();
    expect(list.map((x: any) => [x.name, x.default_unit])).toEqual([[productName, 'g']]);
    await page.getByRole('link', { name: recipeName }).click();
    await expect(page.locator('table').getByText(productName)).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('allergens-to-verify')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Prepara e stampa etichetta' })).toBeEnabled();
  });
});
