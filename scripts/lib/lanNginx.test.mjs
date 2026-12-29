// Configurazione nginx del rilascio LAN e redirect della barra finale (npm run test:scripts).
// Pilota del 2026-12-13: con "location /api/v1/documents/" (barra finale e proxy_pass) nginx
// rispondeva 301 a GET /api/v1/documents verso /documents/, il backend 307 di nuovo verso
// /documents: ciclo di redirect. Causa: la "/" finale nel prefisso della location (comportamento
// documentato di nginx), non le intestazioni del proxy (lan-install.md §7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEMPLATE = read('deploy/lan/nginx/inventory.conf.template');
const PROXY = read('deploy/lan/nginx/inventory-proxy.conf');

/** Elenchi del backend: router v1 con prefisso e una GET "" (forma canonica senza barra). */
function backendLists() {
  const dir = path.join(ROOT, 'backend/app/api/v1');
  const lists = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.py'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/^(\w+)\s*=\s*APIRouter\(prefix="\/([a-z-]+)"/gm)) {
      if (new RegExp(`^@${m[1]}\\.get\\(""`, 'm').test(src)) lists.push(m[2]);
    }
  }
  return lists.sort();
}

/** Location annidate in "location /api/ { ... }": [tipo, pattern]. */
function apiLocations() {
  const start = TEMPLATE.indexOf('location /api/ {');
  assert.ok(start > 0, 'location /api/ attesa');
  return [...TEMPLATE.slice(start + 1).matchAll(/^\s*location\s+(=|~\*?|\^~)?\s*(\S+)\s*\{/gm)].map((m) => [m[1] || '', m[2]]);
}

test('nginx: nessuna location verso il backend con "/" finale nel prefisso (salvo /api/)', () => {
  const withSlash = apiLocations().filter(([kind, p]) => kind === '' && p.endsWith('/'));
  assert.deepEqual(withSlash, [], `prefissi con "/" finale: nginx risponderebbe 301 alla forma senza barra`);
  // E nessuna regola dedicata a un singolo elenco: la regola generale basta.
  const exactLists = apiLocations().filter(([kind, p]) => kind === '=' && /^\/api\/v1\/[a-z-]+$/.test(p));
  assert.deepEqual(exactLists, []);
});

test('nginx: la location dei documenti copre elenco, creazione e documenti singoli, non altro', () => {
  const docs = apiLocations().find(([kind, p]) => kind === '~' && p.includes('documents'));
  assert.ok(docs, 'location dei documenti attesa');
  const re = new RegExp(docs[1]);
  for (const p of ['/api/v1/documents', '/api/v1/documents/', '/api/v1/documents/upload', '/api/v1/documents/7/ocr']) {
    assert.ok(re.test(p), `${p} deve usare la location dei documenti (50 MB, timeout OCR)`);
  }
  for (const p of ['/api/v1/documentsx', '/api/v1/products', '/api/v1/lots/']) assert.ok(!re.test(p), p);
});

test('proxy: Host con la porta pubblica configurata e X-Forwarded-Proto https', () => {
  // Il backend costruisce i redirect assoluti dall'Host: senza porta, con --https-port 8443 il
  // 307 di /products/ usciva verso https://<nome>/ sulla 443 (pilota, progetto di test).
  assert.match(PROXY, /^proxy_set_header Host \$inventory_public_host;$/m);
  assert.match(PROXY, /^proxy_set_header X-Forwarded-Host \$inventory_public_host;$/m);
  assert.match(PROXY, /^proxy_set_header X-Forwarded-Port \$inventory_public_port;$/m);
  assert.match(PROXY, /^proxy_set_header X-Forwarded-Proto https;$/m);
  assert.doesNotMatch(PROXY, /\$\{/, 'lo snippet non passa per envsubst: niente ${...}');
  const https = TEMPLATE.slice(TEMPLATE.indexOf('listen 443 ssl'));
  assert.match(https, /^\s*set \$inventory_public_host "\$host:\$\{LAN_HTTPS_PORT\}";$/m);
  assert.match(https, /^\s*set \$inventory_public_port "\$\{LAN_HTTPS_PORT\}";$/m);
});

test('proxy: backend fidato (--proxy-headers) solo dietro nginx, senza porte pubblicate', () => {
  assert.match(read('deploy/lan/backend.Dockerfile'), /"--proxy-headers", "--forwarded-allow-ips", "\*"/);
  // forwarded-allow-ips "*" è accettabile solo perché il backend non pubblica porte: l'unico
  // servizio raggiungibile da fuori è web (nginx).
  const compose = read('deploy/lan/compose.yaml');
  const services = [...compose.matchAll(/^  ([a-z]+):\n([\s\S]*?)(?=^  [a-z]+:\n|^[a-z]|(?![\s\S]))/gm)];
  const published = services.filter(([, , body]) => /^\s{4}ports:/m.test(body)).map(([, name]) => name);
  assert.deepEqual(published, ['web']);
});

test('smoke: lan-smoke.mjs controlla TUTTI gli elenchi del backend, con e senza barra', () => {
  const smoke = read('scripts/lan-smoke.mjs');
  const m = smoke.match(/const LIST_ENDPOINTS = \[([^\]]*)\]/);
  assert.ok(m, 'LIST_ENDPOINTS atteso');
  const inSmoke = [...m[1].matchAll(/'([a-z-]+)'/g)].map((x) => x[1]).sort();
  assert.deepEqual(inSmoke, backendLists());
  assert.ok(backendLists().length >= 8);
  assert.match(smoke, /for \(const slash of \['', '\/'\]\)/);
  assert.match(smoke, /redirect: 'manual'/);
});

/** Direttive di un file nginx, senza commenti né righe vuote. */
const directives = (src) => src.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '').trim()).filter(Boolean);

