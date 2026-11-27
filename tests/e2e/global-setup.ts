/**
 * Global setup for Playwright E2E auth tests.
 * Starts a PostgreSQL container (or uses external PostgreSQL via TEST_DATABASE_URL/DATABASE_URL),
 * runs migrations, creates test users, and starts the backend server on port 8009.
 */

import { FullConfig } from '@playwright/test';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { execSync, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { Client } from 'pg';

let postgresContainer: StartedPostgreSqlContainer | null = null;
let backendProcess: ReturnType<typeof spawn> | null = null;
let usingExternalDb = false;
let externalDbName: string | null = null;
const TEST_BACKEND_PORT = 8009;

// Stack E2E isolato già avviato esternamente (M1B-INFRA-E2E-1):
// PostgreSQL 55433 + backend 8010 + frontend 5174 gestiti da e2e-setup/e2e-serve.
const E2E_EXTERNAL_STACK = process.env.E2E_EXTERNAL_STACK === '1';
const E2E_BACKEND_PORT = 8010;
const E2E_FRONTEND_PORT = 5174;

async function httpGet(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => resolve(res.statusCode === 200));
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForHttp(port: number, path: string, retries = 30): Promise<boolean> {
  const hosts = ['http://127.0.0.1', 'http://localhost'];
  while (retries > 0) {
    for (const host of hosts) {
      if (await httpGet(`${host}:${port}${path}`)) return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    retries--;
  }
  return false;
}

async function globalSetup(config: FullConfig) {
  console.log('[Global Setup] Starting test environment...');

  // Modalità stack E2E esterno già avviato: verifica solo che sia pronto.
  if (E2E_EXTERNAL_STACK) {
    console.log('[Global Setup] Modalità stack E2E esterno (E2E_EXTERNAL_STACK=1).');
    console.log(`[Global Setup] Verifica backend su porta ${E2E_BACKEND_PORT}...`);
    const backendReady = await waitForHttp(E2E_BACKEND_PORT, '/health');
    if (!backendReady) {
      throw new Error(
        `Backend E2E su porta ${E2E_BACKEND_PORT} non raggiungibile. Avvia prima: npm run e2e:serve`
      );
    }
    console.log(`[Global Setup] Verifica frontend su porta ${E2E_FRONTEND_PORT}...`);
    const frontendReady = await waitForHttp(E2E_FRONTEND_PORT, '/');
    if (!frontendReady) {
      throw new Error(
        `Frontend E2E su porta ${E2E_FRONTEND_PORT} non raggiungibile. Avvia prima: npm run e2e:serve`
      );
    }
    console.log('[Global Setup] Stack E2E esterno pronto!');
    return;
  }

  // Check for external PostgreSQL via environment variables
  const externalDbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  let dbUrl: string;

  if (externalDbUrl) {
    // Use external PostgreSQL
    console.log('[Global Setup] Using external PostgreSQL from environment...');
    usingExternalDb = true;

    // Convert to asyncpg format if needed
    dbUrl = externalDbUrl
      .replace('postgresql://', 'postgresql+asyncpg://')
      .replace('postgres://', 'postgresql+asyncpg://');

    // Create an isolated test database on the external server
    // Extract connection details from URL
    const url = new URL(externalDbUrl.replace('postgresql+asyncpg://', 'postgresql://'));
    const adminUrl = `postgresql://${url.username}:${url.password}@${url.hostname}:${url.port}/postgres`;

    // Generate unique test database name
    externalDbName = `test_auth_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    console.log(`[Global Setup] Creating isolated test database: ${externalDbName}`);
    const adminClient = new Client({ connectionString: adminUrl });
    try {
      await adminClient.connect();
      await adminClient.query(`CREATE DATABASE "${externalDbName}"`);
      console.log('[Global Setup] Test database created');
    } catch (error) {
      console.error('[Global Setup] Failed to create test database:', error);
      await adminClient.end();
      throw error;
    }
    await adminClient.end();

    // Update dbUrl to point to the new test database
    const testUrl = new URL(externalDbUrl.replace('postgresql+asyncpg://', 'postgresql://'));
    testUrl.pathname = `/${externalDbName}`;
    dbUrl = testUrl.toString().replace('postgresql://', 'postgresql+asyncpg://');
    console.log(`[Global Setup] Using test database: ${dbUrl}`);
  } else {
    // Start PostgreSQL container (fallback)
    console.log('[Global Setup] Starting PostgreSQL container...');
    postgresContainer = await new PostgreSqlContainer('postgres:16-alpine')
      .withStartupTimeout(180000)
      .start();
    // Get connection URL and convert to asyncpg format
    const rawUrl = postgresContainer.getConnectionUri();
    // postgresql://user:pass@host:port/db -> postgresql+asyncpg://user:pass@host:port/db
    dbUrl = rawUrl.replace('postgresql://', 'postgresql+asyncpg://').replace('postgres://', 'postgresql+asyncpg://');
    console.log(`[Global Setup] PostgreSQL started at: ${dbUrl}`);
  }

  // Write backend .env.test file
  const backendDir = path.join(__dirname, '../../backend');
  const envTestPath = path.join(backendDir, '.env.test');

  const jwtSecret = 'test-secret-key-for-testing-only-32chars';
  const envContent = `
DATABASE_URL=${dbUrl}
JWT_SECRET=${jwtSecret}
JWT_ALGORITHM=HS256
ACCESS_TOKEN_EXPIRE_MINUTES=15
REFRESH_TOKEN_EXPIRE_DAYS=7
BCRYPT_ROUNDS=12
COOKIE_SECURE=false
COOKIE_SAMESITE=lax
COOKIE_DOMAIN=
APP_HOST=127.0.0.1
APP_PORT=${TEST_BACKEND_PORT}
ENVIRONMENT=test
OCR_SERVICE_URL=http://localhost:8001
OCR_TIMEOUT_SECONDS=5.0
TRUSTED_HOSTS=localhost,127.0.0.1,test
CORS_ORIGINS=http://localhost:5173
`.trim();

  fs.writeFileSync(envTestPath, envContent);
  console.log('[Global Setup] Written .env.test');

  // Run alembic migrations
  console.log('[Global Setup] Running migrations...');
  try {
    execSync('cd /Users/Jacopo/AIWA/inventory-app/backend && .venv/bin/alembic upgrade head', {
      env: { ...process.env, DATABASE_URL: dbUrl, JWT_SECRET: jwtSecret },
      stdio: 'inherit',
    });
    console.log('[Global Setup] Migrations complete');
  } catch (error) {
    console.error('[Global Setup] Migration failed:', error);
    throw error;
  }

  // Create test users
  console.log('[Global Setup] Creating test users...');
  const createUsersScript = `
import asyncio
from app.database import AsyncSessionLocal
from app.models import User, RoleEnum
from app.auth.security import hash_password

async def create_users():
    async with AsyncSessionLocal() as db:
        from sqlalchemy import select

        # Create admin
        result = await db.execute(select(User).where(User.username == "admin"))
        if not result.scalar_one_or_none():
            admin = User(
                username="admin",
                email="admin@azienda.it",
                password_hash=hash_password("password"),
                role=RoleEnum.ADMIN,
                is_active=True,
            )
            db.add(admin)

        # Create operatore
        result = await db.execute(select(User).where(User.username == "operatore"))
        if not result.scalar_one_or_none():
            operatore = User(
                username="operatore",
                email="operatore@azienda.it",
                password_hash=hash_password("password"),
                role=RoleEnum.OPERATORE,
                is_active=True,
            )
            db.add(operatore)

        # Create lettura
        result = await db.execute(select(User).where(User.username == "lettura"))
        if not result.scalar_one_or_none():
            lettura = User(
                username="lettura",
                email="lettura@azienda.it",
                password_hash=hash_password("password"),
                role=RoleEnum.LETTURA,
                is_active=True,
            )
            db.add(lettura)

        await db.commit()
        print("Test users created")

asyncio.run(create_users())
`;

  const usersScriptPath = path.join(backendDir, 'create_test_users.py');
  fs.writeFileSync(usersScriptPath, createUsersScript);

  try {
    execSync(`cd ${backendDir} && .venv/bin/python create_test_users.py`, {
      env: { ...process.env, DATABASE_URL: dbUrl, JWT_SECRET: jwtSecret },
      stdio: 'inherit',
    });
    console.log('[Global Setup] Test users created');
  } catch (error) {
    console.error('[Global Setup] User creation failed:', error);
    throw error;
  } finally {
    // Clean up script
    fs.unlinkSync(usersScriptPath);
  }

  // Start backend server on fixed port 8009 (matches Vite proxy config)
  console.log(`[Global Setup] Starting backend server on port ${TEST_BACKEND_PORT}...`);
  // Kill any existing process on the test port
  try {
    execSync(`lsof -ti:${TEST_BACKEND_PORT} | xargs kill -9 2>/dev/null || true`);
  } catch {
    // Ignore errors
  }
  await new Promise(resolve => setTimeout(resolve, 1000));

  // Use spawn to run backend in background (not execSync which waits for exit)
  backendProcess = spawn('.venv/bin/uvicorn', ['app.main:app', '--host', '127.0.0.1', '--port', String(TEST_BACKEND_PORT)], {
    cwd: '/Users/Jacopo/AIWA/inventory-app/backend',
    env: { ...process.env, DATABASE_URL: dbUrl, JWT_SECRET: jwtSecret },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: false,
  });

  // Log backend output for debugging
  backendProcess.stdout?.on('data', (data) => {
    console.log('[Backend]', data.toString().trim());
  });
  backendProcess.stderr?.on('data', (data) => {
    console.error('[Backend ERR]', data.toString().trim());
  });

  // Wait for backend to be ready
  console.log('[Global Setup] Waiting for backend to be ready...');
  let retries = 30;
  while (retries > 0) {
    try {
      const response = await fetch(`http://127.0.0.1:${TEST_BACKEND_PORT}/health`);
      if (response.ok) {
        console.log('[Global Setup] Backend is ready!');
        break;
      }
    } catch {
      // Not ready yet
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
    retries--;
  }

  if (retries === 0) {
    console.error('[Global Setup] Backend failed to start');
    backendProcess?.kill();
    throw new Error('Backend failed to start');
  }

  // Store container and process for teardown
  (global as any).__TEST_POSTGRES_CONTAINER__ = postgresContainer;
  (global as any).__TEST_BACKEND_PROCESS__ = backendProcess;
  (global as any).__TEST_USING_EXTERNAL_DB__ = usingExternalDb;
  (global as any).__TEST_EXTERNAL_DB_NAME__ = externalDbName;

  console.log('[Global Setup] Test environment ready!');
}

export default globalSetup;