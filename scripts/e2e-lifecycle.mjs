#!/usr/bin/env node
/**
 * scripts/e2e-lifecycle.mjs
 *
 * Gestisce il ciclo di vita autonomo dello stack E2E isolato (M1B-INFRA-E2E-1):
 *   - PostgreSQL E2E su 127.0.0.1:55433 (container inventory-e2e-postgres)
 *   - Backend FastAPI su 127.0.0.1:8010
 *   - Frontend Vite su 127.0.0.1:5174
 *
 * I PID dei processi AVVIATI DA QUESTO SCRIPT vengono salvati in .e2e/state.json
 * (nessun segreto). I processi vengono terminati solo con child.kill('SIGTERM')
 * (process.kill da Node, non shell). I processi non tracciati NON vengono mai
 * terminati: se una porta è occupata da un processo esterno, lo si segnala.
 *
 * Comandi (tramite npm run):
 *   e2e:start       avvia e verifica lo stack
 *   e2e:status      mostra stato e salute
 *   e2e:restart     ferma e riavvia tutto
 *   e2e:restart:backend   riavvia solo uvicorn (se tracciato)
 *   e2e:restart:frontend  riavvia solo Vite (se tracciato)
 *   e2e:stop        ferma solo i processi tracciati
 *   e2e:test        avvia stack, verifica salute, esegue l'intero progetto Playwright
 *                   chromium-e2e con playwright.e2e.config.ts (lascia stack attivo)
 *   e2e:backend:foreground  backend diagnostico in primo piano su 8011 (stesso ambiente,
 *                   output ereditato, non tracciato in state.json)
 *   e2e:up          bootstrap a freddo idempotente: Docker (solo verifica), PG E2E, OCR,
 *                   migrazioni, backend, frontend, health check
 *   e2e:logs        ultime N righe (redatte) dei log: backend | frontend | ocr [-n N]
 *   e2e:verify      tsc, vitest, build, verify:pwa, test script, stack, pytest, Playwright;
 *                   tabella finale passo/esito/durata, exit code 0/1
 *   e2e:backend:test  pytest su inventory_test (stesso PostgreSQL 55433, DB ricreato a ogni
 *                   esecuzione); non serve il backend avviato e inventory_e2e non viene toccato
 *   e2e:db:reset    ricrea inventory_e2e, applica Alembic e il seed (utente admin E2E).
 *                   Rifiuta senza --yes-reset-e2e, se nome/porta non sono quelli E2E o se lo
 *                   stack è acceso. Lo lancia solo l'utente: l'agente non lo esegue
 *
 * Log dei figli: stdout/stderr di backend e frontend vanno direttamente su file
 * (tmp/e2e-logs/{backend,frontend}.txt, in append con marcatore di avvio, azzerati oltre 5 MB) tramite fd; i figli
 * sono detached + unref, quindi non dipendono dalle pipe del processo lifecycle.
 * I file grezzi possono contenere dati sensibili: leggerli SOLO con npm run e2e:logs.
 */

import { spawn, execSync, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import http from 'http';
import { createRedactor, secretsFromEnv, tailLines } from './lib/redact.mjs';
import { assertResetTarget, assertTestDbName, recreateDbCommands, TEST_DB_NAME } from './lib/dbGuards.mjs';

const ROOT = process.cwd();
const BACKEND_DIR = path.join(ROOT, 'backend');
// Venv del backend per lo stack E2E (PR-11): backend/.venv-e2e (Python 3.12, dipendenze del
// lockfile, creato con npm run e2e:venv) se esiste; altrimenti backend/.venv, quello della demo.
// E2E_BACKEND_VENV=.venv forza il venv della demo (es. per provare la compatibilità con Python 3.9).
const VENV_NAME = ['.venv', '.venv-e2e'].includes(process.env.E2E_BACKEND_VENV)
  ? process.env.E2E_BACKEND_VENV
  : fs.existsSync(path.join(BACKEND_DIR, '.venv-e2e', 'bin', 'python')) ? '.venv-e2e' : '.venv';
const STATE_DIR = path.join(ROOT, '.e2e');
const STATE_PATH = path.join(STATE_DIR, 'state.json');
const ENV_PATH = path.join(ROOT, '.env.e2e');

const E2E_DB_PORT = 55433;
const E2E_BACKEND_PORT = 8010;
const E2E_FRONTEND_PORT = 5174;
const CONTAINER_NAME = 'inventory-e2e-postgres';
const LOG_DIR = path.join(ROOT, 'tmp', 'e2e-logs');
const OCR_CONTAINER_NAME = 'invapp-ocr-service';
// Cartella dei documenti caricati dal backend E2E (UPLOAD_DIR), ignorata da git.
const E2E_UPLOAD_DIR = path.join(ROOT, 'tmp', 'e2e-uploads');
const OCR_SERVICE_URL = process.env.E2E_OCR_SERVICE_URL ?? 'http://127.0.0.1:8008';
const OCR_REPO_DIR = process.env.E2E_OCR_REPO_DIR ?? path.resolve(ROOT, '..', 'invapp-ocr-service');

function log(msg) {
  console.log(`[e2e-lifecycle] ${msg}`);
}

function die(msg) {
  console.error(`[e2e-lifecycle] ERRORE: ${msg}`);
  process.exit(1);
}

function readEnvFile() {
  if (!fs.existsSync(ENV_PATH)) return null;
  const content = fs.readFileSync(ENV_PATH, 'utf8');
  const env = {};
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

function readState() {
  if (!fs.existsSync(STATE_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function writeState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function httpGet(url, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      resolve({ status: res.statusCode, ok: res.statusCode === 200 });
    });
    req.on('error', () => resolve({ status: 0, ok: false }));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve({ status: 0, ok: false });
    });
  });
}

async function waitForHttp(port, path, retries = 30, delayMs = 1000) {
  for (let i = 0; i < retries; i++) {
    const r = await httpGet(`http://127.0.0.1:${port}${path}`, 1000);
    if (r.ok) return true;
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return false;
}

/**
 * Legge (NON uccide) chi è in ascolto su una porta TCP.
 * Usa lsof solo in modalità lettura; mai per terminare processi.
 */
function findProcessOnPort(port) {
  try {
    const out = execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const lines = out.split('\n').filter((l) => l.length > 0);
    if (lines.length >= 2) {
      // Prima linea è l'header, seconda è il processo in ascolto
      const parts = lines[1].split(/\s+/);
      return {
        command: parts[0],
        pid: parts[1],
        user: parts[2],
        fd: parts[3],
        type: parts[4],
        device: parts[5],
        size: parts[6],
        node: parts[7],
        name: parts.slice(8).join(' '),
      };
    }
  } catch {
    // Porta libera o lsof non disponibile
  }
  return null;
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0); // signal 0: verifica esistenza senza inviare segnali
    return true;
  } catch {
    return false;
  }
}

/** Processi figli avviati da questo script, da terminare su SIGINT/SIGTERM. */
let trackedHandles = [];

