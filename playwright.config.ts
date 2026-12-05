import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  // Default: run tests in parallel for isolated suite
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // Use multiple workers for parallel execution of isolated tests
  workers: process.env.CI ? 2 : undefined,
  reporter: [['html', { open: 'never' }], ['list']],
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 30000,
    navigationTimeout: 60000,
  },
  projects: [
    {
      // Auth tests - against real backend (demo, port 8009)
      name: 'chromium-auth',
      use: { ...devices['Desktop Chrome'] },
      testMatch: 'auth/**/*.spec.ts',
      fullyParallel: false,
      workers: 1,
    },
    {
      // E2E tests - isolated environment (ports 55433/8010/5174)
      name: 'chromium-e2e',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: 'http://localhost:5174',
      },
      testMatch: ['auth-and-catalog.spec.ts', 'lots.spec.ts', 'movements.spec.ts', 'stock.spec.ts', 'movements-ui.spec.ts', 'documents-backend.spec.ts', 'documents-upload.spec.ts', 'documents-create-lots.spec.ts'],
      fullyParallel: false,
      workers: 1,
    },
    {
      // Isolated tests - run in parallel with multiple workers
      name: 'chromium-isolated',
      use: { ...devices['Desktop Chrome'] },
      testMatch: 'ocr-isolated.spec.ts',
      fullyParallel: true,
      workers: process.env.CI ? 2 : 4,
    },
    {
      // Serial journey - runs in sequence, single worker
      name: 'chromium-journey',
      use: { ...devices['Desktop Chrome'] },
      testMatch: 'ocr-journey.spec.ts',
      fullyParallel: false,
      workers: 1,
    },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 300000,
    env: {
      GITHUB_PAGES: 'false',
    },
  },
  globalSetup: './tests/e2e/global-setup.ts',
  globalTeardown: './tests/e2e/global-teardown.ts',
  timeout: 180000,
  expect: {
    timeout: 20000,
  },
});