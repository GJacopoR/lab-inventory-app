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
 */

import { spawn, execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import http from 'http';

const ROOT = process.cwd();
const BACKEND_DIR = path.join(ROOT, 'backend');
const STATE_DIR = path.join(ROOT, '.e2e');
const STATE_PATH = path.join(STATE_DIR, 'state.json');
const ENV_PATH = path.join(ROOT, '.env.e2e');

const E2E_DB_PORT = 55433;
const E2E_BACKEND_PORT = 8010;
const E2E_FRONTEND_PORT = 5174;
const CONTAINER_NAME = 'inventory-e2e-postgres';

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
      `cd ${BACKEND_DIR} && .venv/bin/alembic upgrade head`,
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

  const databaseUrl = `postgresql+asyncpg://${dbUser}:${dbPassword}@${dbHost}:${dbPort}/${dbName}`;
  return {
    ...process.env,
    DATABASE_URL: databaseUrl,
    JWT_SECRET: jwtSecret,
    APP_HOST: '127.0.0.1',
    APP_PORT: String(port),
    ENVIRONMENT: 'test',
    CORS_ORIGINS: JSON.stringify([`http://localhost:${E2E_FRONTEND_PORT}`]),
    OCR_SERVICE_URL: process.env.E2E_OCR_SERVICE_URL ?? 'http://127.0.0.1:8008',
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
      '.venv/bin/uvicorn',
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

async function startBackend(env) {
  // Log del backend su file (troncato a ogni start) per diagnostica E2E.
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const logPath = path.join(STATE_DIR, 'backend.log');
  const logStream = fs.createWriteStream(logPath, { flags: 'w' });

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
  const backend = spawn(
    '.venv/bin/uvicorn',
    ['app.main:app', '--host', '127.0.0.1', '--port', String(E2E_BACKEND_PORT)],
    {
      cwd: BACKEND_DIR,
      env: buildBackendSpawnEnv(env, E2E_BACKEND_PORT),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    }
  );

  trackedHandles.push(backend);

  backend.stdout?.on('data', (d) => {
    const t = d.toString().trim();
    if (t) {
      log(`[backend] ${t}`);
      logStream.write(t + '\n');
    }
  });
  backend.stderr?.on('data', (d) => {
    const t = d.toString().trim();
    if (t) {
      console.error(`[backend ERR] ${t}`);
      logStream.write(t + '\n');
    }
  });

  log(`Attesa readiness backend (health check su porta ${E2E_BACKEND_PORT})...`);
  try {
    await waitForHttp(E2E_BACKEND_PORT, '/health', 40, 1000);
  } catch (err) {
    backend.kill('SIGTERM');
    die(`Backend non pronto: ${err.message}`);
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
      detached: true,
    }
  );

  trackedHandles.push(frontend);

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
    await waitForHttp(E2E_FRONTEND_PORT, '/', 40, 1000);
  } catch (err) {
    frontend.kill('SIGTERM');
    die(`Frontend non pronto: ${err.message}`);
  }

  log('Frontend pronto.');
  return { pid: frontend.pid, external: false, handle: frontend };
}

function cmdStart() {
  return async () => {
    setupSignalHandlers();
    const env = readEnvFile();
    if (!env) {
      die('.env.e2e non trovato. Esegui prima: npm run e2e:env:up');
    }

    await ensurePostgres();
    await ensureMigrations(env);
    const backendResult = await startBackend(env);
    const frontendResult = await startFrontend(env);

    const state = {
      backend: { pid: backendResult.pid, external: !!backendResult.external, port: E2E_BACKEND_PORT },
      frontend: { pid: frontendResult.pid, external: !!frontendResult.external, port: E2E_FRONTEND_PORT },
      startedAt: new Date().toISOString(),
      ports: { db: E2E_DB_PORT, backend: E2E_BACKEND_PORT, frontend: E2E_FRONTEND_PORT },
    };
    writeState(state);

    log('');
    log('=== Stack E2E avviato ===');
    log(`PostgreSQL: 127.0.0.1:${E2E_DB_PORT}`);
    log(`Backend:    http://127.0.0.1:${E2E_BACKEND_PORT} (PID ${backendResult.pid}${backendResult.external ? ' (esterno)' : ''})`);
    log(`Frontend:   http://127.0.0.1:${E2E_FRONTEND_PORT} (PID ${frontendResult.pid}${frontendResult.external ? ' (esterno)' : ''})`);
    log('Stato salvato in .e2e/state.json (nessun segreto).');
    log('');
    // Non blocchiamo: i processi figli continuano in esecuzione. La terminazione
    // è gestita da e2e:stop (che legge i PID da .e2e/state.json).
    process.exit(0);
  };
}