function setupSignalHandlers() {
  function shutdown() {
    log('Ricevuto segnale di interruzione, arresto processi tracciati...');
    for (const h of trackedHandles) {
      try {
        h.kill('SIGTERM');
      } catch {
        /* ignora */
      }
    }
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function killProcessGracefully(pid, label, timeoutMs = 5000) {
  if (!isProcessAlive(pid)) {
    log(`${label} (PID ${pid}) già terminato.`);
    return true;
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    log(`Impossibile inviare SIGTERM a ${label} (PID ${pid}): ${err.message}`);
    return false;
  }
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!isProcessAlive(pid)) {
      log(`${label} (PID ${pid}) terminato.`);
      return true;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  log(`${label} (PID ${pid}) non terminato entro ${timeoutMs}ms.`);
  return false;
}

async function ensurePostgres() {
  const p = findProcessOnPort(E2E_DB_PORT);
  if (p) {
    log(`PostgreSQL E2E già in esecuzione su porta ${E2E_DB_PORT} (${p.command} PID ${p.pid}).`);
    return true;
  }
  // Porta libera: prova ad avviare il container esistente
  try {
    const existing = execSync(
      `docker ps -aq --filter "name=^${CONTAINER_NAME}$"`,
      { encoding: 'utf8' }
    ).trim();
    if (existing) {
      log(`Avvio container PostgreSQL esistente ${CONTAINER_NAME}...`);
      execSync(`docker start ${CONTAINER_NAME}`, { stdio: 'pipe' });
      for (let i = 0; i < 30; i++) {
        const p2 = findProcessOnPort(E2E_DB_PORT);
        if (p2) {
          log('PostgreSQL pronto.');
          return true;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      die('PostgreSQL non è diventato pronto dopo docker start.');
    } else {
      die(`Container ${CONTAINER_NAME} non trovato. Esegui prima: npm run e2e:env:up`);
    }
  } catch (err) {
    die(`Impossibile gestire PostgreSQL su porta ${E2E_DB_PORT}: ${err.message}`);
  }
}

/** true se il daemon Docker risponde. Non avvia mai l'app Docker. */
function isDockerRunning() {
  const r = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15000,
  });
  return r.status === 0;
}

function ensureDocker() {
  if (!isDockerRunning()) {
    die(
      'Docker non è attivo (il daemon non risponde). Avvia Docker Desktop a mano e rilancia il comando. ' +
        'Il lifecycle non avvia l\'app Docker.'
    );
  }
  log('Docker attivo.');
}

function containerExists(name) {
  const r = spawnSync('docker', ['ps', '-aq', '--filter', `name=^${name}$`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return r.status === 0 && r.stdout.trim().length > 0;
}

async function ocrHealth(timeoutMs = 3000) {
  return httpGet(`${OCR_SERVICE_URL.replace(/\/$/, '')}/health`, timeoutMs);
}

/**
 * Garantisce che il servizio OCR (container invapp-ocr-service, repo separato) risponda su /health.
 * Ordine: già sano → docker start del container esistente → docker compose up -d nel repo OCR.
 * Non modifica il servizio OCR né il suo repository. E2E_SKIP_OCR=1 salta il controllo.
 */
async function ensureOcr({ required = true } = {}) {
  if (process.env.E2E_SKIP_OCR === '1') {
    log('OCR: controllo saltato (E2E_SKIP_OCR=1). La spec documents-create-lots fallirà senza OCR.');
    return false;
  }
  if ((await ocrHealth()).ok) {
    log(`OCR già attivo (${OCR_SERVICE_URL}/health OK).`);
    return true;
  }
  const fail = (msg) => {
    if (required) die(msg);
    log(`ATTENZIONE: ${msg}`);
    return false;
  };
  if (!isDockerRunning()) {
    return fail('OCR non raggiungibile e Docker non è attivo: avvia Docker Desktop a mano, poi npm run e2e:up.');
  }
  if (containerExists(OCR_CONTAINER_NAME)) {
    log(`Avvio container OCR esistente ${OCR_CONTAINER_NAME}...`);
    const r = spawnSync('docker', ['start', OCR_CONTAINER_NAME], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0) return fail(`docker start ${OCR_CONTAINER_NAME} fallito.`);
  } else if (fs.existsSync(path.join(OCR_REPO_DIR, 'docker-compose.yml'))) {
    log(`Container OCR assente: docker compose up -d in ${OCR_REPO_DIR} (può richiedere il build e il download dei modelli)...`);
    const r = spawnSync('docker', ['compose', 'up', '-d'], { cwd: OCR_REPO_DIR, stdio: 'inherit' });
    if (r.status !== 0) return fail('docker compose up -d del servizio OCR fallito.');
  } else {
    return fail(
      `Container ${OCR_CONTAINER_NAME} assente e repo OCR non trovato in ${OCR_REPO_DIR} ` +
        '(imposta E2E_OCR_REPO_DIR).'
    );
  }
  log('Attesa health OCR (fino a 180s: al primo avvio carica i modelli)...');
  for (let i = 0; i < 90; i++) {
    if ((await ocrHealth(2000)).ok) {
      log('OCR pronto.');
      return true;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return fail('OCR non pronto entro 180s. Diagnosi: npm run e2e:logs -- ocr');
}

async function ensureMigrations(env) {
  const r = await httpGet(`http://127.0.0.1:${E2E_BACKEND_PORT}/ready`, 2000);
  if (r.ok) {
    log('Backend già pronto con DB migrato (salto migrazioni).');
    return true;
  }
  const dbPassword = env.E2E_DB_PASSWORD;
  const jwtSecret = env.E2E_JWT_SECRET;
  if (!dbPassword || !jwtSecret) {
    die('.env.e2e manca E2E_DB_PASSWORD o E2E_JWT_SECRET per eseguire le migrazioni.');
  }
  const dbHost = env.E2E_DB_HOST || '127.0.0.1';
  const dbUser = env.E2E_DB_USER || 'postgres';
  const dbName = env.E2E_DB_NAME || 'inventory_e2e';
  const databaseUrl = `postgresql+asyncpg://${dbUser}:${dbPassword}@${dbHost}:${E2E_DB_PORT}/${dbName}`;
  log('Esecuzione migrazioni Alembic...');
  try {
    execSync(
      `cd ${BACKEND_DIR} && ${VENV_NAME}/bin/alembic upgrade head`,
      {
        env: { ...process.env, DATABASE_URL: databaseUrl, JWT_SECRET: jwtSecret },
        stdio: 'inherit',
      }
    );
    log('Migrazioni completate.');
    return true;
  } catch (err) {
    die(`Migrazioni Alembic fallite: ${err.message}`);
  }
}

/**
 * Ambiente del processo uvicorn E2E (condiviso da startBackend e
 * backend:foreground). Contiene segreti: non va mai stampato.
 * Guardia: solo DB E2E (porta 55433, database inventory_e2e).
 */
function buildBackendSpawnEnv(env, port) {
  if (!env) die('.env.e2e non trovato. Esegui prima: npm run e2e:env:up');
  const dbHost = env.E2E_DB_HOST || '127.0.0.1';
  const dbPort = env.E2E_DB_PORT || E2E_DB_PORT;
  const dbUser = env.E2E_DB_USER || 'postgres';
  const dbPassword = env.E2E_DB_PASSWORD;
  const dbName = env.E2E_DB_NAME || 'inventory_e2e';
  const jwtSecret = env.E2E_JWT_SECRET;

  if (!dbPassword || !jwtSecret) {
    die('.env.e2e manca E2E_DB_PASSWORD o E2E_JWT_SECRET.');
  }
  if (String(dbPort) !== String(E2E_DB_PORT) || dbName !== 'inventory_e2e') {
    die(`Guardia DB: il backend E2E richiede porta ${E2E_DB_PORT} e database inventory_e2e.`);
  }
  // Stessa regola del backend fuori dai test (audit D12): almeno 32 caratteri. Il backend
  // E2E gira con ENVIRONMENT=test e non la applica; la si verifica qui senza stampare il valore.
  if (jwtSecret.length < 32) {
    die(`.env.e2e: E2E_JWT_SECRET troppo corto (${jwtSecret.length} caratteri, minimo 32). Rigeneralo con npm run e2e:env:up.`);
  }

  const databaseUrl = `postgresql+asyncpg://${dbUser}:${dbPassword}@${dbHost}:${dbPort}/${dbName}`;
  return {
    ...process.env,
    DATABASE_URL: databaseUrl,
    JWT_SECRET: jwtSecret,
    APP_HOST: '127.0.0.1',
    APP_PORT: String(port),
    ENVIRONMENT: 'test',
    CORS_ORIGINS: JSON.stringify([`http://localhost:${E2E_FRONTEND_PORT}`]),
    OCR_SERVICE_URL: OCR_SERVICE_URL,
    // Upload E2E fuori dal codice e separati dalla demo (PR-10a, audit D17).
    UPLOAD_DIR: E2E_UPLOAD_DIR,
  };
}

/**
 * Backend E2E diagnostico in primo piano (porta 8011 di default):
 * stesso interprete, app, DB e OCR di startBackend, stdout/stderr ereditati,
 * nessun file scritto, nessuna modifica a .e2e/state.json né al backend su 8010.
 */
function cmdBackendForeground(env) {
  return async () => {
    const port = Number(process.env.E2E_FOREGROUND_PORT || 8011);
    if (port === E2E_BACKEND_PORT || port === 8009) {
      die(`Porta ${port} riservata: usa una porta diagnostica dedicata (default 8011).`);
    }
    const existing = findProcessOnPort(port);
    if (existing) die(`Porta ${port} già occupata da ${existing.command} PID ${existing.pid}.`);

    log(`Backend diagnostico in primo piano su porta ${port} (Ctrl+C per fermare)...`);
    const child = spawn(
      `${VENV_NAME}/bin/uvicorn`,
      ['app.main:app', '--host', '127.0.0.1', '--port', String(port)],
      { cwd: BACKEND_DIR, env: buildBackendSpawnEnv(env, port), stdio: 'inherit' }
    );
    log(`PID backend diagnostico: ${child.pid}`);
    const forward = (sig) => () => child.kill(sig);
    process.on('SIGINT', forward('SIGINT'));
    process.on('SIGTERM', forward('SIGTERM'));
    child.on('exit', (code, signal) => {
      log(`Backend diagnostico terminato (code=${code}, signal=${signal}).`);
      process.exit(code ?? 0);
    });
  };
}

/**
 * Apre in append il file di log di un figlio e restituisce l'fd da passare a spawn.
 * Il figlio scrive direttamente sul file: nessuna pipe verso il processo lifecycle.
 * Append (non troncamento): un riavvio durante una suite (es. restart del backend nelle
 * spec lots/movements) non cancella le righe precedenti. Oltre LOG_MAX_BYTES il file
 * viene azzerato al successivo avvio.
 */
const LOG_MAX_BYTES = 5 * 1024 * 1024;
function openChildLog(name) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const logPath = path.join(LOG_DIR, `${name}.txt`);
  const tooBig = fs.existsSync(logPath) && fs.statSync(logPath).size > LOG_MAX_BYTES;
  const fd = fs.openSync(logPath, tooBig ? 'w' : 'a');
  fs.writeSync(fd, `[e2e-lifecycle] ${name} avviato ${new Date().toISOString()}\n`);
  return { fd, logPath };
}

function detachChild(child, fd) {
  // Il figlio ha il suo fd duplicato: chiudiamo il nostro e lo sganciamo dall'event loop.
  try {
    fs.closeSync(fd);
  } catch {
    /* ignora */
  }
  child.unref();
}

async function startBackend(env) {
  const existing = findProcessOnPort(E2E_BACKEND_PORT);
  if (existing) {
    const health = await httpGet(`http://127.0.0.1:${E2E_BACKEND_PORT}/health`, 3000);
    if (health.ok) {
      log(`Backend E2E già in esecuzione su porta ${E2E_BACKEND_PORT} (${existing.command} PID ${existing.pid}).`);
      return { pid: Number(existing.pid), external: true };
    }
    log(`Porta ${E2E_BACKEND_PORT} occupata da ${existing.command} PID ${existing.pid} ma /health non risponde.`);
  }

  log(`Avvio backend FastAPI su porta ${E2E_BACKEND_PORT}...`);
  const spawnEnv = buildBackendSpawnEnv(env, E2E_BACKEND_PORT);
  const { fd, logPath } = openChildLog('backend');
  const backend = spawn(
    `${VENV_NAME}/bin/uvicorn`,
    ['app.main:app', '--host', '127.0.0.1', '--port', String(E2E_BACKEND_PORT)],
    {
      cwd: BACKEND_DIR,
      env: spawnEnv,
      stdio: ['ignore', fd, fd],
      detached: true,
    }
  );
  trackedHandles.push(backend);
  detachChild(backend, fd);
  log(`Log backend: ${path.relative(ROOT, logPath)} (leggere con: npm run e2e:logs -- backend)`);

  log(`Attesa readiness backend (health check su porta ${E2E_BACKEND_PORT})...`);
  const healthy = await waitForHttp(E2E_BACKEND_PORT, '/health', 40, 1000);
  if (!healthy) {
    backend.kill('SIGTERM');
    die('Backend non pronto entro 40s. Diagnosi: npm run e2e:logs -- backend');
  }

  const ready = await httpGet(`http://127.0.0.1:${E2E_BACKEND_PORT}/ready`, 3000);
  if (!ready.ok) {
    log(`Attenzione: /ready ha restituito status ${ready.status}, ma /health è OK.`);
  }

  log('Backend pronto.');
  return { pid: backend.pid, external: false, handle: backend };
}

async function startFrontend(env) {
  const existing = findProcessOnPort(E2E_FRONTEND_PORT);
  if (existing) {
    log(`Frontend E2E già in esecuzione su porta ${E2E_FRONTEND_PORT} (${existing.command} PID ${existing.pid}).`);
    return { pid: Number(existing.pid), external: true };
  }

  log(`Avvio frontend Vite su porta ${E2E_FRONTEND_PORT}...`);
  const { fd, logPath } = openChildLog('frontend');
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
      stdio: ['ignore', fd, fd],
      detached: true,
    }
  );
  trackedHandles.push(frontend);
  detachChild(frontend, fd);
  log(`Log frontend: ${path.relative(ROOT, logPath)} (leggere con: npm run e2e:logs -- frontend)`);

  log(`Attesa readiness frontend (porta ${E2E_FRONTEND_PORT})...`);
  const ready = await waitForHttp(E2E_FRONTEND_PORT, '/', 40, 1000);
  if (!ready) {
    frontend.kill('SIGTERM');
    die('Frontend non pronto entro 40s. Diagnosi: npm run e2e:logs -- frontend');
  }

  log('Frontend pronto.');
  return { pid: frontend.pid, external: false, handle: frontend };
}

/**
 * Porta su lo stack E2E e salva lo stato. Usato da start, up e test.
 * cold=true (e2e:up): verifica Docker e, se mancano .env.e2e o il container PG,
 * esegue lo script di setup del repo (idempotente).
 */
async function bringUp({ cold = false } = {}) {
  if (cold) {
    ensureDocker();
    if (!fs.existsSync(ENV_PATH) || !containerExists(CONTAINER_NAME)) {
      log('Ambiente E2E incompleto (.env.e2e o container PG assente): eseguo scripts/e2e-setup.mjs...');
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'e2e-setup.mjs')], {
        cwd: ROOT,
        stdio: 'inherit',
      });
      if (r.status !== 0) die('scripts/e2e-setup.mjs fallito.');
    }
  }
  const env = readEnvFile();
  if (!env) {
    die('.env.e2e non trovato. Esegui prima: npm run e2e:env:up (oppure npm run e2e:up)');
  }

  await ensurePostgres();
  await ensureOcr({ required: true });
  await ensureMigrations(env);
  const backendResult = await startBackend(env);
  const frontendResult = await startFrontend(env);

  // Se il servizio era già attivo ed era stato avviato da noi (PID tracciato ancora vivo),
  // conserva il tracking: non va declassato a "esterno".
  const prev = readState();
  const entry = (name, result, port) => {
    const p = prev[name];
    if (result.external && p && !p.external && isProcessAlive(p.pid)) {
      log(`${name} già tracciato (PID ${p.pid}): tracking conservato.`);
      return { ...p, port };
    }
    return { pid: result.pid, external: !!result.external, port };
  };

  const state = {
    backend: entry('backend', backendResult, E2E_BACKEND_PORT),
    frontend: entry('frontend', frontendResult, E2E_FRONTEND_PORT),
    startedAt: new Date().toISOString(),
    ports: { db: E2E_DB_PORT, backend: E2E_BACKEND_PORT, frontend: E2E_FRONTEND_PORT },
    logs: { dir: path.relative(ROOT, LOG_DIR) },
  };
  writeState(state);

  log('');
  log('=== Stack E2E avviato ===');
  log(`PostgreSQL: 127.0.0.1:${E2E_DB_PORT}`);
  log(`OCR:        ${OCR_SERVICE_URL}`);
  log(`Backend:    http://127.0.0.1:${E2E_BACKEND_PORT} (PID ${backendResult.pid}${backendResult.external ? ' (esterno)' : ''})`);
  log(`Frontend:   http://127.0.0.1:${E2E_FRONTEND_PORT} (PID ${frontendResult.pid}${frontendResult.external ? ' (esterno)' : ''})`);
  log('Stato salvato in .e2e/state.json (nessun segreto). Log: npm run e2e:logs -- <backend|frontend|ocr>');
  log('');
  return { env, state };
}

