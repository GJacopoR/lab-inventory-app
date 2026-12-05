#!/usr/bin/env node
/**
 * scripts/e2e-soak.mjs  (npm run e2e:soak -- [--minutes 30] [--interval 60])
 *
 * Prova di stabilità del frontend E2E (porta 5174) dopo `npm run e2e:start`.
 * A ogni intervallo aggiorna SOLO la data di modifica di src/index.css (contenuto
 * invariato) per provocare un aggiornamento HMR di Vite, poi verifica che:
 *   - la porta 5174 risponda 200 su /;
 *   - il processo in ascolto su 5174 sia sempre lo stesso PID;
 *   - il log del frontend (tmp/e2e-logs/frontend.txt) registri gli aggiornamenti HMR.
 * Non avvia né termina processi. Exit code 0 se il frontend è rimasto vivo per tutta la prova.
 */
import fs from 'fs';
import path from 'path';
import http from 'http';
import { execFileSync } from 'child_process';

const ROOT = process.cwd();
const PORT = 5174;
const TOUCH_FILE = path.join(ROOT, 'src', 'index.css');
const FRONTEND_LOG = path.join(ROOT, 'tmp', 'e2e-logs', 'frontend.txt');

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? Number(process.argv[i + 1]) : def;
}
const minutes = arg('minutes', 30);
const intervalS = arg('interval', 60);

const log = (m) => console.log(`[e2e-soak] ${new Date().toISOString()} ${m}`);

function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', () => resolve(0));
    req.setTimeout(5000, () => {
      req.destroy();
      resolve(0);
    });
  });
}

function listenerPid() {
  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${PORT}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).trim();
    return out.split('\n')[0] || null;
  } catch {
    return null;
  }
}

function hmrCount() {
  if (!fs.existsSync(FRONTEND_LOG)) return 0;
  return (fs.readFileSync(FRONTEND_LOG, 'utf8').match(/hmr update|page reload/g) || []).length;
}

const pid0 = listenerPid();
if (!pid0 || (await get(`http://127.0.0.1:${PORT}/`)) !== 200) {
  console.error(`[e2e-soak] Frontend non attivo su ${PORT}: esegui prima npm run e2e:start.`);
  process.exit(1);
}
const hmr0 = hmrCount();
log(`Inizio: ${minutes} min, intervallo ${intervalS}s, listener PID ${pid0}, eventi HMR iniziali ${hmr0}.`);

const end = Date.now() + minutes * 60_000;
let iter = 0;
let failures = 0;
while (Date.now() < end) {
  iter++;
  const now = new Date();
  fs.utimesSync(TOUCH_FILE, now, now);
  await new Promise((r) => setTimeout(r, 3000));
  const status = await get(`http://127.0.0.1:${PORT}/`);
  const pid = listenerPid();
  const ok = status === 200 && pid === pid0;
  if (!ok) failures++;
  log(`#${iter} HTTP ${status} | PID ${pid ?? 'nessuno'}${pid === pid0 ? '' : ' (CAMBIATO)'} | HMR ${hmrCount() - hmr0} | ${ok ? 'OK' : 'KO'}`);
  if (!pid) break;
  const wait = Math.min(intervalS * 1000 - 3000, end - Date.now());
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

const hmr = hmrCount() - hmr0;
const passed = failures === 0 && hmr > 0;
log(`Fine: ${iter} cicli, ${failures} errori, ${hmr} eventi HMR registrati. Esito: ${passed ? 'PASS' : 'FAIL'}`);
process.exit(passed ? 0 : 1);
