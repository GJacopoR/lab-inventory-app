/**
 * Guardie dei database dello stack E2E (PR-8, audit A04 e A08).
 *
 * - `inventory_test`: DB dedicato a pytest, sullo stesso PostgreSQL E2E (porta 55433).
 *   Il runner lo ricrea a ogni esecuzione; nessun altro nome è ammesso.
 * - `inventory_e2e`: DB dello stack E2E (backend 8010, Playwright). Lo si ricrea solo con
 *   `e2e:db:reset`, che richiede nome, porta e conferma esplicita.
 *
 * Funzioni pure (nessun effetto collaterale): testate con node:test in dbGuards.test.mjs.
 */

export const E2E_DB_NAME = 'inventory_e2e';
export const E2E_DB_PORT = '55433';
export const TEST_DB_NAME = 'inventory_test';
export const RESET_CONFIRM_FLAG = '--yes-reset-e2e';

/** Nomi di database ammessi negli identificatori SQL/CLI costruiti dagli script. */
const SAFE_DB_NAME = /^[a-z_][a-z0-9_]*$/;

/**
 * Verifica che il DB indicato sia quello di pytest. Lancia un Error altrimenti.
 * Usata prima di ogni dropdb/createdb del runner dei test.
 */
export function assertTestDbName(name) {
  if (name !== TEST_DB_NAME) {
    throw new Error(`Guardia DB di test: atteso "${TEST_DB_NAME}", ricevuto "${name}". Il runner dei test non ricrea altri database.`);
  }
  return name;
}

/**
 * Verifica le condizioni di `e2e:db:reset`. Lancia un Error con il motivo se manca anche
 * una sola condizione: conferma esplicita, nome `inventory_e2e`, porta 55433.
 * L'ordine dei controlli mette la conferma per prima: senza flag non si valuta altro.
 */
export function assertResetTarget({ args = [], dbName, dbPort }) {
  if (!args.includes(RESET_CONFIRM_FLAG)) {
    throw new Error(
      `Reset del DB E2E rifiutato: serve la conferma esplicita ${RESET_CONFIRM_FLAG}. ` +
        `Il comando cancella e ricrea ${E2E_DB_NAME} (tutti i dati E2E vanno persi).`,
    );
  }
  if (dbName !== E2E_DB_NAME) {
    throw new Error(`Reset rifiutato: il database configurato è "${dbName}", non "${E2E_DB_NAME}".`);
  }
  if (String(dbPort) !== E2E_DB_PORT) {
    throw new Error(`Reset rifiutato: la porta configurata è ${dbPort}, non ${E2E_DB_PORT} (PostgreSQL E2E).`);
  }
  return { dbName, dbPort: String(dbPort) };
}

/**
 * Argomenti di `docker exec <container> ...` per ricreare un database (dropdb + createdb).
 * Il nome deve essere un identificatore semplice: niente quoting né iniezioni.
 */
export function recreateDbCommands(container, user, dbName) {
  if (!SAFE_DB_NAME.test(dbName)) throw new Error(`Nome database non valido: "${dbName}"`);
  if (!SAFE_DB_NAME.test(user)) throw new Error(`Utente database non valido: "${user}"`);
  const conn = ['-h', '127.0.0.1', '-p', '5432', '-U', user];
  return [
    ['exec', container, 'dropdb', ...conn, '--if-exists', '--force', dbName],
    ['exec', container, 'createdb', ...conn, dbName],
  ];
}
