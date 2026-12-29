#!/usr/bin/env node
/**
 * Smoke test del rilascio in LAN attraverso nginx (PR-10b, docs/release/lan-install.md).
 *
 * Uso:
 *   LAN_SMOKE_USER=<email> LAN_SMOKE_PASSWORD=<password> \
 *   [NODE_EXTRA_CA_CERTS=<certificato della CA interna>] \
 *   node scripts/lan-smoke.mjs --base https://inventario.example.it [--http-base http://inventario.example.it]
 *     [--ocr-fixture immagine.png] [--skip-upload] [--insecure]
 *
 * --insecure disattiva la verifica del certificato TLS per questo processo: solo per lo stack di
 * prova con certificato autofirmato, mai verso il server reale.
 *
 * Credenziali solo da variabili d'ambiente, mai stampate. L'utente deve poter creare ed eliminare
 * (admin). Scrive dati di prova riconoscibili dal prefisso "LAN-SMOKE": un fornitore, un
 * prodotto e lotti solo con --ocr-fixture; il documento grande di prova viene eliminato.
 * Exit 0 se tutti i controlli passano, 1 altrimenti.
 */
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const out = { base: '', httpBase: '', ocrFixture: '', skipUpload: false, insecure: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--base') out.base = argv[++i] ?? '';
    else if (a === '--http-base') out.httpBase = argv[++i] ?? '';
    else if (a === '--ocr-fixture') out.ocrFixture = argv[++i] ?? '';
    else if (a === '--skip-upload') out.skipUpload = true;
    else if (a === '--insecure') out.insecure = true;
    else if (a === '-h' || a === '--help') out.help = true;
    else throw new Error(`Argomento sconosciuto: ${a}`);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.base) {
  console.log('Uso: node scripts/lan-smoke.mjs --base https://<server>[:porta] [--http-base http://<server>[:porta]] [--ocr-fixture file.png] [--skip-upload] [--insecure]');
  process.exit(args.help ? 0 : 2);
}
if (args.insecure) {
  // Solo per certificati autofirmati di prova (vedi intestazione).
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  console.log('Attenzione: verifica TLS disattivata (--insecure).');
}
const BASE = args.base.replace(/\/+$/, '');
const USER = process.env.LAN_SMOKE_USER;
const PASSWORD = process.env.LAN_SMOKE_PASSWORD;
if (!USER || !PASSWORD) {
  console.error('Errore: impostare LAN_SMOKE_USER e LAN_SMOKE_PASSWORD.');
  process.exit(2);
}

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
  return ok;
}

let token = '';
let cookieHeader = '';
async function api(p, { method = 'GET', json, body, headers = {}, redirect = 'follow', base = BASE } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (json !== undefined) h['Content-Type'] = 'application/json';
  return fetch(`${base}${p}`, { method, headers: h, body: json !== undefined ? JSON.stringify(json) : body, redirect });
}

async function check(name, fn) {
  try {
    const detail = await fn();
    return record(name, true, typeof detail === 'string' ? detail : '');
  } catch (err) {
    return record(name, false, err instanceof Error ? err.message : String(err));
  }
}

function expectStatus(res, expected) {
  if (res.status !== expected) throw new Error(`HTTP ${res.status}, atteso ${expected}`);
}

/** Elenchi del backend (GET "" dei router v1): devono rispondere senza cicli di redirect. */
const LIST_ENDPOINTS = ['documents', 'inventory', 'lots', 'movements', 'preparations', 'products', 'recipes', 'suppliers'];
// nginx limita /api/ a 100 richieste/minuto per IP (burst 20): i 16 controlli vanno distanziati.
const LIST_PAUSE_MS = 650;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Segue i redirect a mano (al più `max`), con il token a ogni passo. Ogni Location deve restare in
 * HTTPS sullo stesso host della base: un redirect verso http:// o altro host è un errore (proxy
 * che non passa Host o X-Forwarded-Proto).
 */
async function followManually(p, max) {
  const origin = new URL(BASE).origin;
  const hops = [];
  let url = `${BASE}${p}`;
  for (;;) {
    const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, redirect: 'manual' });
    if (res.status < 300 || res.status >= 400) return { res, hops };
    const loc = res.headers.get('location') || '';
    const next = new URL(loc, url);
    hops.push(`${res.status} ${next.pathname}${next.search}`);
    if (next.origin !== origin) throw new Error(`redirect fuori origine: ${res.status} ${loc}`);
    if (hops.length > max) throw new Error(`ciclo di redirect: ${hops.join(' → ')}`);
    url = next.href;
  }
}

