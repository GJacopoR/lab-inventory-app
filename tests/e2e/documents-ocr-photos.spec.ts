/**
 * E2E D42: foto grandi e errori OCR, con il servizio OCR reale dello stack E2E (porta 8008).
 *
 *  (a) una foto da 57 megapixel scelta nel browser viene ridotta prima dell'upload (lato
 *      massimo 4000 px, nota visibile), il file salvato è 4000x2800 e l'OCR la elabora;
 *  (b) un file che l'OCR non riesce a leggere: messaggio specifico (non "Servizio
 *      temporaneamente non disponibile"), "Riprova OCR" rilancia davvero l'OCR, "Elimina
 *      documento" lo toglie dalla cronologia.
 *
 * Desktop, iPhone (WebKit) e Android. Stack E2E isolato (PostgreSQL 55433, backend 8010,
 * frontend 5174). Credenziali dell'admin E2E lette a runtime da .env.e2e (mai stampate).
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

async function token(): Promise<string> {
  const res = await fetch(`${BACKEND_BASE}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: E2E_ADMIN_EMAIL, password: E2E_ADMIN_PASSWORD }),
  });
  expect(res.status).toBe(200);
  return (await res.json()).access_token;
}

/** Larghezza e altezza dal marcatore SOF di un JPEG. */
function jpegSize(buf: Buffer): { width: number; height: number } | null {
  let o = 2;
  while (o + 9 < buf.length) {
    const marker = buf[o + 1];
    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof) return { height: buf.readUInt16BE(o + 5), width: buf.readUInt16BE(o + 7) };
    o += 2 + buf.readUInt16BE(o + 2);
  }
  return null;
}

// Id del documento dalla risposta di POST /documents/upload (l'elenco API parte dai più vecchi).
function captureUpload(page): Promise<{ id: number; file_name: string }> {
  return page
    .waitForResponse((r) => r.request().method() === 'POST' && /\/api\/v1\/documents\/upload$/.test(r.url()), { timeout: 60000 })
    .then((r) => r.json());
}

async function getDocument(t: string, id: number) {
  return (await fetch(`${BACKEND_BASE}/api/v1/documents/${id}`, { headers: { Authorization: `Bearer ${t}` } })).json();
}

