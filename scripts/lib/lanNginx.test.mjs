// Configurazione nginx del rilascio LAN (npm run test:scripts).
// Pilota del 2026-12-13: con "location /api/v1/documents/" (barra finale e proxy_pass) nginx
// risponde 301 a GET /api/v1/documents verso /documents/, il backend 307 di nuovo verso
// /documents: ciclo di redirect, elenco dei documenti mai caricato.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TEMPLATE = fs.readFileSync(path.join(ROOT, 'deploy/lan/nginx/inventory.conf.template'), 'utf8');

test('nginx: ogni location /api/…/ con barra finale ha la location esatta senza barra', () => {
  const prefixes = [...TEMPLATE.matchAll(/^\s*location\s+(\/api\/[^\s{]+\/)\s*\{/gm)]
    .map((m) => m[1])
    .filter((p) => p !== '/api/');
  assert.ok(prefixes.includes('/api/v1/documents/'), 'location dei documenti attesa');
  const missing = prefixes.filter((p) => {
    const exact = p.slice(0, -1).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    return !new RegExp(`^\\s*location\\s+=\\s+${exact}\\s*\\{`, 'm').test(TEMPLATE);
  });
  assert.deepEqual(missing, [], `manca "location = <prefisso senza barra>" per: ${missing.join(', ')}`);
});

test('nginx: la location esatta di /api/v1/documents inoltra al backend, dentro /api/ (limite richieste)', () => {
  const api = TEMPLATE.indexOf('location /api/ {');
  const exact = TEMPLATE.indexOf('location = /api/v1/documents {');
  assert.ok(api > 0 && exact > api, 'location esatta annidata in /api/');
  const block = TEMPLATE.slice(exact, TEMPLATE.indexOf('}', exact));
  assert.match(block, /include \/etc\/nginx\/snippets\/inventory-proxy\.conf;/);
  assert.doesNotMatch(block, /return\s+30\d/);
});

test('smoke: lan-smoke.mjs controlla l\'elenco documenti senza seguire i redirect', () => {
  const smoke = fs.readFileSync(path.join(ROOT, 'scripts/lan-smoke.mjs'), 'utf8');
  assert.match(smoke, /api\('\/api\/v1\/documents\?limit=1', \{ redirect: 'manual' \}\)/);
});
