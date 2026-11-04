/**
 * Global teardown for Playwright E2E auth tests.
 * Stops the backend server and PostgreSQL container (or drops external test database).
 */

import { FullConfig } from '@playwright/test';
import { Client } from 'pg';

async function globalTeardown(config: FullConfig) {
  console.log('[Global Teardown] Cleaning up test environment...');

  // Stop backend process
  const backendProcess = (global as any).__TEST_BACKEND_PROCESS__;
  if (backendProcess) {
    console.log('[Global Teardown] Stopping backend server...');
    try {
      backendProcess.kill();
      console.log('[Global Teardown] Backend stopped');
    } catch (error) {
      console.error('[Global Teardown] Error stopping backend:', error);
    }
  }

  // Handle PostgreSQL: stop container OR drop external test database
  const postgresContainer = (global as any).__TEST_POSTGRES_CONTAINER__;
  const usingExternalDb = (global as any).__TEST_USING_EXTERNAL_DB__;
  const externalDbName = (global as any).__TEST_EXTERNAL_DB_NAME__;
  const externalDbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;

  if (postgresContainer) {
    // Testcontainers mode: stop container
    console.log('[Global Teardown] Stopping PostgreSQL container...');
    try {
      await postgresContainer.stop();
      console.log('[Global Teardown] PostgreSQL stopped');
    } catch (error) {
      console.error('[Global Teardown] Error stopping PostgreSQL:', error);
    }
  } else if (usingExternalDb && externalDbName && externalDbUrl) {
    // External PostgreSQL mode: drop the test database
    console.log(`[Global Teardown] Dropping external test database: ${externalDbName}`);
    const url = new URL(externalDbUrl.replace('postgresql+asyncpg://', 'postgresql://'));
    const adminUrl = `postgresql://${url.username}:${url.password}@${url.hostname}:${url.port}/postgres`;

    const adminClient = new Client({ connectionString: adminUrl });
    try {
      await adminClient.connect();
      // Terminate connections to the test database
      await adminClient.query(`
        SELECT pg_terminate_backend(pid)
        FROM pg_stat_activity
        WHERE datname = $1 AND pid <> pg_backend_pid()
      `, [externalDbName]);
      // Drop the database
      await adminClient.query(`DROP DATABASE IF EXISTS "${externalDbName}"`);
      console.log('[Global Teardown] External test database dropped');
    } catch (error) {
      console.error('[Global Teardown] Error dropping external test database:', error);
    } finally {
      await adminClient.end();
    }
  }

  // Clean up .env.test
  const fs = require('fs');
  const path = require('path');
  const envTestPath = path.join(__dirname, '../../backend/.env.test');
  if (fs.existsSync(envTestPath)) {
    fs.unlinkSync(envTestPath);
    console.log('[Global Teardown] Cleaned up .env.test');
  }

  console.log('[Global Teardown] Cleanup complete!');
}

export default globalTeardown;