function cmdStart() {
  return async () => {
    setupSignalHandlers();
    await bringUp();
    // Non blocchiamo: i processi figli (detached, unref, log su file) continuano in
    // esecuzione. La terminazione è gestita da e2e:stop (PID in .e2e/state.json).
    process.exit(0);
  };
}

function cmdUp() {
  return async () => {
    setupSignalHandlers();
    await bringUp({ cold: true });
    process.exit(0);
  };
}

/** Ultime N righe redatte di backend | frontend | ocr; salva la copia in tmp/e2e-logs/. */
function cmdLogs(args) {
  return async () => {
    const target = args.find((a) => !a.startsWith('-')) || 'backend';
    const nIdx = args.findIndex((a) => a === '-n' || a === '--lines');
    const n = nIdx >= 0 ? Number(args[nIdx + 1]) : 100;
    if (!['backend', 'frontend', 'ocr'].includes(target)) {
      die('Uso: npm run e2e:logs -- <backend|frontend|ocr> [-n N]');
    }
    if (!Number.isInteger(n) || n <= 0) die('-n deve essere un intero positivo.');

    const redact = createRedactor(secretsFromEnv(readEnvFile() || {}));
    let lines;
    if (target === 'ocr') {
      const r = spawnSync('docker', ['logs', '--tail', String(n), OCR_CONTAINER_NAME], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 32 * 1024 * 1024,
      });
      if (r.status !== 0) die(`docker logs ${OCR_CONTAINER_NAME} fallito (Docker attivo? container presente?).`);
      lines = tailLines(`${r.stdout}${r.stderr}`, n).map(redact);
      fs.mkdirSync(LOG_DIR, { recursive: true });
      fs.writeFileSync(path.join(LOG_DIR, 'ocr.txt'), lines.join('\n') + '\n');
    } else {
      const file = path.join(LOG_DIR, `${target}.txt`);
      if (!fs.existsSync(file)) die(`Nessun log per ${target} (${path.relative(ROOT, file)}). Avvia lo stack con npm run e2e:start.`);
      lines = tailLines(fs.readFileSync(file, 'utf8'), n).map(redact);
    }
    log(`=== ${target}: ultime ${lines.length} righe (redatte) ===`);
    for (const l of lines) console.log(l);
  };
}