function pngBuffer(size) {
  // Firma PNG + riempimento: basta al backend, che controlla tipo MIME e dimensione.
  const buf = Buffer.alloc(size, 0);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf);
  return buf;
}

async function upload(fileName, data) {
  const form = new FormData();
  form.append('file', new Blob([data], { type: 'image/png' }), fileName);
  return api('/api/v1/documents/upload', { method: 'POST', body: form });
}

const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);

// --- Statici e health -------------------------------------------------------------------
await check('GET /health = 200', async () => expectStatus(await api('/health'), 200));
await check('GET /ready = 200 con db=true', async () => {
  const res = await api('/ready');
  expectStatus(res, 200);
  const body = await res.json();
  if (body.db !== true) throw new Error(`db=${body.db}`);
  return `ocr=${body.ocr}`;
});
await check('GET / = index.html senza cache', async () => {
  const res = await api('/');
  expectStatus(res, 200);
  const cc = res.headers.get('cache-control') || '';
  if (!cc.includes('no-cache')) throw new Error(`Cache-Control="${cc}"`);
  if (!(await res.text()).includes('<div id="root">')) throw new Error('non è index.html');
});
await check('GET /sw.js senza cache', async () => {
  const res = await api('/sw.js');
  expectStatus(res, 200);
  const cc = res.headers.get('cache-control') || '';
  if (!cc.includes('no-cache')) throw new Error(`Cache-Control="${cc}"`);
});
await check('Deep link /inventory = index.html (SPA)', async () => {
  const res = await api('/inventory');
  expectStatus(res, 200);
  if (!(await res.text()).includes('<div id="root">')) throw new Error('non è index.html');
});
if (args.httpBase) {
  await check('HTTP -> redirect 301 a HTTPS', async () => {
    const res = await api('/inventory', { base: args.httpBase.replace(/\/+$/, ''), redirect: 'manual' });
    expectStatus(res, 301);
    const loc = res.headers.get('location') || '';
    if (!loc.startsWith('https://') || !loc.endsWith('/inventory')) throw new Error(`Location="${loc}"`);
    return loc;
  });
}

// --- Autenticazione ---------------------------------------------------------------------
const loggedIn = await check('POST /api/v1/auth/login = 200, cookie Secure e HttpOnly', async () => {
  const res = await api('/api/v1/auth/login', { method: 'POST', json: { username: USER, password: PASSWORD } });
  expectStatus(res, 200);
  const cookies = res.headers.getSetCookie();
  if (cookies.length === 0) throw new Error('nessun Set-Cookie');
  for (const c of cookies) {
    const name = c.split('=')[0];
    if (!/;\s*secure/i.test(c)) throw new Error(`cookie ${name} senza Secure`);
    if (!/;\s*httponly/i.test(c)) throw new Error(`cookie ${name} senza HttpOnly`);
  }
  cookieHeader = cookies.map((c) => c.split(';')[0]).join('; ');
  token = (await res.json()).access_token;
  if (!token) throw new Error('access_token assente');
  return `${cookies.length} cookie`;
});