test('limiti (D57): i due inventory-limits.conf dichiarano le stesse zone', () => {
  const lan = directives(read('deploy/lan/nginx/inventory-limits.conf'));
  assert.ok(lan.length > 0);
  assert.deepEqual(directives(read('nginx/inventory-limits.conf')), lan);
});

test('limiti (D57): numeri per tutto il laboratorio, login separato dal rinnovo, risposta 429', () => {
  const limits = directives(read('deploy/lan/nginx/inventory-limits.conf'));
  const zones = limits
    .map((l) => l.match(/^limit_req_zone (\S+) zone=(\w+):10m rate=(\d+)r\/m;$/))
    .filter(Boolean)
    .map((m) => [m[2], m[1], Number(m[3])]);
  assert.deepEqual(zones, [
    ['login_limit', '$inventory_login_key', 20],
    ['session_limit', '$inventory_session_key', 120],
    ['api_limit', '$binary_remote_addr', 1200],
  ]);
  assert.ok(limits.includes('limit_req_status 429;'));
  // Chiavi complementari: il login conta solo nella sua zona, il rinnovo solo nell'altra.
  const block = (name) => {
    const start = limits.indexOf(`map $uri $${name} {`);
    assert.ok(start >= 0, `map di ${name} attesa`);
    return limits.slice(start + 1, limits.indexOf('}', start));
  };
  assert.deepEqual(block('inventory_login_key'), ['default "";', '~^/api/v1/auth/login/?$ $binary_remote_addr;']);
  assert.deepEqual(block('inventory_session_key'), ['default $binary_remote_addr;', '~^/api/v1/auth/login/?$ "";']);
  // Le due configurazioni usano queste zone, con le stesse raffiche.
  for (const f of ['deploy/lan/nginx/inventory.conf.template', 'nginx/inventory.conf']) {
    const used = [...read(f).matchAll(/^\s*limit_req zone=(\w+) burst=(\d+) nodelay;/gm)].map((m) => [m[1], Number(m[2])]);
    assert.deepEqual(used, [['api_limit', 200], ['login_limit', 10], ['session_limit', 40]], f);
  }
});