function cmdStatus() {
  return async () => {
    const state = readState();
    log('=== Stato stack E2E ===');
    log(`Venv del backend: backend/${VENV_NAME}${VENV_NAME === '.venv' ? ' (quello della demo: crea backend/.venv-e2e con npm run e2e:venv)' : ''}`);
    if (!state.backend && !state.frontend) {
      log('Nessun processo tracciato in .e2e/state.json.');
    }

    if (state.backend) {
      const pid = state.backend.pid;
      const alive = isProcessAlive(pid);
      const port = state.backend.port || E2E_BACKEND_PORT;
      const health = await httpGet(`http://127.0.0.1:${port}/health`, 2000);
      const ready = await httpGet(`http://127.0.0.1:${port}/ready`, 2000);
      log(`Backend (PID ${pid}, porta ${port}): ${alive ? 'vivo' : 'NON VIVO'} | /health: ${health.ok ? 'OK' : 'KO'} | /ready: ${ready.ok ? 'OK' : 'KO'} ${state.backend.external ? '(esterno)' : ''}`);
    }

    if (state.frontend) {
      const pid = state.frontend.pid;
      const alive = isProcessAlive(pid);
      const port = state.frontend.port || E2E_FRONTEND_PORT;
      const root = await httpGet(`http://127.0.0.1:${port}/`, 2000);
      log(`Frontend (PID ${pid}, porta ${port}): ${alive ? 'vivo' : 'NON VIVO'} | /: ${root.ok ? 'OK' : 'KO'} ${state.frontend.external ? '(esterno)' : ''}`);
    }

    const dbPort = findProcessOnPort(E2E_DB_PORT);
    log(`PostgreSQL (porta ${E2E_DB_PORT}): ${dbPort ? `occupata da ${dbPort.command} PID ${dbPort.pid}` : 'libera'}`);

    const ocr = await ocrHealth();
    log(`OCR (${OCR_SERVICE_URL}): /health: ${ocr.ok ? 'OK' : 'KO'}${ocr.ok ? '' : ' → npm run e2e:start (ensureOcr) o npm run e2e:logs -- ocr'}`);
    log(`Docker: ${isDockerRunning() ? 'attivo' : 'NON attivo'}`);
    log(`Log: ${path.relative(ROOT, LOG_DIR)}/ (leggere con npm run e2e:logs -- <backend|frontend|ocr>)`);
  };
}

function cmdStop() {
  return async () => {
    const state = readState();
    const results = [];

    // Solo i processi avviati dal lifecycle: quelli "esterni" non vengono mai terminati.
    for (const [name, label] of [['backend', 'Backend'], ['frontend', 'Frontend']]) {
      const entry = state[name];
      if (!entry) continue;
      if (entry.external) {
        results.push(`${name}: esterno (PID ${entry.pid}), NON terminato; usa e2e:adopt:${name}:confirm se è da gestire`);
        continue;
      }
      const ok = await killProcessGracefully(entry.pid, label);
      results.push(`${name}: ${ok ? 'fermo' : 'errore'}`);
      delete state[name];
    }

    state.stoppedAt = new Date().toISOString();
    writeState(state);

    log('=== Stack E2E fermato ===');
    results.forEach((s) => log(`  - ${s}`));
    log('Stato aggiornato in .e2e/state.json');
  };
}

function cmdRestartBackend(env) {
  return async () => {
    setupSignalHandlers();
    const state = readState();
    if (!state.backend) {
      die('Nessun backend tracciato in .e2e/state.json. Esegui prima e2e:start.');
    }
    if (state.backend.external) {
      log(`Il backend (PID ${state.backend.pid}) è esterno: non posso fermarlo né riavviarlo.`);
      log('Se desideri riavviarlo, fermalo manualmente ed riesegui e2e:start.');
      process.exit(0);
    }
    const ok = await killProcessGracefully(state.backend.pid, 'Backend');
    if (!ok) {
      die('Impossibile fermare il backend per il restart.');
    }
    delete state.backend;
    writeState(state);

    const result = await startBackend(env);
    state.backend = { pid: result.pid, external: !!result.external, port: E2E_BACKEND_PORT };
    state.restartedAt = new Date().toISOString();
    writeState(state);
    log(`Backend riavviato (PID ${result.pid}).`);
    process.exit(0);
  };
}

