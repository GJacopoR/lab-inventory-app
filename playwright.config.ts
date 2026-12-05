import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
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
    // Il progetto chromium-e2e (stack isolato 55433/8010/5174) vive in
    // playwright.e2e.config.ts, senza webServer: questa config avvia sempre
    // `npm run dev` sulla porta demo 5173 e non va usata per lo stack E2E.
    // I progetti chromium-isolated / chromium-journey (flusso OCR legacy, endpoint
    // /ocr/extract mai esistito nel backend) sono stati rimossi con il flusso (audit D07).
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