/**
 * E2E tests for M1B-B-SYNC-14D: OCR → Review → Create Lots (backend).
 *
 * These tests run against the isolated E2E stack:
 *   - PostgreSQL on port 55433 (db: inventory_e2e)
 *   - Backend FastAPI on port 8010
 *   - Frontend Vite dev server on port 5174
 *   - OCR service on port 8008 (container invapp-ocr-service, NOT managed by lifecycle)
 *
 * Scenarios:
 *  1. Login as E2E admin → upload immagine sintetica → OCR via backend → review imposta valori noti
 *     → salva review → crea prodotto → crea lotti → verifica documento 'linked' e stock sul backend.
 *  2. Reload dopo salvataggio review: la review persiste sul backend (verificato via API).
 *
 * Credentials: E2E admin user from .env.e2E (never committed).
 */

import { test, expect } from '@playwright/test';
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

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
// Configurabile per diagnostica (es. backend in primo piano su 8011, stesso DB E2E).
const BACKEND_BASE = process.env.E2E_BACKEND_URL || 'http://localhost:8010';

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

async function gotoDocuments(page: any) {
  await page.click('a[href="/documents"], nav a:has-text("Documenti")');
  await page.waitForURL(/.*\/documents/);
  await expect(page.locator('h1:has-text("Documenti")').first()).toBeVisible({ timeout: 10000 });
}

/** Genera un'immagine PNG sintetica (tabella con griglia) leggibile dall'OCR.
 *
 * Il servizio OCR (invapp-ocr-service, repository esterno) fallisce con
 * IndexError (table_reconstruction.py:983) su immagini di solo testo.
 * La variante con tabella e griglia viene parsata correttamente (200).
 * Nessun dato reale: solo testo sintetico di prova.
 */
/** Righe prodotto disegnate nell'immagine sintetica (ordine atteso dall'OCR). */
const OCR_FIXTURE_PRODUCTS = [
  { name: 'Olio Extravergine', quantity: 5 },
  { name: 'Branzino fresco', quantity: 10 },
  { name: 'Pomodoro', quantity: 3 },
];