function cmdAdoptBackend(env) {
  return async () => {
    setupSignalHandlers();
    const state = readState();

    const backendOnPort = findProcessOnPort(E2E_BACKEND_PORT);
    if (!backendOnPort) {
      die(`Nessun processo in ascolto sulla porta ${E2E_BACKEND_PORT}. Esegui prima e2e:start.`);
    }

    // Se il backend è già tracciato e non esterno, non serve adottare.
    if (state.backend && !state.backend.external) {
      log(`Il backend (PID ${state.backend.pid}) è già tracciato dal lifecycle.`);
      process.exit(0);
    }

    // Se c'è un backend tracciato ma segnato esterno, segnala e chiede conferma.
    if (state.backend && state.backend.external) {
      log(`Il backend (PID ${state.backend.pid}, porta ${E2E_BACKEND_PORT}) è esterno.`);
      log('NON può essere terminato né riavviato senza autorizzazione esplicita.');
      log('Per adottarlo, esegui: npm run e2e:adopt:backend -- --confirm');
      process.exit(0);
    }

    // Se non c'è stato tracciato ma c'è un processo esterno sulla porta.
    log(`Backend esterno rilevato sulla porta ${E2E_BACKEND_PORT}:`);
    log(`  Comando: ${backendOnPort.command}`);
    log(`  PID: ${backendOnPort.pid}`);
    log(`  Nome: ${backendOnPort.name}`);
    log('');
    log('Per adottarlo e farlo diventare un processo figlio del lifecycle:');
    log('  npm run e2e:adopt:backend -- --confirm');
    log('');
    log('AVVISO: il backend esterno verrà terminato con SIGTERM e riavviato');
    log('come processo tracciato. Il frontend e il database NON verranno toccati.');
    process.exit(0);
  };
}

function cmdAdoptBackendConfirmed(env) {
  return async () => {
    setupSignalHandlers();
    const state = readState();

    const backendOnPort = findProcessOnPort(E2E_BACKEND_PORT);

    // Se c'è ancora un backend esterno sulla porta, termina-lo prima di adottare.
    if (backendOnPort) {
      const pid = Number(backendOnPort.pid);
      log(`Adozione backend esterno (PID ${pid}, porta ${E2E_BACKEND_PORT})...`);

      // Termina solo il backend esterno con SIGTERM (meccanismo tracciato, non shell kill).
      const ok = await killProcessGracefully(pid, 'Backend esterno', 8000);
      if (!ok) {
        die(`Impossibile terminare il backend esterno (PID ${pid}). Verrà necessario intervento manuale.`);
      }

      // Attendi che la porta si liberi.
      for (let i = 0; i < 20; i++) {
        const stillThere = findProcessOnPort(E2E_BACKEND_PORT);
        if (!stillThere) break;
        await new Promise((r) => setTimeout(r, 500));
      }

      const stillThere = findProcessOnPort(E2E_BACKEND_PORT);
      if (stillThere) {
        die(`La porta ${E2E_BACKEND_PORT} è ancora occupata da ${stillThere.command} PID ${stillThere.pid}.`);
      }

      log('Backend esterno terminato.');
    } else {
      log(`Porta ${E2E_BACKEND_PORT} libera, avvio diretto del backend tracciato.`);
    }

    // Riavvia il backend come processo figlio tracciato.
    const result = await startBackend(env);
    state.backend = { pid: result.pid, external: !!result.external, port: E2E_BACKEND_PORT };
    state.adoptedAt = new Date().toISOString();
    writeState(state);

    // Verifica salute.
    const health = await httpGet(`http://127.0.0.1:${E2E_BACKEND_PORT}/health`, 3000);
    const ready = await httpGet(`http://127.0.0.1:${E2E_BACKEND_PORT}/ready`, 3000);
    if (!health.ok) die(`Backend adottato ma /health non OK: status ${health.status}`);
    log(`Backend adottato con successo (nuovo PID ${result.pid}).`);
    log(`/health: ${health.ok ? 'OK' : 'KO'} | /ready: ${ready.ok ? 'OK' : 'KO'}`);
    process.exit(0);
  };
}

function cmdAdoptFrontend(env) {
  return async () => {
    setupSignalHandlers();
    const state = readState();

    const frontendOnPort = findProcessOnPort(E2E_FRONTEND_PORT);
    if (!frontendOnPort) {
      die(`Nessun processo in ascolto sulla porta ${E2E_FRONTEND_PORT}. Esegui prima e2e:start.`);
    }

    if (state.frontend && !state.frontend.external) {
      log(`Il frontend (PID ${state.frontend.pid}) è già tracciato dal lifecycle.`);
      process.exit(0);
    }

    if (state.frontend && state.frontend.external) {
      log(`Il frontend (PID ${state.frontend.pid}, porta ${E2E_FRONTEND_PORT}) è esterno.`);
      log('NON può essere terminato né riavviato senza autorizzazione esplicita.');
      log('Per adottarlo, esegui: npm run e2e:adopt:frontend -- --confirm');
      process.exit(0);
    }

    log(`Frontend esterno rilevato sulla porta ${E2E_FRONTEND_PORT}:`);
    log(`  Comando: ${frontendOnPort.command}`);
    log(`  PID: ${frontendOnPort.pid}`);
    log(`  Nome: ${frontendOnPort.name}`);
    log('');
    log('Per adottarlo e farlo diventare un processo figlio del lifecycle:');
    log('  npm run e2e:adopt:frontend -- --confirm');
    log('');
    log('AVVISO: il frontend esterno verrà terminato con SIGTERM e riavviato');
    log('come processo tracciato. Il backend e il database NON verranno toccati.');
    process.exit(0);
  };
}

function cmdAdoptFrontendConfirmed(env) {
  return async () => {
    setupSignalHandlers();
    const state = readState();

    const frontendOnPort = findProcessOnPort(E2E_FRONTEND_PORT);

    if (frontendOnPort) {
      const pid = Number(frontendOnPort.pid);
      log(`Adozione frontend esterno (PID ${pid}, porta ${E2E_FRONTEND_PORT})...`);

      const ok = await killProcessGracefully(pid, 'Frontend esterno', 8000);
      if (!ok) {
        die(`Impossibile terminare il frontend esterno (PID ${pid}). Verrà necessario intervento manuale.`);
      }

      for (let i = 0; i < 20; i++) {
        const stillThere = findProcessOnPort(E2E_FRONTEND_PORT);
        if (!stillThere) break;
        await new Promise((r) => setTimeout(r, 500));
      }

      const stillThere = findProcessOnPort(E2E_FRONTEND_PORT);
      if (stillThere) {
        die(`La porta ${E2E_FRONTEND_PORT} è ancora occupata da ${stillThere.command} PID ${stillThere.pid}.`);
      }

      log('Frontend esterno terminato.');
    } else {
      log(`Porta ${E2E_FRONTEND_PORT} libera, avvio diretto del frontend tracciato.`);
    }

    const result = await startFrontend(env);
    state.frontend = { pid: result.pid, external: !!result.external, port: E2E_FRONTEND_PORT };
    state.adoptedFrontendAt = new Date().toISOString();
    writeState(state);

    const root = await httpGet(`http://127.0.0.1:${E2E_FRONTEND_PORT}/`, 3000);
    if (!root.ok) die(`Frontend adottato ma / non OK: status ${root.status}`);
    log(`Frontend adottato con successo (nuovo PID ${result.pid}).`);
    log(`/status: ${root.ok ? 'OK' : 'KO'}`);
    process.exit(0);
  };
}

