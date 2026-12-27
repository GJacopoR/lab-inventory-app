// Test della redazione dei log (npm run test:scripts). Solo valori FINTI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRedactor, secretsFromEnv, tailLines, MASK } from './redact.mjs';

const FAKE_DB_PW = 'fake-db-pw-Zx81!';
const FAKE_JWT_SECRET = 'fake-jwt-secret-0123456789abcdef';
const FAKE_ADMIN_PW = 'fake/admin pw+42';

const redact = createRedactor([FAKE_DB_PW, FAKE_JWT_SECRET, FAKE_ADMIN_PW]);

function assertClean(out, ...secrets) {
  for (const s of secrets) assert.ok(!out.includes(s), `segreto non redatto in: ${out}`);
  assert.ok(out.includes(MASK), `nessuna maschera in: ${out}`);
}

test('maschera i valori segreti noti, anche URL-encoded', () => {
  assertClean(redact(`connecting with ${FAKE_DB_PW}`), FAKE_DB_PW);
  assertClean(redact(`signed with ${FAKE_JWT_SECRET}`), FAKE_JWT_SECRET);
  assertClean(redact(`login body ${encodeURIComponent(FAKE_ADMIN_PW)}`), encodeURIComponent(FAKE_ADMIN_PW));
});

test('maschera le credenziali negli URL', () => {
  const out = redact('postgresql+asyncpg://postgres:other-fake-pw@127.0.0.1:55433/inventory_e2e');
  assertClean(out, 'other-fake-pw');
  assert.ok(out.includes('postgresql+asyncpg://postgres:***@127.0.0.1:55433/inventory_e2e'));
  assertClean(redact('see https://bob:hunter2-fake@example.test/path'), 'hunter2-fake');
});

test('maschera header Authorization e token JWT', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.c2lnbmF0dXJlLWZha2U';
  assertClean(redact(`Authorization: Bearer ${jwt}`), jwt);
  assertClean(redact(`token in body ${jwt}`), jwt);
  assertClean(redact('Authorization: Basic ZmFrZTpmYWtl'), 'ZmFrZTpmYWtl');
});

test('maschera coppie chiave/valore sensibili', () => {
  assertClean(redact('JWT_SECRET=not-in-list-secret'), 'not-in-list-secret');
  assertClean(redact('E2E_ADMIN_PASSWORD="quoted fake"'), 'quoted fake');
  assertClean(redact('{"password": "json-fake-pw", "email": "a@b.test"}'), 'json-fake-pw');
  assertClean(redact("{'refresh_token': 'py-fake-token'}"), 'py-fake-token');
  assertClean(redact('Set-Cookie: access_token=cookie-fake-value; HttpOnly'), 'cookie-fake-value');
  assertClean(redact('GET /cb?api_key=query-fake-key&x=1'), 'query-fake-key');
});

test('lascia intatte le righe senza segreti', () => {
  const line = 'INFO:     127.0.0.1:52100 - "GET /health HTTP/1.1" 200 OK';
  assert.equal(redact(line), line);
  const vite = '➜  Local:   http://localhost:5174/';
  assert.equal(redact(vite), vite);
});

test('secretsFromEnv prende solo le chiavi dal nome sensibile', () => {
  const s = secretsFromEnv({
    E2E_DB_HOST: '127.0.0.1',
    E2E_DB_PORT: '55433',
    E2E_DB_NAME: 'inventory_e2e',
    E2E_FRONTEND_URL: 'http://localhost:5174',
    E2E_API_BASE: 'http://127.0.0.1:8010/api/v1',
    E2E_DB_PASSWORD: FAKE_DB_PW,
    E2E_JWT_SECRET: FAKE_JWT_SECRET,
    E2E_ADMIN_EMAIL: 'e2e-admin@local.test',
    E2E_ADMIN_PASSWORD: FAKE_ADMIN_PW,
  });
  assert.deepEqual(s.sort(), [FAKE_ADMIN_PW, FAKE_DB_PW, FAKE_JWT_SECRET].sort());
});

test('con i segreti da env, host e URL locali restano leggibili', () => {
  const r = createRedactor(
    secretsFromEnv({ E2E_DB_HOST: '127.0.0.1', E2E_FRONTEND_URL: 'http://localhost:5174', E2E_DB_PASSWORD: FAKE_DB_PW })
  );
  const line = 'INFO:     Uvicorn running on http://127.0.0.1:8010 | Local: http://localhost:5174/';
  assert.equal(r(line), line);
  assertClean(r(`pw=${FAKE_DB_PW}`), FAKE_DB_PW);
});

test('le righe di log del backend e di nginx (D26) restano leggibili', () => {
  const r = createRedactor();
  for (const line of [
    '2026-12-27T14:32:05.123+00:00 INFO app.access [0123456789abcdef0123456789abcdef] GET /api/v1/auth/me 200 12 ms utente=3',
    '2026-12-27T14:32:05.123+00:00 WARNING app.auth [0123456789abcdef0123456789abcdef] Accesso rifiutato: password sbagliata, utente=3',
    '2026-12-27T14:32:05.123+00:00 WARNING app.auth [0123456789abcdef0123456789abcdef] Rinnovo con una sessione già usata: revocate tutte, utente=3',
    '2026-12-27T14:32:05+00:00 429 0.000 s backend=- [0123456789abcdef0123456789abcdef] "POST /api/v1/auth/refresh HTTP/2.0" 162',
  ]) assert.equal(r(line), line);
});

test('tailLines restituisce le ultime N righe', () => {
  assert.deepEqual(tailLines('a\nb\nc\n', 2), ['b', 'c']);
  assert.deepEqual(tailLines('a\nb', 5), ['a', 'b']);
  assert.deepEqual(tailLines('a\nb', 0), []);
});