function cmdStatus() {
  return async () => {
    const state = readState();
    log('=== Stato stack E2E ===');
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
  };
}

function cmdStop() {
  return async () => {
    const state = readState();
    const results = [];

    if (state.backend) {
      const ok = await killProcessGracefully(state.backend.pid, 'Backend');
      results.push(`backend: ${ok ? 'fermo' : 'errore'}`);
      delete state.backend;
    }

    if (state.frontend) {
      const ok = await killProcessGracefully(state.frontend.pid, 'Frontend');
      results.push(`frontend: ${ok ? 'fermo' : 'errore'}`);
      delete state.frontend;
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
    const env = readEnvFile();
    if (!env) {
      die('.env.e2e non trovato. Esegui prima: npm run e2e:env:up');
    }

    await ensurePostgres();
    await ensureMigrations(env);
    const backendResult = await startBackend(env);
    const frontendResult = await startFrontend(env);

    const health = await httpGet(`http://127.0.0.1:${E2E_BACKEND_PORT}/health`, 3000);
    const ready = await httpGet(`http://127.0.0.1:${E2E_BACKEND_PORT}/ready`, 3000);
    const root = await httpGet(`http://127.0.0.1:${E2E_FRONTEND_PORT}/`, 3000);

    if (!health.ok) die(`Backend /health non OK: status ${health.status}`);
    if (!ready.ok) log(`Attenzione: /ready non OK: status ${ready.status}`);
    if (!root.ok) die(`Frontend / non OK: status ${root.status}`);

    log('Salute stack verificata. Eseguo Playwright (progetto chromium-e2e, config dedicata)...');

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
 * Esegue la suite backend pytest contro il DB E2E già up.
 * Riusa DATABASE_URL e JWT_SECRET da .env.e2e (stessa logica di startBackend).
 * Non stampa mai segreti. Accetta argomenti pass-through per pytest.
 */
function cmdTestBackend(env, testArgs = []) {
  return async () => {
    setupSignalHandlers();
    const state = readState();
    if (!state.backend) {
      die('Nessun backend tracciato in .e2e/state.json. Esegui prima e2e:start.');
    }

    const port = state.backend.port || E2E_BACKEND_PORT;
    const health = await httpGet(`http://127.0.0.1:${port}/health`, 3000);
    if (!health.ok) {
      die(`Backend /health non OK su porta ${port}: status ${health.status}`);
    }

    const dbHost = env.E2E_DB_HOST || '127.0.0.1';
    const dbPort = env.E2E_DB_PORT || E2E_DB_PORT;
    const dbUser = env.E2E_DB_USER || 'postgres';
    const dbPassword = env.E2E_DB_PASSWORD;
    const dbName = env.E2E_DB_NAME || 'inventory_e2e';
    const jwtSecret = env.E2E_JWT_SECRET;

    if (!dbPassword || !jwtSecret) {
      die('.env.e2e manca E2E_DB_PASSWORD o E2E_JWT_SECRET.');
    }

    const databaseUrl = `postgresql+asyncpg://${dbUser}:${dbPassword}@${dbHost}:${dbPort}/${dbName}`;

    const pytestArgs = testArgs.length > 0 ? testArgs.join(' ') : '';
    const cmd = `cd backend && .venv/bin/pytest -q ${pytestArgs}`;

    try {
      execSync(cmd, {
        cwd: ROOT,
        stdio: 'inherit',
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          JWT_SECRET: jwtSecret,
          E2E_TEST_DB: '1',
          ENVIRONMENT: 'test',
          COOKIE_SECURE: 'false',
        },
      });
    } catch (err) {
      die(`pytest backend fallito (codice ${err.status}).`);
    }

    log('=== Suite backend E2E completata ===');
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
      execSync(`cd ${backendDir} && .venv/bin/alembic ${args}`, {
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
  case 'migrate':
    cmdMigrateBackend(env)().catch((err) => die(err.message || String(err)));
    break;
  case 'backend:foreground':
    cmdBackendForeground(env)().catch((err) => die(err.message || String(err)));
    break;
  default:
    console.log('Uso: node scripts/e2e-lifecycle.mjs <start|status|stop|restart|restart:backend|restart:frontend|adopt:backend|adopt:backend:confirm|adopt:frontend|adopt:frontend:confirm|test|test:backend [pytest args...]|backend:foreground>');
    process.exit(1);
}