function cmdRestartFrontend(env) {
  return async () => {
    setupSignalHandlers();
    const state = readState();
    if (!state.frontend) {
      die('Nessun frontend tracciato in .e2e/state.json. Esegui prima e2e:start.');
    }
    if (state.frontend.external) {
      log(`Il frontend (PID ${state.frontend.pid}) è esterno: non posso fermarlo né riavviarlo.`);
      process.exit(0);
    }
    const ok = await killProcessGracefully(state.frontend.pid, 'Frontend');
    if (!ok) {
      die('Impossibile fermare il frontend per il restart.');
    }
    delete state.frontend;
    writeState(state);

    const result = await startFrontend(env);
    state.frontend = { pid: result.pid, external: !!result.external, port: E2E_FRONTEND_PORT };
    state.restartedAt = new Date().toISOString();
    writeState(state);
    log(`Frontend riavviato (PID ${result.pid}).`);
    process.exit(0);
  };
}

function cmdRestart(env) {
  return async () => {
    setupSignalHandlers();
    const state = readState();
    if (state.frontend && !state.frontend.external) {
      await killProcessGracefully(state.frontend.pid, 'Frontend');
    }
    if (state.backend && !state.backend.external) {
      await killProcessGracefully(state.backend.pid, 'Backend');
    }
    const b = await startBackend(env);
    const f = await startFrontend(env);
    state.backend = { pid: b.pid, external: !!b.external, port: E2E_BACKEND_PORT };
    state.frontend = { pid: f.pid, external: !!f.external, port: E2E_FRONTEND_PORT };
    state.restartedAt = new Date().toISOString();
    writeState(state);
    log('Stack E2E completamente riavviato.');
    process.exit(0);
  };
}

function cmdTest() {
  return async () => {
    setupSignalHandlers();
    await bringUp();

    const health = await httpGet(`http://127.0.0.1:${E2E_BACKEND_PORT}/health`, 3000);
    const ready = await httpGet(`http://127.0.0.1:${E2E_BACKEND_PORT}/ready`, 3000);
    const root = await httpGet(`http://127.0.0.1:${E2E_FRONTEND_PORT}/`, 3000);

    if (!health.ok) die(`Backend /health non OK: status ${health.status}`);
    if (!ready.ok) log(`Attenzione: /ready non OK: status ${ready.status}`);
    if (!root.ok) die(`Frontend / non OK: status ${root.status}`);

    log('Salute stack verificata. Eseguo Playwright (chromium-e2e e viewport mobile, config dedicata)...');

    let testResult;
    try {
      // playwright.e2e.config.ts: nessun webServer, nessuna porta demo (5173).
      execSync(
        `npx playwright test --config playwright.e2e.config.ts`,
        {
          cwd: ROOT,
          stdio: 'inherit',
          env: { ...process.env, E2E_EXTERNAL_STACK: '1' },
        }
      );
      testResult = 'passed';
    } catch (err) {
      testResult = 'failed';
      log(`Playwright fallito (codice ${err.status}).`);
    }

    // Lo stack rimane attivo per ispezione.

    if (testResult === 'failed') {
      die('Playwright E2E fallito. Vedi i log sopra per la diagnosi.');
    }

    log('=== Playwright E2E completato con successo ===');
    process.exit(0);
  };
}

/**
 * Ricrea un database nel container PostgreSQL E2E (dropdb --if-exists --force + createdb).
 * Il nome è già passato dalle guardie del chiamante. Nessun segreto nei comandi.
 */
function recreateDatabase(dbUser, dbName) {
  for (const args of recreateDbCommands(CONTAINER_NAME, dbUser, dbName)) {
    const r = spawnSync('docker', args, { encoding: 'utf8' });
    if (r.status !== 0) {
      die(`docker ${args.slice(2, 3).join(' ')} ${dbName} fallito: ${(r.stderr || '').trim() || `codice ${r.status}`}`);
    }
  }
}

/**
 * Esegue pytest su un database dedicato, inventory_test (PR-8, audit A04), nello stesso
 * PostgreSQL E2E (porta 55433). Il DB viene ricreato vuoto a ogni esecuzione; lo schema lo
 * crea conftest con Alembic e ogni test parte da tabelle svuotate. Non serve il backend
 * avviato e il DB inventory_e2e (backend 8010, Playwright) non viene mai toccato.
 * Non stampa mai segreti. Accetta argomenti pass-through per pytest.
 */
function cmdTestBackend(env, testArgs = []) {
  return async () => {
    setupSignalHandlers();
    if (!env) die('.env.e2e non trovato. Esegui prima: npm run e2e:env:up');
    const dbHost = env.E2E_DB_HOST || '127.0.0.1';
    const dbPort = env.E2E_DB_PORT || E2E_DB_PORT;
    const dbUser = env.E2E_DB_USER || 'postgres';
    const dbPassword = env.E2E_DB_PASSWORD;
    if (!dbPassword) die('.env.e2e manca E2E_DB_PASSWORD.');
    if (String(dbPort) !== String(E2E_DB_PORT)) {
      die(`Guardia DB di test: inventory_test vive solo sul PostgreSQL E2E (porta ${E2E_DB_PORT}), configurata ${dbPort}.`);
    }

    await ensurePostgres();
    const dbName = assertTestDbName(TEST_DB_NAME);
    log(`Ricreo il database di test ${dbName} (PostgreSQL ${E2E_DB_PORT}); inventory_e2e non viene toccato.`);
    recreateDatabase(dbUser, dbName);

    const databaseUrl = `postgresql+asyncpg://${dbUser}:${dbPassword}@${dbHost}:${dbPort}/${dbName}`;
    const pytestArgs = testArgs.length > 0 ? testArgs.join(' ') : '';
    try {
      execSync(`cd backend && ${VENV_NAME}/bin/pytest -q ${pytestArgs}`, {
        cwd: ROOT,
        stdio: 'inherit',
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          ENVIRONMENT: 'test',
          COOKIE_SECURE: 'false',
        },
      });
    } catch (err) {
      die(`pytest backend fallito (codice ${err.status}).`);
    }

    log('=== Suite backend completata (DB inventory_test) ===');
    process.exit(0);
  };
}

/**
 * Ricrea il DB E2E inventory_e2e da zero (PR-8, audit A08): dropdb + createdb, migrazioni
 * Alembic e seed deterministico (solo l'utente admin E2E di .env.e2e; i dati di prova li
 * crea ogni spec). Distruttivo: tutti i dati E2E vanno persi.
 * Guardie, in quest'ordine: conferma --yes-reset-e2e, database inventory_e2e, porta 55433,
 * stack fermo (nessun backend/frontend tracciato vivo, porta 8010 libera).
 */