if (loggedIn) {
  await check('GET /api/v1/auth/me = 200', async () => expectStatus(await api('/api/v1/auth/me'), 200));
  // Tutti gli elenchi, con e senza barra finale, seguendo i redirect a mano (lan-install.md §7).
  // Senza barra (forma usata dal client): 200 diretto. Con barra: al più un redirect del backend,
  // verso la forma senza barra, in HTTPS e sullo stesso host, poi 200. Mai cicli.
  for (const list of LIST_ENDPOINTS) {
    for (const slash of ['', '/']) {
      await check(`GET /api/v1/${list}${slash} = 200 ${slash ? 'con al più 1 redirect' : 'senza redirect'}`, async () => {
        const { res, hops } = await followManually(`/api/v1/${list}${slash}?limit=1`, 3);
        expectStatus(res, 200);
        if (!Array.isArray(await res.json())) throw new Error('risposta non è un elenco');
        if (hops.length > (slash ? 1 : 0)) throw new Error(`redirect: ${hops.join(' → ')}`);
        return hops.length ? hops.join(' → ') : 'diretto';
      });
      await sleep(LIST_PAUSE_MS);
    }
  }

  if (!args.skipUpload) {
    await check('Upload 20 MB attraverso nginx = 201, poi eliminato', async () => {
      const res = await upload(`LAN-SMOKE-big-${stamp}.png`, pngBuffer(20 * 1024 * 1024));
      expectStatus(res, 201);
      const doc = await res.json();
      expectStatus(await api(`/api/v1/documents/${doc.id}`, { method: 'DELETE' }), 204);
      return `documento ${doc.id}`;
    });
  }

  if (args.ocrFixture) {
    const fixture = fs.readFileSync(args.ocrFixture);
    let docId = 0;
    let ocrItems = [];
    const uploaded = await check('Upload fixture OCR = 201', async () => {
      const res = await upload(`LAN-SMOKE-ocr-${stamp}${path.extname(args.ocrFixture) || '.png'}`, fixture);
      expectStatus(res, 201);
      docId = (await res.json()).id;
      return `documento ${docId}`;
    });
    const ocrDone = uploaded && await check('POST /documents/{id}/ocr = 200 (OCR sulla rete interna)', async () => {
      const started = Date.now();
      const res = await api(`/api/v1/documents/${docId}/ocr`, { method: 'POST' });
      expectStatus(res, 200);
      const result = await api(`/api/v1/documents/${docId}/ocr/result`);
      expectStatus(result, 200);
      ocrItems = (await result.json()).items || [];
      if (ocrItems.length === 0) throw new Error('nessuna riga estratta');
      return `${ocrItems.length} righe in ${Math.round((Date.now() - started) / 1000)} s`;
    });
    let supplierId = 0;
    const lines = ocrItems.map((it, i) => ({
      productName: `LAN-SMOKE ${String(it.productName || `Prodotto ${i + 1}`).trim()} ${stamp}`,
      quantity: Number(it.quantity) > 0 ? Number(it.quantity) : 1,
      unit: 'kg',
      lotCode: `LAN-SMOKE-${stamp}-${i + 1}`,
    }));
    const reviewed = ocrDone && await check('PUT /documents/{id}/review = 200', async () => {
      const doc = await (await api(`/api/v1/documents/${docId}`)).json();
      const res = await api(`/api/v1/documents/${docId}/review`, {
        method: 'PUT',
        json: { header: { supplierName: `LAN-SMOKE Fornitore ${stamp}` }, items: lines, version: doc.review_version },
      });
      expectStatus(res, 200);
      const sup = await api('/api/v1/suppliers', { method: 'POST', json: { name: `LAN-SMOKE Fornitore ${stamp}` } });
      expectStatus(sup, 201);
      supplierId = (await sup.json()).id;
    });
    const linked = reviewed && await check('POST /documents/{id}/create-lots = 201', async () => {
      const res = await api(`/api/v1/documents/${docId}/create-lots`, {
        method: 'POST',
        json: {
          supplierId,
          items: lines.map((l, i) => ({
            lineIndex: i,
            newProduct: { name: l.productName, unit: l.unit },
            lotNumber: l.lotCode,
            quantity: l.quantity,
            unit: l.unit,
            noExpiry: true,
          })),
        },
      });
      expectStatus(res, 201);
      const body = await res.json();
      if (body.status !== 'linked') throw new Error(`status=${body.status}`);
      return `${lines.length} lotti`;
    });
    if (linked) {
      await check('GET /api/v1/inventory mostra i prodotti caricati', async () => {
        const res = await api(`/api/v1/inventory?search=${encodeURIComponent(`LAN-SMOKE`)}&limit=100`);
        expectStatus(res, 200);
        const names = (await res.json()).map((r) => r.name ?? r.product_name ?? '');
        const missing = lines.filter((l) => !names.includes(l.productName));
        if (missing.length > 0) throw new Error(`mancano ${missing.length} prodotti`);
        return `${lines.length} prodotti con giacenza`;
      });
    }
  }

  await check('POST /api/v1/auth/logout = 204', async () => expectStatus(await api('/api/v1/auth/logout', { method: 'POST', headers: { Cookie: cookieHeader } }), 204));
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} controlli passati.`);
process.exit(failed === 0 ? 0 : 1);
