#!/usr/bin/env node
/**
 * scripts/e2e-setup.mjs
 *
 * Crea l'ambiente di test E2E isolato per M1B-INFRA-E2E-1:
 *  1. Genera/scrive .env.e2e con segreti casuali (se assente)
 *  2. Avvia un container PostgreSQL dedicato sulla porta 55433
 *  3. Crea il database inventory_e2e
 *  4. Esegue le migrazioni Alembic (head)
 *  5. Crea l'utente E2E (e2e-admin@local.test, ruolo admin)
 *
 * Segreti: la password dell'utente E2E viene generata casualmente e salvata
 * SOLO in .env.e2e (non committato, .gitignore lo protegge).
 *
 * Uso: npm run e2e:env:up
 */

import { execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const ROOT = process.cwd();
const BACKEND_DIR = path.join(ROOT, 'backend');
const ENV_PATH = path.join(ROOT, '.env.e2e');
const ENV_EXAMPLE_PATH = path.join(ROOT, '.env.e2e.example');

const E2E_DB_PORT = 55433;
const E2E_BACKEND_PORT = 8010;
const E2E_FRONTEND_PORT = 5174;
const E2E_DB_NAME = 'inventory_e2e';
const E2E_DB_USER = 'postgres';
const E2E_ADMIN_EMAIL = 'e2e-admin@local.test';
const CONTAINER_NAME = 'inventory-e2e-postgres';

function log(msg) {
  console.log(`[e2e-setup] ${msg}`);
}

function die(msg) {
  console.error(`[e2e-setup] ERRORE: ${msg}`);
  process.exit(1);
}

/** Genera una password casuale sicura (48 hex chars = 192 bit). */
function generatePassword() {
  return crypto.randomBytes(24).toString('hex');
}

/** Esegue un comando dentro il container PostgreSQL. */
function dockerExec(dbPassword, ...args) {
  return execSync(
    `docker exec ${CONTAINER_NAME} ${args.join(' ')}`,
    {
      env: { ...process.env, PGPASSWORD: dbPassword },
      encoding: 'utf8',
      stdio: 'pipe',
    }
  );
}

/** Controlla se Docker è disponibile. */
function dockerAvailable() {
  try {
    execSync('docker --version', { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/** Avvia (o riutilizza) il container PostgreSQL E2E su 55433. */
function startPostgres(dbPassword) {
  let containerId;
  try {
    const existing = execSync(
      `docker ps -aq --filter "name=^${CONTAINER_NAME}$"`,
      { encoding: 'utf8' }
    ).trim();

    if (existing) {
      log(`Container esistente trovato (${existing.slice(0, 12)}), avvio...`);
      execSync(`docker start ${CONTAINER_NAME}`, { stdio: 'pipe' });
      containerId = existing;
    } else {
      log(`Avvio nuovo container PostgreSQL su porta ${E2E_DB_PORT}...`);
      const out = execSync(
        `docker run -d --name ${CONTAINER_NAME} ` +
          `-p ${E2E_DB_PORT}:5432 ` +
          `-e POSTGRES_USER=${E2E_DB_USER} ` +
          `-e POSTGRES_PASSWORD=${dbPassword} ` +
          `-e POSTGRES_DB=postgres ` +
          `postgres:16-alpine`,
        { encoding: 'utf8' }
      ).trim();
      containerId = out;
    }
  } catch (err) {
    die(
      `Impossibile avviare il container PostgreSQL (Docker disponibile: ${dockerAvailable()}). ` +
        `Assicurati che Docker Desktop sia in esecuzione e riprova. Dettaglio: ${err.message}`
    );
  }

  // Attendi che PostgreSQL sia pronto usando pg_isready dentro il container
  log('Attesa readiness PostgreSQL...');
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      dockerExec(dbPassword, 'pg_isready', '-h', '127.0.0.1', '-p', '5432', '-U', E2E_DB_USER);
      ready = true;
      break;
    } catch {
      // non ancora pronto
    }
    new Promise((r) => setTimeout(r, 1000));
  }
  if (!ready) {
    die(`PostgreSQL sulla porta ${E2E_DB_PORT} non è diventato pronto in 60s`);
  }
  log('PostgreSQL pronto.');
}

/** Crea il database di test inventory_e2e. */
function createDatabase(dbPassword, dbName) {
  log(`Creazione database isolato ${dbName}...`);
  try {
    dockerExec(dbPassword, 'createdb', '-h', '127.0.0.1', '-p', '5432', '-U', E2E_DB_USER, dbName);
    log(`Database ${dbName} creato.`);
  } catch {
    // createdb fallisce se il DB esiste già: ignorato (ri-esecuzione)
    log(`Database ${dbName} già esistente, proseguo.`);
  }
}

function runMigrations(dbUrl, jwtSecret) {
  log('Esecuzione migrazioni Alembic...');
  try {
    execSync(
      `cd ${BACKEND_DIR} && .venv/bin/alembic upgrade head`,
      {
        env: { ...process.env, DATABASE_URL: dbUrl, JWT_SECRET: jwtSecret },
        stdio: 'inherit',
      }
    );
  } catch (err) {
    die(`Migrazioni Alembic fallite: ${err.message}`);
  }
  log('Migrazioni completate.');
}

function createE2eUser(dbUrl, jwtSecret, email, password) {
  log(`Creazione utente E2E ${email} (ruolo admin)...`);
  const createUsersScript = `
import asyncio
from app.database import AsyncSessionLocal
from app.models import User, RoleEnum
from app.auth.security import hash_password

async def create_user():
    async with AsyncSessionLocal() as db:
        from sqlalchemy import select
        result = await db.execute(select(User).where(User.username == "${email}"))
        if result.scalar_one_or_none():
            print("Utente E2E già esistente, salto.")
            return
        user = User(
            username="${email}",
            email="${email}",
            password_hash=hash_password("${password}"),
            role=RoleEnum.ADMIN,
            is_active=True,
        )
        db.add(user)
        await db.commit()
        print("Utente E2E creato.")

asyncio.run(create_user())
`;

  const scriptPath = path.join(BACKEND_DIR, 'create_e2e_user.py');
  fs.writeFileSync(scriptPath, createUsersScript);
  try {
    execSync(`cd ${BACKEND_DIR} && .venv/bin/python create_e2e_user.py`, {
      env: { ...process.env, DATABASE_URL: dbUrl, JWT_SECRET: jwtSecret },
      stdio: 'inherit',
    });
  } catch (err) {
    die(`Creazione utente E2E fallita: ${err.message}`);
  } finally {
    try {
      fs.unlinkSync(scriptPath);
    } catch {
      /* ignora */
    }
  }
  log('Utente E2E pronto.');
}

function writeEnvFile(values) {
  const lines = [
    '# --- Ambiente E2E locale per test automatici ---',
    '# Generato da scripts/e2e-setup.mjs - NON committare questo file.',
    '# Vedere .env.e2e.example per la struttura.',
    '',
    `E2E_DB_HOST=127.0.0.1`,
    `E2E_DB_PORT=${E2E_DB_PORT}`,
    `E2E_DB_USER=postgres`,
    `E2E_DB_PASSWORD=${values.dbPassword}`,
    `E2E_DB_NAME=${E2E_DB_NAME}`,
    '',
    `E2E_BACKEND_PORT=${E2E_BACKEND_PORT}`,
    `E2E_BACKEND_HOST=127.0.0.1`,
    '',
    `E2E_FRONTEND_PORT=${E2E_FRONTEND_PORT}`,
    '',
    `E2E_JWT_SECRET=${values.jwtSecret}`,
    '',
    `E2E_ADMIN_EMAIL=${E2E_ADMIN_EMAIL}`,
    `E2E_ADMIN_PASSWORD=${values.adminPassword}`,
    '',
    `E2E_CORS_ORIGIN=http://localhost:${E2E_FRONTEND_PORT}`,
  ];
  fs.writeFileSync(ENV_PATH, lines.join('\n') + '\n', { mode: 0o600 });
  log(`Scritto ${ENV_PATH} (modalità 600, segreto protetto).`);
}

async function main() {
  // 1. Carica esempio e genera segreti se .env.e2e manca
  let envValues;
  if (fs.existsSync(ENV_PATH)) {
    log('.env.e2e già presente, uso i segreti esistenti.');
    const content = fs.readFileSync(ENV_PATH, 'utf8');
    const get = (key, def) => {
      const m = content.match(new RegExp(`^${key}=(.*)$`, 'm'));
      return m ? m[1] : def;
    };
    envValues = {
      dbPassword: get('E2E_DB_PASSWORD', generatePassword()),
      jwtSecret: get('E2E_JWT_SECRET', generatePassword()),
      adminPassword: get('E2E_ADMIN_PASSWORD', generatePassword()),
    };
    if (
      envValues.dbPassword === 'CHANGE_ME' ||
      envValues.jwtSecret === 'CHANGE_ME' ||
      envValues.adminPassword === 'CHANGE_ME'
    ) {
      log('Trovati placeholder CHANGE_ME in .env.e2e, rigenero segreti...');
      envValues = {
        dbPassword: generatePassword(),
        jwtSecret: generatePassword(),
        adminPassword: generatePassword(),
      };
      writeEnvFile(envValues);
    }
  } else {
    log('.env.e2e assente, genero da .env.e2e.example...');
    envValues = {
      dbPassword: generatePassword(),
      jwtSecret: generatePassword(),
      adminPassword: generatePassword(),
    };
    writeEnvFile(envValues);
  }

  const dbPassword = envValues.dbPassword;
  const jwtSecret = envValues.jwtSecret;
  const adminPassword = envValues.adminPassword;

  // 2. Avvia PostgreSQL su 55433
  startPostgres(dbPassword);

  // 3. Crea database di test
  createDatabase(dbPassword, E2E_DB_NAME);

  // URL per il backend (asyncpg)
  const dbUrl = `postgresql+asyncpg://${E2E_DB_USER}:${dbPassword}@127.0.0.1:${E2E_DB_PORT}/${E2E_DB_NAME}`;

  // 4. Migrazioni
  runMigrations(dbUrl, jwtSecret);

  // 5. Utente E2E
  createE2eUser(dbUrl, jwtSecret, E2E_ADMIN_EMAIL, adminPassword);

  log('');
  log('=== Ambiente E2E pronto ===');
  log(`PostgreSQL: 127.0.0.1:${E2E_DB_PORT} / db ${E2E_DB_NAME}`);
  log(`Backend target: 127.0.0.1:${E2E_BACKEND_PORT}`);
  log(`Frontend target: 127.0.0.1:${E2E_FRONTEND_PORT}`);
  log(`Utente E2E: ${E2E_ADMIN_EMAIL} / ruolo admin`);
  log(`Password E2E: salvata solo in .env.e2e (non committare).`);
  log('');
  log('Prossimo passo: npm run e2e:serve  (avvia backend + frontend E2E)');
  log('Poi:          npm run test:e2e:e2e (esegue i test E2E)');
}

main().catch((err) => {
  die(err.message || String(err));
});