function cmdDbReset(env, args = []) {
  return async () => {
    setupSignalHandlers();
    let target;
    try {
      target = assertResetTarget({
        args,
        dbName: env?.E2E_DB_NAME || 'inventory_e2e',
        dbPort: env?.E2E_DB_PORT || E2E_DB_PORT,
      });
    } catch (err) {
      die(err.message);
    }
    if (!env) die('.env.e2e non trovato. Esegui prima: npm run e2e:env:up');
    const dbHost = env.E2E_DB_HOST || '127.0.0.1';
    const dbUser = env.E2E_DB_USER || 'postgres';
    const dbPassword = env.E2E_DB_PASSWORD;
    const jwtSecret = env.E2E_JWT_SECRET;
    const adminEmail = env.E2E_ADMIN_EMAIL;
    const adminPassword = env.E2E_ADMIN_PASSWORD;
    if (!dbPassword || !jwtSecret || !adminEmail || !adminPassword) {
      die('.env.e2e manca E2E_DB_PASSWORD, E2E_JWT_SECRET, E2E_ADMIN_EMAIL o E2E_ADMIN_PASSWORD.');
    }

    const state = readState();
    for (const key of ['backend', 'frontend']) {
      if (state[key]?.pid && isProcessAlive(state[key].pid)) {
        die(`Stack E2E acceso (${key} PID ${state[key].pid}): ferma prima con npm run e2e:stop.`);
      }
    }
    const onBackendPort = findProcessOnPort(E2E_BACKEND_PORT);
    if (onBackendPort) {
      die(`Porta ${E2E_BACKEND_PORT} occupata (${onBackendPort.command} PID ${onBackendPort.pid}): il backend E2E tiene connessioni aperte sul DB. Fermalo prima del reset.`);
    }

    await ensurePostgres();
    log(`Reset di ${target.dbName} sulla porta ${target.dbPort}: cancello e ricreo il database...`);
    recreateDatabase(dbUser, target.dbName);

    const databaseUrl = `postgresql+asyncpg://${dbUser}:${dbPassword}@${dbHost}:${target.dbPort}/${target.dbName}`;
    const childEnv = { ...process.env, DATABASE_URL: databaseUrl, JWT_SECRET: jwtSecret, ENVIRONMENT: 'test' };
    log('Migrazioni Alembic...');
    try {
      execSync(`cd ${BACKEND_DIR} && ${VENV_NAME}/bin/alembic upgrade head`, { env: childEnv, stdio: 'inherit' });
    } catch (err) {
      die(`Migrazioni Alembic fallite: ${err.message}`);
    }

    // Seed deterministico: solo l'utente admin E2E. Credenziali via variabili d'ambiente
    // del processo figlio, mai nella riga di comando né su file.
    log(`Seed: utente admin E2E ${adminEmail}...`);
    const seed = [
      'import asyncio, os',
      'from app.database import AsyncSessionLocal',
      'from app.models import User, RoleEnum',
      'from app.auth.security import hash_password',
      'async def main():',
      '    async with AsyncSessionLocal() as db:',
      '        email = os.environ["E2E_SEED_EMAIL"]',
      '        db.add(User(username=email, email=email, password_hash=hash_password(os.environ["E2E_SEED_PASSWORD"]), role=RoleEnum.ADMIN, is_active=True))',
      '        await db.commit()',
      'asyncio.run(main())',
    ].join('\n');
    const r = spawnSync(path.join(BACKEND_DIR, VENV_NAME, 'bin', 'python'), ['-c', seed], {
      cwd: BACKEND_DIR,
      env: { ...childEnv, E2E_SEED_EMAIL: adminEmail, E2E_SEED_PASSWORD: adminPassword },
      encoding: 'utf8',
    });
    if (r.status !== 0) die(`Seed fallito (codice ${r.status}). Diagnosi: rieseguire dopo e2e:env:up.`);

    log(`=== ${target.dbName} ricreato: schema alla head Alembic, utente admin E2E presente. Avvia lo stack con npm run e2e:start ===`);
    process.exit(0);
  };
}

/**
 * Applica le migrazioni Alembic al solo DB E2E (PostgreSQL 55433, database inventory_e2e).
 * Guardia obbligatoria: rifiuta se la porta DB non è 55433 o il nome DB non è inventory_e2e.
 * Riusa la costruzione di DATABASE_URL/JWT_SECRET del lifecycle.
 * Non stampa mai env, URL o password.
 */
function cmdMigrateBackend(env) {
  return async () => {
    setupSignalHandlers();

    const dbPort = env.E2E_DB_PORT || E2E_DB_PORT;
    const dbName = env.E2E_DB_NAME || 'inventory_e2e';

    if (Number(dbPort) !== E2E_DB_PORT) {
      die(`Porta DB non autorizzata per migrate: ${dbPort} (attesa ${E2E_DB_PORT}).`);
    }
    if (dbName !== 'inventory_e2e') {
      die(`Database non autorizzato per migrate: ${dbName} (atteso inventory_e2e).`);
    }

    const dbHost = env.E2E_DB_HOST || '127.0.0.1';
    const dbUser = env.E2E_DB_USER || 'postgres';
    const dbPassword = env.E2E_DB_PASSWORD;
    const jwtSecret = env.E2E_JWT_SECRET;

    if (!dbPassword || !jwtSecret) {
      die('.env.e2e manca E2E_DB_PASSWORD o E2E_JWT_SECRET.');
    }

    const databaseUrl = `postgresql+asyncpg://${dbUser}:${dbPassword}@${dbHost}:${dbPort}/${dbName}`;

    const backendDir = path.join(ROOT, 'backend');
    const alembicEnv = {
      ...process.env,
      DATABASE_URL: databaseUrl,
      JWT_SECRET: jwtSecret,
    };

    function runAlembic(args) {
      execSync(`cd ${backendDir} && ${VENV_NAME}/bin/alembic ${args}`, {
        cwd: ROOT,
        stdio: 'inherit',
        env: alembicEnv,
      });
    }

    log('Revisione corrente (prima):');
    runAlembic('current');

    log('Applicazione migrazioni (alembic upgrade head)...');
    runAlembic('upgrade head');

    log('Revisione corrente (dopo):');
    runAlembic('current');

    log('=== Migrazione DB E2E completata ===');
    process.exit(0);
  };
}

/**
 * Controllo dati in sola lettura sul DB E2E (PR-9, audit D08): esegue
 * `python -m app.cli check-data` su inventory_e2e (porta 55433). Solo SELECT in una
 * transazione READ ONLY: conteggi e id di esempio delle righe che violerebbero i vincoli
 * della migrazione 012. Nessuna modifica ai dati. Exit 0 se pulito, 1 se ci sono violazioni.
 * Non stampa mai env, URL o password (solo il nome del database).
 */
function cmdDbCheck(env) {
  return async () => {
    setupSignalHandlers();
    if (!env) die('File di ambiente E2E non trovato. Esegui prima: npm run e2e:env:up');
    const dbPort = env.E2E_DB_PORT || E2E_DB_PORT;
    const dbName = env.E2E_DB_NAME || 'inventory_e2e';
    if (Number(dbPort) !== E2E_DB_PORT) die(`Porta DB non autorizzata per db:check: ${dbPort} (attesa ${E2E_DB_PORT}).`);
    if (dbName !== 'inventory_e2e') die(`Database non autorizzato per db:check: ${dbName} (atteso inventory_e2e).`);
    const dbHost = env.E2E_DB_HOST || '127.0.0.1';
    const dbUser = env.E2E_DB_USER || 'postgres';
    const dbPassword = env.E2E_DB_PASSWORD;
    const jwtSecret = env.E2E_JWT_SECRET;
    if (!dbPassword || !jwtSecret) die('Ambiente E2E incompleto: mancano E2E_DB_PASSWORD o E2E_JWT_SECRET.');

    await ensurePostgres();
    const databaseUrl = `postgresql+asyncpg://${dbUser}:${dbPassword}@${dbHost}:${dbPort}/${dbName}`;
    const r = spawnSync(path.join(BACKEND_DIR, VENV_NAME, 'bin', 'python'), ['-m', 'app.cli', 'check-data'], {
      cwd: BACKEND_DIR,
      env: { ...process.env, DATABASE_URL: databaseUrl, JWT_SECRET: jwtSecret, ENVIRONMENT: 'test' },
      stdio: 'inherit',
    });
    process.exit(r.status === null ? 2 : r.status);
  };
}

/**
 * Esegue un comando mostrando l'output (redatto, riga per riga) e salvandolo in
 * tmp/e2e-logs/verify-<id>.txt. Restituisce { code, output }.
 */
