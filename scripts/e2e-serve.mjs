#!/usr/bin/env node
/**
 * scripts/e2e-serve.mjs
 *
 * Avvia lo stack E2E isolato per M1B-INFRA-E2E-1:
 *   - Backend FastAPI su 127.0.0.1:8010 (DATABASE_URL dal DB E2E su 55433)
 *   - Frontend Vite dev server su 127.0.0.1:5174 (proxy /api/v1 → 8010)
 *
 * Legge i segreti da .env.e2e (scritto da e2e-setup.mjs).
 * Non espone mai password nei log.
 *
 * Uso: npm run e2e:serve
 * Poi:   npm run e2e:env:up  (se non già fatto) → npm run e2e:serve → npm run test:e2e:e2e
 */

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();
const BACKEND_DIR = path.join(ROOT, 'backend');
const ENV_PATH = path.join(ROOT, '.env.e2e');

const E2E_BACKEND_PORT = 8010;
const E2E_FRONTEND_PORT = 5174;

function log(msg) {
  console.log(`[e2e-serve] ${msg}`);
}

function die(msg) {
  console.error(`[e2e-serve] ERRORE: ${msg}`);
  process.exit(1);
}

function parseEnvFile() {
  if (!fs.existsSync(ENV_PATH)) {
    die(
      `.env.e2e non trovato. Esegui prima: npm run e2e:env:up (crea .env.e2e con segreti casuali).`
    );
  }
  const content = fs.readFileSync(ENV_PATH, 'utf8');
  const env = {};
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (m) env[m[1]] = m[2];
  }
  const expected = ['E2E_DB_PASSWORD', 'E2E_JWT_SECRET'];
  const missing = expected.filter((k) => !(k in env));
  if (missing.length > 0) {
    die(
      `.env.e2e manca le chiavi: ${missing.join(', ')}. Trovate: ${Object.keys(env).join(', ') || '(nessuna)'}. Riesegui: npm run e2e:env:up`
    );
  }
  return env;
}

function waitForHttp(port, path, msPerTry = 1000, maxTries = 40) {
  return new Promise((resolve, reject) => {
    let tries = 0;
    function tryOnce() {
      fetch(`http://127.0.0.1:${port}${path}`)
        .then((r) => {
          if (r.ok) resolve();
          else retry();
        })
        .catch(() => retry());
      function retry() {
        tries++;
        if (tries >= maxTries) {
          reject(new Error(`Servizio su porta ${port} non pronto dopo ${maxTries} tentativi`));
        } else {
          setTimeout(tryOnce, msPerTry);
        }
      }
    }
    tryOnce();
  });
}

async function main() {
  const env = parseEnvFile();

  const dbHost = env.E2E_DB_HOST || '127.0.0.1';
  const dbPort = env.E2E_DB_PORT || 55433;
  const dbUser = env.E2E_DB_USER || 'postgres';
  const dbPassword = env.E2E_DB_PASSWORD;
  const dbName = env.E2E_DB_NAME || 'inventory_e2e';
  const jwtSecret = env.E2E_JWT_SECRET;

  if (!dbPassword || !jwtSecret) {
    die('.env.e2e manca di E2E_DB_PASSWORD o E2E_JWT_SECRET. Riesegui e2e:env:up.');
  }

  const databaseUrl = `postgresql+asyncpg://${dbUser}:${dbPassword}@${dbHost}:${dbPort}/${dbName}`;

  log('Avvio backend FastAPI su porta 8010 (DB E2E su 55433)...');
  const backend = spawn(
    '.venv/bin/uvicorn',
    ['app.main:app', '--host', '127.0.0.1', '--port', String(E2E_BACKEND_PORT)],
    {
      cwd: BACKEND_DIR,
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        JWT_SECRET: jwtSecret,
        APP_HOST: '127.0.0.1',
        APP_PORT: String(E2E_BACKEND_PORT),
        ENVIRONMENT: 'test',
        CORS_ORIGINS: `http://localhost:${E2E_FRONTEND_PORT}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: false,
    }
  );

  backend.stdout?.on('data', (d) => {
    const t = d.toString().trim();
    if (t) log(`[backend] ${t}`);
  });
  backend.stderr?.on('data', (d) => {
    const t = d.toString().trim();
    if (t) console.error(`[backend ERR] ${t}`);
  });

  log('Attesa readiness backend (health check)...');
  try {
    await waitForHttp(E2E_BACKEND_PORT, '/health');
  } catch (err) {
    backend.kill();
    die(err.message);
  }
  log('Backend pronto.');

  log(`Avvio frontend Vite su porta ${E2E_FRONTEND_PORT} (proxy → backend 8010)...`);
  const frontend = spawn(
    'npx',
    ['vite', '--host'],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        VITE_PORT: String(E2E_FRONTEND_PORT),
        VITE_API_BASE: `http://localhost:${E2E_BACKEND_PORT}/api/v1`,
        GITHUB_PAGES: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: false,
    }
  );

  frontend.stdout?.on('data', (d) => {
    const t = d.toString().trim();
    if (t) log(`[vite] ${t}`);
  });
  frontend.stderr?.on('data', (d) => {
    const t = d.toString().trim();
    if (t) console.error(`[vite ERR] ${t}`);
  });

  log(`Attesa readiness frontend (porta ${E2E_FRONTEND_PORT})...`);
  try {
    await waitForHttp(E2E_FRONTEND_PORT, '/');
  } catch (err) {
    backend.kill();
    frontend.kill();
    die(err.message);
  }
  log('Frontend pronto.');

  log('');
  log('=== Stack E2E avviato ===');
  log(`Frontend: http://127.0.0.1:${E2E_FRONTEND_PORT}`);
  log(`Backend:  http://127.0.0.1:${E2E_BACKEND_PORT}`);
  log(`DB:       127.0.0.1:${dbPort} / ${dbName}`);
  log('');
  log('Esegui i test:  npm run test:e2e:e2e');
  log('Ferma lo stack: Ctrl+C (uccide backend e frontend).');
  log('');

  // Alla ricezione di SIGINT/SIGTERM, uccidi entrambi i processi figli
  function shutdown() {
    log('Arresto stack E2E...');
    try {
      backend.kill('SIGTERM');
    } catch {
      /* ignora */
    }
    try {
      frontend.kill('SIGTERM');
    } catch {
      /* ignora */
    }
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Tieni il processo vivo finché non viene interrotto
  return new Promise(() => {
    /* attendere indefinitamente */
  });
}

main().catch((err) => {
  die(err.message || String(err));
});
