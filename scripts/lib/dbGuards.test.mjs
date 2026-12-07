// Test delle guardie sui database E2E e di test (npm run test:scripts). Nessun DB reale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertResetTarget,
  assertTestDbName,
  recreateDbCommands,
  E2E_DB_NAME,
  RESET_CONFIRM_FLAG,
  TEST_DB_NAME,
} from './dbGuards.mjs';

const OK = { args: [RESET_CONFIRM_FLAG], dbName: E2E_DB_NAME, dbPort: 55433 };

test('reset E2E: accettato solo con conferma, nome inventory_e2e e porta 55433', () => {
  assert.deepEqual(assertResetTarget(OK), { dbName: 'inventory_e2e', dbPort: '55433' });
  assert.deepEqual(assertResetTarget({ ...OK, dbPort: '55433' }), { dbName: 'inventory_e2e', dbPort: '55433' });
});

test('reset E2E: rifiutato senza la conferma esplicita, prima di ogni altro controllo', () => {
  assert.throws(() => assertResetTarget({ ...OK, args: [] }), /--yes-reset-e2e/);
  assert.throws(() => assertResetTarget({ ...OK, args: ['--yes'] }), /--yes-reset-e2e/);
  // Anche con nome e porta sbagliati il primo motivo è la conferma mancante.
  assert.throws(() => assertResetTarget({ args: [], dbName: 'inventory', dbPort: 55432 }), /conferma esplicita/);
});

test('reset E2E: rifiutato su database diversi da inventory_e2e (demo, test, produzione)', () => {
  for (const dbName of ['inventory', 'inventory_test', 'postgres', 'inventory_e2e_old', '', undefined]) {
    assert.throws(() => assertResetTarget({ ...OK, dbName }), /non "inventory_e2e"/, String(dbName));
  }
});

test('reset E2E: rifiutato su porte diverse da 55433 (demo 55432, default 5432)', () => {
  for (const dbPort of [55432, 5432, '5433', undefined]) {
    assert.throws(() => assertResetTarget({ ...OK, dbPort }), /non 55433/, String(dbPort));
  }
});

test('DB di test: solo inventory_test', () => {
  assert.equal(assertTestDbName(TEST_DB_NAME), 'inventory_test');
  for (const name of ['inventory_e2e', 'inventory', 'postgres', 'inventory_test2', '']) {
    assert.throws(() => assertTestDbName(name), /inventory_test/, name);
  }
});

test('comandi di ricreazione: dropdb --if-exists --force poi createdb, solo nomi semplici', () => {
  const [drop, create] = recreateDbCommands('inventory-e2e-postgres', 'postgres', 'inventory_test');
  assert.deepEqual(drop.slice(0, 3), ['exec', 'inventory-e2e-postgres', 'dropdb']);
  assert.ok(drop.includes('--if-exists') && drop.includes('--force'));
  assert.equal(drop.at(-1), 'inventory_test');
  assert.deepEqual(create.slice(0, 3), ['exec', 'inventory-e2e-postgres', 'createdb']);
  assert.equal(create.at(-1), 'inventory_test');
  for (const bad of ['inventory_test; DROP DATABASE inventory_e2e', 'Inventory', 'a-b', '"x"', '']) {
    assert.throws(() => recreateDbCommands('c', 'postgres', bad), /non valido/, bad);
  }
  assert.throws(() => recreateDbCommands('c', 'postgres; rm', 'inventory_test'), /non valido/);
});