function runVerifyStep(id, cmd, args, redact) {
  return new Promise((resolve) => {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const out = fs.openSync(path.join(LOG_DIR, `verify-${id}.txt`), 'w');
    const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, FORCE_COLOR: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const pending = { stdout: '', stderr: '' };
    const flush = (key, final = false) => {
      const parts = pending[key].split('\n');
      pending[key] = final ? '' : parts.pop();
      for (const line of final ? parts.filter((l) => l !== '') : parts) {
        const clean = redact(line);
        output += clean + '\n';
        fs.writeSync(out, clean + '\n');
        (key === 'stdout' ? process.stdout : process.stderr).write(clean + '\n');
      }
    };
    child.stdout.on('data', (d) => { pending.stdout += d.toString(); flush('stdout'); });
    child.stderr.on('data', (d) => { pending.stderr += d.toString(); flush('stderr'); });
    child.on('close', (code) => {
      flush('stdout', true);
      flush('stderr', true);
      fs.closeSync(out);
      resolve({ code: code ?? 1, output });
    });
  });
}

// eslint-disable-next-line no-control-regex
const stripAnsi = (s) => s.replace(/\u001b\[[0-9;]*m/g, '');

function lastMatch(text, re) {
  const all = [...stripAnsi(text).matchAll(re)];
  return all.length ? all[all.length - 1] : null;
}

/**
 * Verifica completa: frontend, script, stack E2E, pytest, Playwright chromium-e2e.
 * Tutti i passi girano; se lo stack non sale, pytest e Playwright risultano SKIP.
 * Exit code 0 solo se ogni passo è PASS.
 */
function cmdVerify() {
  return async () => {
    const redact = createRedactor(secretsFromEnv(readEnvFile() || {}));
    const node = process.execPath;
    const self = path.join(ROOT, 'scripts', 'e2e-lifecycle.mjs');
    const steps = [
      { id: 'typecheck', label: 'tsc --noEmit', cmd: 'npx', args: ['tsc', '--noEmit'] },
      {
        id: 'vitest', label: 'vitest', cmd: 'npx', args: ['vitest', 'run'],
        summary: (o) => { const m = lastMatch(o, /Tests\s+(\d+ passed[^\n]*)/g); return m ? m[1].trim() : ''; },
      },
      { id: 'build', label: 'vite build', cmd: 'npm', args: ['run', 'build'] },
      { id: 'verify-pwa', label: 'verify:pwa', cmd: 'npm', args: ['run', 'verify:pwa'] },
      {
        id: 'scripts', label: 'test script (node:test)', cmd: 'npm', args: ['run', 'test:scripts'],
        summary: (o) => { const m = lastMatch(o, /ℹ pass (\d+)/g); return m ? `${m[1]} passed` : ''; },
      },
      { id: 'stack', label: 'stack E2E (e2e:up)', cmd: node, args: [self, 'up'], gate: true },
      {
        id: 'pytest', label: 'pytest backend (inventory_test)', cmd: node, args: [self, 'test:backend'], needsStack: true,
        summary: (o) => { const m = lastMatch(o, /=+ ([^=\n]*\d+ (?:passed|failed)[^=\n]*) =+/g); return m ? m[1].trim() : ''; },
      },
      {
        id: 'playwright', label: 'Playwright e2e (desktop+mobile)', cmd: 'npx',
        args: ['playwright', 'test', '--config', 'playwright.e2e.config.ts', '--reporter=list'], needsStack: true,
        summary: (o) => {
          const p = lastMatch(o, /^\s*(\d+) passed/gm);
          const f = lastMatch(o, /^\s*(\d+) failed/gm);
          return [p && `${p[1]} passed`, f && `${f[1]} failed`].filter(Boolean).join(', ');
        },
      },
    ];

    const results = [];
    let stackOk = true;
    for (const step of steps) {
      if (step.needsStack && !stackOk) {
        results.push({ ...step, status: 'SKIP', secs: 0, detail: 'stack non disponibile' });
        continue;
      }
      log(`>>> ${step.label}`);
      const t0 = Date.now();
      const { code, output } = await runVerifyStep(step.id, step.cmd, step.args, redact);
      const secs = (Date.now() - t0) / 1000;
      const status = code === 0 ? 'PASS' : 'FAIL';
      if (step.gate && code !== 0) stackOk = false;
      results.push({ ...step, status, secs, detail: step.summary ? step.summary(output) : '' });
    }

    const w = Math.max(...results.map((r) => r.label.length));
    console.log('');
    log('=== e2e:verify: riepilogo ===');
    console.log(`${'Passo'.padEnd(w)} | Esito | Durata  | Dettaglio`);
    console.log(`${'-'.repeat(w)}-|-------|---------|----------`);
    for (const r of results) {
      console.log(`${r.label.padEnd(w)} | ${r.status.padEnd(5)} | ${`${r.secs.toFixed(1)}s`.padStart(7)} | ${r.detail}`);
    }
    const total = results.reduce((a, r) => a + r.secs, 0);
    const ok = results.every((r) => r.status === 'PASS');
    console.log('');
    log(`Totale ${total.toFixed(1)}s. Esito: ${ok ? 'PASS' : 'FAIL'}. Output dei passi: ${path.relative(ROOT, LOG_DIR)}/verify-<passo>.txt`);
    process.exit(ok ? 0 : 1);
  };
}

const command = process.argv[2];
const env = readEnvFile();

switch (command) {
  case 'start':
    cmdStart()().catch((err) => die(err.message || String(err)));
    break;
  case 'status':
    cmdStatus()().catch((err) => die(err.message || String(err)));
    break;
  case 'stop':
    cmdStop()().catch((err) => die(err.message || String(err)));
    break;
  case 'restart:backend':
    cmdRestartBackend(env)().catch((err) => die(err.message || String(err)));
    break;
  case 'restart:frontend':
    cmdRestartFrontend(env)().catch((err) => die(err.message || String(err)));
    break;
  case 'adopt:backend':
    cmdAdoptBackend(env)().catch((err) => die(err.message || String(err)));
    break;
  case 'adopt:backend:confirm':
    cmdAdoptBackendConfirmed(env)().catch((err) => die(err.message || String(err)));
    break;
  case 'adopt:frontend':
    cmdAdoptFrontend(env)().catch((err) => die(err.message || String(err)));
    break;
  case 'adopt:frontend:confirm':
    cmdAdoptFrontendConfirmed(env)().catch((err) => die(err.message || String(err)));
    break;
  case 'restart':
    cmdRestart(env)().catch((err) => die(err.message || String(err)));
    break;
  case 'test':
    cmdTest()().catch((err) => die(err.message || String(err)));
    break;
  case 'test:backend':
    cmdTestBackend(env, process.argv.slice(3))().catch((err) => die(err.message || String(err)));
    break;
  case 'db:reset':
    cmdDbReset(env, process.argv.slice(3))().catch((err) => die(err.message || String(err)));
    break;
  case 'db:check':
    cmdDbCheck(env)().catch((err) => die(err.message || String(err)));
    break;
  case 'migrate':
    cmdMigrateBackend(env)().catch((err) => die(err.message || String(err)));
    break;
  case 'backend:foreground':
    cmdBackendForeground(env)().catch((err) => die(err.message || String(err)));
    break;
  case 'up':
    cmdUp()().catch((err) => die(err.message || String(err)));
    break;
  case 'logs':
    cmdLogs(process.argv.slice(3))().catch((err) => die(err.message || String(err)));
    break;
  case 'verify':
    cmdVerify()().catch((err) => die(err.message || String(err)));
    break;
  default:
    console.log('Uso: node scripts/e2e-lifecycle.mjs <up|start|status|stop|restart|restart:backend|restart:frontend|adopt:backend|adopt:backend:confirm|adopt:frontend|adopt:frontend:confirm|test|test:backend [pytest args...]|db:reset --yes-reset-e2e|db:check|migrate|backend:foreground|logs <backend|frontend|ocr> [-n N]|verify>');
    process.exit(1);
}