test.describe('E2E D42 - Foto grandi ed errori OCR', () => {
  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
    await login(page);
    await goTo(page, '/documents');
  });

  test('(a) foto da 57 MP ridotta a 4000x2800 prima dell\'upload, poi OCR riuscito', async ({ page }, info) => {
    test.setTimeout(240000);
    // Foto generata nel browser: 9000x6300 (57 MP). Stessa fattura sintetica con tabella di
    // documents-create-lots.spec.ts, scalata 9 volte: l'OCR esterno va in IndexError su
    // immagini di solo testo, non su questa.
    const base64 = await page.evaluate(async () => {
      const k = 9;
      const c = document.createElement('canvas');
      c.width = 1000 * k;
      c.height = 700 * k;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = '#000';
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 2 * k;
      ctx.textBaseline = 'top';
      const text = (t: string, x: number, y: number, size: number, bold = false) => {
        ctx.font = `${bold ? 'bold ' : ''}${size * k}px Arial, sans-serif`;
        ctx.fillText(t, x * k, y * k);
      };
      const line = (x: number, y: number) => {
        ctx.beginPath();
        ctx.moveTo(x * k, y * k);
        ctx.lineTo((x + 120) * k, y * k);
        ctx.stroke();
      };
      text('FATTURA E2E', 50, 30, 42, true);
      text('Fornitore: Fornitore Test', 50, 90, 30);
      text('Data: 2027-12-01', 50, 130, 30);
      const xs = [50, 350, 500, 650];
      let y = 200;
      ['Descrizione', 'Quantita', 'Unita', 'Lotto/Scadenza'].forEach((h, i) => { text(h, xs[i], y, 30); line(xs[i], y + 40); });
      y += 50;
      for (const row of [['Olio Extravergine', '5', 'kg', 'LOT-001 / 2028-01-01'], ['Branzino fresco', '10', 'kg', 'LOT-002 / 2028-02-01'], ['Pomodoro', '3', 'kg', 'LOT-003 / 2028-03-01']]) {
        row.forEach((v, i) => { text(v, xs[i], y, 30); line(xs[i], y + 35); });
        y += 45;
      }
      const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.85));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    });
    const fileName = `e2e-foto60mp-${info.project.name}-${Date.now()}.jpg`;
    const uploaded = captureUpload(page);
    await page.setInputFiles('input#document-file-upload', { name: fileName, mimeType: 'image/jpeg', buffer: Buffer.from(base64, 'base64') });
    const doc = await uploaded;
    expect(doc.file_name).toBe(fileName);
    await expect(page.getByTestId('document-upload-note')).toContainText('ridotta da 9000×6300 a 4000×2800 pixel', { timeout: 60000 });

    const t = await token();
    const file = Buffer.from(await (await fetch(`${BACKEND_BASE}/api/v1/documents/${doc.id}/file`, { headers: { Authorization: `Bearer ${t}` } })).arrayBuffer());
    expect(jpegSize(file)).toEqual({ width: 4000, height: 2800 });

    await page.getByRole('button', { name: 'Analizza con OCR' }).click();
    await expect(page.getByText('Elaborazione OCR in corso…')).toBeHidden({ timeout: 180000 });
    await expect(page.getByTestId('document-ocr-error')).toHaveCount(0);
    expect((await getDocument(t, doc.id)).status).toBe('ocr_done');
  });

  test('(b) file illeggibile: messaggio specifico, "Riprova OCR" rilancia, "Elimina documento"', async ({ page }, info) => {
    test.setTimeout(180000);
    // Intestazione PNG valida (100x100) e dati troncati: l'OCR non riesce a leggerla.
    const png = Buffer.alloc(64);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(png);
    png.writeUInt32BE(100, 16);
    png.writeUInt32BE(100, 20);
    png[24] = 8;
    png[25] = 2;
    const fileName = `e2e-illeggibile-${info.project.name}-${Date.now()}.png`;
    const ocrCalls: number[] = [];
    page.on('response', (r) => {
      if (r.request().method() === 'POST' && /\/api\/v1\/documents\/\d+\/ocr$/.test(r.url())) ocrCalls.push(r.status());
    });
    page.on('dialog', (d) => d.accept());

    const uploaded = captureUpload(page);
    await page.setInputFiles('input#document-file-upload', { name: fileName, mimeType: 'image/png', buffer: png });
    const doc = await uploaded;
    await expect(page.getByRole('button', { name: 'Analizza con OCR' })).toBeVisible({ timeout: 30000 });
    await page.getByRole('button', { name: 'Analizza con OCR' }).click();
    const message = page.getByTestId('document-ocr-error');
    await expect(message).toBeVisible({ timeout: 120000 });
    await expect(message).not.toContainText('Servizio temporaneamente non disponibile');
    await expect(message).toContainText(/Il servizio OCR non è riuscito|Il file non può essere elaborato/);
    expect(ocrCalls).toHaveLength(1);

    await page.getByRole('button', { name: 'Riprova OCR' }).click();
    await expect.poll(() => ocrCalls.length, { timeout: 120000 }).toBe(2);
    await expect(message).toBeVisible();

    const t = await token();
    expect((await getDocument(t, doc.id)).status).toBe('ocr_error');
    await page.getByRole('button', { name: 'Elimina documento' }).click();
    await expect(page.getByTestId('document-ocr-error')).toHaveCount(0, { timeout: 15000 });
    await expect(page.getByText(fileName)).toHaveCount(0, { timeout: 15000 });
    const gone = await fetch(`${BACKEND_BASE}/api/v1/documents/${doc.id}`, { headers: { Authorization: `Bearer ${t}` } });
    expect(gone.status).toBe(404);
  });
});