function makeOcrImage(): string {
  const dir = path.join(__dirname, '../../tmp');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `e2e-ocr-${Date.now()}.png`);
  // Font scalabile da una lista di candidati (macOS, Linux); in mancanza,
  // load_default(size=...) di Pillow >= 10.1. Il font bitmap minuscolo non è
  // leggibile dall'OCR: in quel caso lo script esce con FONT_MISSING.
  const script = `
import sys
from PIL import Image, ImageDraw, ImageFont
CANDIDATES = [
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/Library/Fonts/Arial Unicode.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
]
def load(size):
    for c in CANDIDATES:
        try:
            return ImageFont.truetype(c, size)
        except Exception:
            pass
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        print('FONT_MISSING', file=sys.stderr)
        sys.exit(3)
f, fh = load(42), load(30)
img = Image.new('RGB', (1000, 700), 'white')
d = ImageDraw.Draw(img)
d.text((50, 30), 'FATTURA E2E', fill='black', font=f)
d.text((50, 90), 'Fornitore: Fornitore Test', fill='black', font=fh)
d.text((50, 130), 'Data: 2027-12-01', fill='black', font=fh)
cols = [('Descrizione', 50), ('Quantita', 350), ('Unita', 500), ('Lotto/Scadenza', 650)]
y = 200
for nome, x in cols:
    d.text((x, y), nome, fill='black', font=fh)
    d.line([(x, y+40), (x+120, y+40)], fill='black', width=2)
y += 50
righe = [('Olio Extravergine', '5', 'kg', 'LOT-001 / 2028-01-01'), ('Branzino fresco', '10', 'kg', 'LOT-002 / 2028-02-01'), ('Pomodoro', '3', 'kg', 'LOT-003 / 2028-03-01')]
for riga in righe:
    for val, x in zip(riga, [50, 350, 500, 650]):
        d.text((x, y), val, fill='black', font=fh)
        d.line([(x, y+35), (x+120, y+35)], fill='black', width=2)
    y += 45
img.save(sys.argv[1])
`;
  try {
    execFileSync('python3', ['-c', script, filePath], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (err: any) {
    const stderr = String(err?.stderr ?? '');
    if (stderr.includes('FONT_MISSING')) {
      throw new Error(
        'Fixture OCR: nessun font scalabile disponibile (né candidati né load_default(size)). '
        + 'Il font bitmap di default non è leggibile dall\'OCR: installa DejaVu/Liberation o aggiorna Pillow.',
      );
    }
    throw new Error(`Fixture OCR: generazione immagine fallita: ${stderr.trim()}`);
  }
  return filePath;
}

/**
 * Carica il file e restituisce l'id del documento dalla risposta di
 * POST /documents/upload (non dal testo della riga: il nome file contiene un
 * timestamp che verrebbe scambiato per l'id).
 */
async function uploadAndGetDocumentId(page: any, filePath: string): Promise<number> {
  const uploadResponse = page.waitForResponse(
    (res: any) => res.url().includes('/api/v1/documents/upload') && res.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await page.setInputFiles('input#document-file-upload', filePath);
  const res = await uploadResponse;
  expect(res.status(), 'POST /documents/upload deve rispondere 201').toBe(201);
  const body = await res.json();
  expect(typeof body.id, 'la risposta di upload deve contenere un id numerico').toBe('number');
  return body.id;
}

/** Riga sotto i pulsanti che dice che cosa manca per creare i lotti. */
const createLotsDisabledReason = (page: any) => page.getByTestId('review-incomplete');

/** Imposta nella review valori noti per l'header (persistiti con "Salva revisione"). */
async function setKnownHeaderValues(page: any, documentNumber: string) {
  const docNumber = page.locator('input[name="documentNumber"]');
  await docNumber.scrollIntoViewIfNeeded();
  await docNumber.fill(documentNumber);
}

/** Attende la review e verifica che l'OCR abbia estratto le righe prodotto. */
async function expectReviewWithItems(page: any) {
  await expect(page.locator('h2:has-text("Review documento")')).toBeVisible({ timeout: 90_000 });
  const errorBox = page.locator('text=Errore durante l\'elaborazione');
  if (await errorBox.isVisible()) {
    throw new Error(`OCR fallito: ${await errorBox.locator('..').textContent()}`);
  }
  const matching = page.locator('div:has(> h2:has-text("Abbinamento prodotti"))');
  await expect(matching).toBeVisible({ timeout: 10_000 });
  const rows = matching.locator('div.mb-3:has(input[placeholder="Lotto"])');
  const count = await rows.count();
  if (count === 0) {
    throw new Error(
      'L\'OCR non ha estratto righe prodotto dall\'immagine sintetica: '
      + 'impossibile verificare la creazione lotti (controlla font della fixture e servizio OCR su 8008).',
    );
  }
  return { matching, rows, count };
}

test.describe('E2E - OCR → Review → Create Lots (M1B-B-SYNC-14D)', () => {
  test.setTimeout(180_000);
  let token: string;
  let documentId: number | null = null;
  let tempFile: string | null = null;
  let capturedResponses: Array<{ url: string; status: number; method?: string }> = [];
  let capturedConsole: Array<string> = [];
  let capturedRequestFailed: Array<{ url: string; errorText?: string }> = [];
  let ocrResponseInfo: { url: string; status: number; durationMs: number } | null = null;

  test.beforeAll(async () => {
    token = await getAccessToken();
  });

  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
    capturedResponses = [];
    capturedConsole = [];
    capturedRequestFailed = [];
    ocrResponseInfo = null;

    page.on('request', (request) => {
      const url = request.url();
      if (url.includes('/api/v1/documents') || url.includes('/api/v1/products') || url.includes('/ocr')) {
        capturedResponses.push({ url, status: 0, method: request.method() as string });
      }
    });
    page.on('requestfailed', (request) => {
      const url = request.url();
      if (url.includes('/api/v1/documents') || url.includes('/api/v1/products') || url.includes('/ocr')) {
        capturedRequestFailed.push({ url, errorText: request.failure()?.errorText });
      }
    });
    page.on('response', (response) => {
      const url = response.url();
      if (
        url.includes('/api/v1/documents') ||
        url.includes('/api/v1/products') ||
        url.includes('/ocr')
      ) {
        const entry = capturedResponses.find((e) => e.url === url && e.status === 0);
        if (entry) {
          entry.status = response.status();
          entry.method = (entry.method || response.request().method()) as string;
        } else {
          capturedResponses.push({ url, status: response.status(), method: response.request().method() as string });
        }
        // Traccia la risposta OCR per diagnostica (senza stampare corpi).
        if (url.includes('/api/v1/documents/') && url.includes('/ocr')) {
          ocrResponseInfo = { url, status: response.status(), durationMs: 0 };
        }
        // Header CORS preflight
        if (url.includes('/api/v1/documents') && response.request().method() === 'OPTIONS') {
          const acao = response.headers()['access-control-allow-origin'];
          capturedConsole.push(`[CORS] OPTIONS ${url} access-control-allow-origin=${acao ?? 'assente'}`);
        }
      }
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error' || msg.type() === 'warning') {
        capturedConsole.push(`[${msg.type()}] ${msg.text()}`);
      }
    });
  });

  test.afterEach(async () => {
    if (tempFile) {
      try { fs.unlinkSync(tempFile); } catch { /* ignore */ }
      tempFile = null;
    }
    documentId = null;
    // Report diagnostico delle chiamate di rete catturate (nessun segreto).
    console.log('[E2E-DEBUG] risposte catturate:', JSON.stringify(capturedResponses, null, 2));
    console.log('[E2E-DEBUG] richieste fallite:', JSON.stringify(capturedRequestFailed, null, 2));
    console.log('[E2E-DEBUG] risposta OCR:', JSON.stringify(ocrResponseInfo, null, 2));
    console.log('[E2E-DEBUG] errori console:', JSON.stringify(capturedConsole, null, 2));
  });

  /** Esegue OCR via UI registrando la risposta (status e durata, nessun corpo). */
  async function runOcr(page: any) {
    await expect(page.locator('button:has-text("Analizza con OCR")').first()).toBeVisible({ timeout: 10000 });
    const ocrStart = Date.now();
    const ocrResponse = page.waitForResponse(
      (res: any) =>
        res.url().includes('/api/v1/documents/') &&
        res.url().includes('/ocr') &&
        res.request().method() === 'POST',
      { timeout: 100_000 },
    );
    await page.click('button:has-text("Analizza con OCR")');
    const res = await ocrResponse;
    ocrResponseInfo = { url: res.url(), status: res.status(), durationMs: Date.now() - ocrStart };
    expect(res.status(), 'POST /documents/{id}/ocr deve rispondere 200').toBe(200);
  }

  test('E2E-OCR-01. upload immagine → OCR backend → review valori noti → salva → crea lotto → verifica linked + stock', async ({ page }) => {
    const runId = Date.now();
    await login(page);
    await gotoDocuments(page);

    tempFile = makeOcrImage();
    documentId = await uploadAndGetDocumentId(page, tempFile);
    await expect(page.locator(`text=${path.basename(tempFile)}`).first()).toBeVisible({ timeout: 15000 });

    await runOcr(page);
    const { matching, rows, count } = await expectReviewWithItems(page);
    expect(count).toBe(OCR_FIXTURE_PRODUCTS.length);

    // Review: valori noti sull'header.
    const documentNumber = `E2E-DOC-${runId}`;
    await setKnownHeaderValues(page, documentNumber);

    // Abbinamento: per ogni riga quantità, unità, lotto univoco e scadenza noti;
    // se nessun prodotto esistente è stato abbinato, crea un nuovo prodotto.
    const lotNumbers: string[] = [];
    const createdLots: Array<{ productId: number; lotNumber: string; quantity: number }> = [];
    for (let i = 0; i < count; i++) {
      const row = rows.nth(i);
      const expected = OCR_FIXTURE_PRODUCTS[i];
      const newName = row.locator('input[placeholder="Nome nuovo prodotto"]');
      if (await newName.isVisible()) {
        await newName.fill(expected.name);
        await row.getByLabel('Unità del prodotto nuovo').selectOption('kg');
      }
      await row.locator('input[placeholder="Quantità"]').fill(String(expected.quantity));
      await row.getByLabel('Unità', { exact: true }).selectOption('kg');
      const lot = `E2E-${runId}-${i + 1}`;
      lotNumbers.push(lot);
      await row.locator('input[placeholder="Lotto"]').fill(lot);
      await row.locator('input[placeholder="Scadenza"]').fill(`2028-0${i + 1}-01`);
    }
    await expect(matching).toBeVisible();

    // Fornitore della merce (D66): il nome letto dall'OCR è una proposta, qui se ne aggiunge uno nuovo.
    const supplierName = `E2E Fornitore ${runId}`;
    const supplier = page.getByTestId('review-supplier');
    await expect(createLotsDisabledReason(page)).toContainText('scegli il fornitore');
    await supplier.getByLabel('oppure aggiungi un fornitore nuovo').fill(supplierName);
    await supplier.getByRole('button', { name: 'Aggiungi fornitore' }).click();
    await expect(page.getByTestId('review-supplier-selected')).toContainText(supplierName);

    // Salva la review (stato 'reviewed' sul backend).
    await page.click('button:has-text("Salva revisione")');
    await expect(page.locator('text=Revisione salvata con successo.').first()).toBeVisible({ timeout: 15000 });

    // Crea i lotti: passo obbligatorio.
    const createLotsButton = page.locator('button:has-text("Conferma e crea lotti")');
    await expect(createLotsButton, 'il pulsante "Conferma e crea lotti" deve essere abilitato').toBeEnabled({ timeout: 10000 });
    const createLotsResponse = page.waitForResponse(
      (res: any) => res.url().includes(`/api/v1/documents/${documentId}/create-lots`) && res.request().method() === 'POST',
      { timeout: 30_000 },
    );
    await createLotsButton.click();
    expect((await createLotsResponse).status(), 'POST /create-lots deve rispondere 201').toBe(201);
    await expect(page.locator('text=Documento collegato e lotti creati.').first()).toBeVisible({ timeout: 15000 });

    // Verifiche dal backend: documento 'linked', lotti creati, stock del documento.
    const docRes = await apiFetch(`/api/v1/documents/${documentId}`, { token });
    expect(docRes.status).toBe(200);
    const doc = await docRes.json();
    expect(doc.status).toBe('linked');
    expect(doc.has_review).toBe(true);

    for (let i = 0; i < lotNumbers.length; i++) {
      const lotsRes = await apiFetch(`/api/v1/lots?search=${encodeURIComponent(lotNumbers[i])}`, { token });
      expect(lotsRes.status).toBe(200);
      const lots = await lotsRes.json();
      const lot = lots.find((l: any) => l.lot_number === lotNumbers[i]);
      expect(lot, `lotto ${lotNumbers[i]} creato sul backend`).toBeDefined();
      expect(lot.quantity).toBe(OCR_FIXTURE_PRODUCTS[i].quantity);
      createdLots.push({ productId: lot.product_id, lotNumber: lot.lot_number, quantity: lot.quantity });
    }

    const stockRes = await apiFetch(`/api/v1/movements/stock-by-document?document_id=${documentId}`, { token });
    expect(stockRes.status).toBe(200);
    const stock = await stockRes.json();
    expect(Array.isArray(stock)).toBe(true);
    const entry = stock.find((s: any) => s.document_id === documentId);
    expect(entry, 'stock aggregato per il documento').toBeDefined();
    const expectedTotal = OCR_FIXTURE_PRODUCTS.reduce((sum, p) => sum + p.quantity, 0);
    expect(entry.movements_count).toBe(OCR_FIXTURE_PRODUCTS.length);
    expect(entry.total_in).toBe(expectedTotal);
    expect(entry.net_quantity).toBe(expectedTotal);

    // PR-6 (audit D06): i lotti creati da create-lots compaiono in /inventory, letto dal backend.
    await page.evaluate(() => {
      window.history.pushState({}, '', '/inventory');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page.locator('h1:has-text("Inventario")').first()).toBeVisible({ timeout: 10000 });
    for (let i = 0; i < createdLots.length; i++) {
      const created = createdLots[i];
      const searched = page.waitForResponse(
        (res: any) => res.url().includes('/api/v1/inventory?') && res.url().includes('search='),
        { timeout: 15000 },
      );
      await page.fill('[data-testid="inventory-search"]', OCR_FIXTURE_PRODUCTS[i].name);
      expect((await searched).status(), 'GET /inventory con ricerca').toBe(200);
      const row = page.locator(`[data-testid="inventory-row"][data-product-id="${created.productId}"]`);
      // Più prodotti possono avere lo stesso nome (esecuzioni precedenti): pagina finché compare.
      for (let pageNo = 0; pageNo < 20 && (await row.count()) === 0; pageNo++) {
        const more = page.locator('button:has-text("Carica altri")');
        if ((await more.count()) === 0) break;
        await more.click();
        await page.waitForTimeout(300);
      }
      await expect(row, `prodotto ${created.productId} in /inventory`).toBeVisible({ timeout: 10000 });
      await row.locator('button:has-text("Dettagli")').click();
      // Il dettaglio è nel DOM due volte (scheda mobile nascosta e tabella desktop): solo quello visibile.
      const lotRow = page.locator('[data-testid="inventory-lot-row"]:visible', { hasText: created.lotNumber });
      await expect(lotRow, `lotto ${created.lotNumber} nel dettaglio inventario`).toBeVisible({ timeout: 10000 });
      await expect(lotRow).toContainText(`${created.quantity} kg`);
      await row.locator('button:has-text("Chiudi")').click();
    }
  });

  test('E2E-OCR-02. reload dopo salvataggio review: la review persiste sul backend', async ({ page }) => {
    const runId = Date.now();
    await login(page);
    await gotoDocuments(page);

    tempFile = makeOcrImage();
    documentId = await uploadAndGetDocumentId(page, tempFile);
    await expect(page.locator(`text=${path.basename(tempFile)}`).first()).toBeVisible({ timeout: 15000 });

    await runOcr(page);
    const { count } = await expectReviewWithItems(page);
    expect(count).toBe(OCR_FIXTURE_PRODUCTS.length);

    // Review con valore noto, salvata senza creare lotti.
    const documentNumber = `E2E-DOC-${runId}`;
    await setKnownHeaderValues(page, documentNumber);
    await page.click('button:has-text("Salva revisione")');
    await expect(page.locator('text=Revisione salvata con successo.').first()).toBeVisible({ timeout: 15000 });

    // Ricarica la pagina: lo stato UI torna idle, ma la review è sul backend.
    await page.reload();
    await page.waitForURL(/.*\/documents/);
    await login(page);
    await gotoDocuments(page);

    const reviewRes = await apiFetch(`/api/v1/documents/${documentId}/review`, { token });
    expect(reviewRes.status).toBe(200);
    const review = await reviewRes.json();
    expect(review.version).toBe(1);
    expect(review.header.documentNumber).toBe(documentNumber);
    expect(Array.isArray(review.items)).toBe(true);
    expect(review.items.length).toBe(OCR_FIXTURE_PRODUCTS.length);
    expect(review.items.map((it: any) => it.productName)).toEqual(OCR_FIXTURE_PRODUCTS.map((p) => p.name));

    const docRes = await apiFetch(`/api/v1/documents/${documentId}`, { token });
    expect(docRes.status).toBe(200);
    const doc = await docRes.json();
    expect(doc.status).toBe('reviewed');
    expect(doc.has_review).toBe(true);
    expect(doc.review_version).toBe(1);
  });

  test('E2E-OCR-03. correzioni e riga rimossa nel primo blocco, 500 g su un prodotto in kg: lotti giusti (D46, D47)', async ({ page }) => {
    const runId = Date.now();
    const existing = await (await apiFetch('/api/v1/products', {
      method: 'POST', token, body: { name: `E2E Burro ${runId}`, default_unit: 'kg' },
    })).json();
    await login(page);
    await gotoDocuments(page);
    tempFile = makeOcrImage();
    documentId = await uploadAndGetDocumentId(page, tempFile);
    await runOcr(page);
    const { rows, count } = await expectReviewWithItems(page);
    expect(count).toBe(OCR_FIXTURE_PRODUCTS.length);

    // Primo blocco ("Review documento"): corregge la riga 1 e toglie la riga 3.
    const first = page.locator('div:has(> h2:has-text("Review documento")) tbody tr');
    await first.nth(0).locator('input[placeholder="Quantità"]').fill('7.5');
    await first.nth(0).locator('input[placeholder="Lotto"]').fill(`E2E-FIX-${runId}-1`);
    await page.getByRole('button', { name: `Rimuovi ${OCR_FIXTURE_PRODUCTS[2].name}` }).locator('visible=true').click();
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).locator('input[placeholder="Quantità"]')).toHaveValue('7.5');

    // Secondo blocco: riga 1 prodotto nuovo in kg, riga 2 prodotto esistente in kg con 500 g.
    await rows.nth(0).locator('input[placeholder="Nome nuovo prodotto"]').fill(`E2E Olio ${runId}`);
    await rows.nth(0).getByLabel('Unità del prodotto nuovo').selectOption('kg');
    await rows.nth(0).getByLabel('Unità', { exact: true }).selectOption('kg');
    await rows.nth(1).getByLabel('Cerca prodotto esistente, riga 2').fill(existing.name);
    await page.getByRole('button', { name: new RegExp(existing.name) }).first().click();
    await rows.nth(1).locator('input[placeholder="Quantità"]').fill('500');
    await rows.nth(1).locator('input[placeholder="Lotto"]').fill(`E2E-FIX-${runId}-2`);
    await rows.nth(1).getByLabel('Unità', { exact: true }).selectOption('pz');
    await expect(rows.nth(1).getByTestId('review-unit-error')).toContainText('non si può convertire');
    const createLotsButton = page.getByRole('button', { name: 'Conferma e crea lotti' });
    await expect(createLotsButton).toBeDisabled();
    await rows.nth(1).getByLabel('Unità', { exact: true }).selectOption('g');
    await expect(rows.nth(1).getByTestId('review-stock-hint')).toHaveText('500 g = 0,5 kg in magazzino');

    // Fornitore già in elenco, trovato con la ricerca; seconda riga dichiarata senza scadenza (D66).
    const supplier = await (await apiFetch('/api/v1/suppliers', { method: 'POST', token, body: { name: `E2E Molino ${runId}` } })).json();
    const supplierBlock = page.getByTestId('review-supplier');
    await supplierBlock.getByLabel('Cerca fornitore esistente').fill(supplier.name);
    await supplierBlock.getByRole('listbox').getByRole('button', { name: supplier.name }).click();
    await rows.nth(0).getByLabel('Scadenza', { exact: true }).fill('2028-01-31');
    await rows.nth(1).getByLabel('Senza scadenza').check();
    await expect(rows.nth(1).getByLabel('Scadenza', { exact: true })).toBeDisabled();

    // Senza "Salva revisione": la conferma salva da sé le modifiche, poi crea i lotti.
    await createLotsButton.click();
    await expect(page.locator('text=Documento collegato e lotti creati.').first()).toBeVisible({ timeout: 30000 });

    const lots = await (await apiFetch(`/api/v1/lots?search=E2E-FIX-${runId}`, { token })).json();
    expect(lots.map((l: any) => [l.lot_number, l.quantity])).toEqual([[`E2E-FIX-${runId}-1`, 7.5], [`E2E-FIX-${runId}-2`, 0.5]]);
    expect(lots[1].product_id).toBe(existing.id);
    expect(lots.map((l: any) => [l.supplier_id, (l.expiry_date ?? '').slice(0, 10), l.no_expiry])).toEqual([
      [supplier.id, '2028-01-31', false], [supplier.id, '', true],
    ]);
    const stock = await (await apiFetch(`/api/v1/movements/stock-by-document?document_id=${documentId}`, { token })).json();
    expect(stock.find((x: any) => x.document_id === documentId).movements_count).toBe(2);
    const review = await (await apiFetch(`/api/v1/documents/${documentId}/review`, { token })).json();
    expect(review.items.map((i: any) => [i.quantity, i.unit, i.lotCode])).toEqual([
      [7.5, 'kg', `E2E-FIX-${runId}-1`], [500, 'g', `E2E-FIX-${runId}-2`],
    ]);
  });

  test('E2E-OCR-04. telefono a 375 px: la ricerca del prodotto è larga e si sceglie con il dito (D51)', async ({ page }) => {
    const runId = Date.now();
    const existing = await (await apiFetch('/api/v1/products', {
      method: 'POST', token, body: { name: `E2E Olio extravergine di oliva ${runId}`, default_unit: 'kg' },
    })).json();
    await login(page);
    await gotoDocuments(page);
    await page.setViewportSize({ width: 375, height: 812 });
    tempFile = makeOcrImage();
    documentId = await uploadAndGetDocumentId(page, tempFile);
    await runOcr(page);
    const { matching, rows, count } = await expectReviewWithItems(page);
    expect(count).toBe(OCR_FIXTURE_PRODUCTS.length);

    // Un campo per riga dello schermo, largo e alto abbastanza per il dito (era 26 px).
    const row = rows.nth(0);
    await expect(row.getByRole('heading', { name: 'Riga 1' })).toBeVisible();
    const search = row.getByLabel('Cerca prodotto esistente, riga 1');
    for (const field of [
      search,
      row.getByLabel('Nome del prodotto nuovo'),
      row.getByLabel('Unità del prodotto nuovo'),
      row.getByLabel('Quantità'),
      row.getByLabel('Unità', { exact: true }),
      row.getByLabel('Lotto'),
      row.getByLabel('Scadenza', { exact: true }),
      page.getByTestId('review-supplier').getByLabel('Cerca fornitore esistente'),
      page.getByTestId('review-supplier').getByLabel('oppure aggiungi un fornitore nuovo'),
    ]) {
      await field.scrollIntoViewIfNeeded();
      const box = (await field.boundingBox())!;
      expect(box.width).toBeGreaterThan(200);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
    }

    await search.fill(existing.name);
    const option = row.getByRole('listbox').getByRole('button', { name: existing.name });
    await expect(option).toBeVisible({ timeout: 10_000 });
    const optionBox = (await option.boundingBox())!;
    expect(optionBox.height).toBeGreaterThanOrEqual(44);
    // Tocco vicino al bordo del bersaglio, non al centro: deve bastare.
    await option.click({ position: { x: optionBox.width - 12, y: optionBox.height - 6 } });
    await expect(row.getByTestId('review-product-0')).toContainText(existing.name);
    await expect(row.getByLabel('Nome del prodotto nuovo')).toHaveCount(0);

    // Nessuno scorrimento orizzontale, neanche con il nome lungo appena scelto.
    const overflow = await matching.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
