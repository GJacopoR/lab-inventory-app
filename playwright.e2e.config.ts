import { defineConfig, devices } from '@playwright/test';

/**
 * Config Playwright dedicata allo stack E2E isolato (PG 55433, backend 8010, frontend 5174).
 *
 * - Nessun webServer: lo stack è gestito da scripts/e2e-lifecycle.mjs (npm run e2e:start).
 * - Nessuna porta demo (55432/8009/5173): global-setup gira in modalità stack esterno
 *   e verifica solo la salute di 8010 e 5174.
 *
 * Uso: npm run e2e:test (avvia lo stack se serve) oppure npm run test:e2e:e2e (stack già attivo).
 */
process.env.E2E_EXTERNAL_STACK = '1';

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: [
    'auth-and-catalog.spec.ts',
    'lots.spec.ts',
    'movements.spec.ts',
    'stock.spec.ts',
    'movements-ui.spec.ts',
    'documents-backend.spec.ts',
    'documents-upload.spec.ts',
    'documents-create-lots.spec.ts',
    'dexie-cache.spec.ts',
    'recipes-labels.spec.ts',
    'inventory-mobile.spec.ts',
    'label-print.spec.ts',
    'documents-open-file.spec.ts',
    'documents-ocr-photos.spec.ts',
  ],
  // Le spec condividono il DB E2E: esecuzione seriale.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report/e2e' }]],
  outputDir: 'test-results/e2e',
  globalSetup: './tests/e2e/global-setup.ts',
  globalTeardown: './tests/e2e/global-teardown.ts',
  timeout: 180000,
  expect: { timeout: 20000 },
  use: {
    baseURL: 'http://localhost:5174',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 30000,
    navigationTimeout: 60000,
  },
  projects: [
    {
      name: 'chromium-e2e',
      testIgnore: ['inventory-mobile.spec.ts'],
      use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:5174' },
    },
    // Viewport dei telefoni del pilota (D38, D39/D40, D41, D42): iPhone su WebKit, Android su Chromium.
    {
      name: 'mobile-iphone',
      testMatch: [
        'inventory-mobile.spec.ts',
        'label-print.spec.ts',
        'documents-open-file.spec.ts',
        'documents-ocr-photos.spec.ts',
      ],
      use: { ...devices['iPhone 13'], baseURL: 'http://localhost:5174' },
    },
    {
      name: 'mobile-android',
      testMatch: [
        'inventory-mobile.spec.ts',
        'label-print.spec.ts',
        'documents-open-file.spec.ts',
        'documents-ocr-photos.spec.ts',
      ],
      use: { ...devices['Pixel 7'], baseURL: 'http://localhost:5174' },
    },
  ],
});
