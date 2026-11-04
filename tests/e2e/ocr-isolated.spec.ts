/**
 * Isolated E2E Tests for Documents/OCR Page
 *
 * Each test is INDEPENDENT and gets its own browser context/page.
 * Tests do NOT depend on execution order and can be run individually.
 *
 * Run with: npm run test:e2e:ocr:isolated
 * Run single test: npm run test:e2e:ocr:isolated -- -g "test name"
 *
 * Uses mocked OCR API responses. Does NOT test real backend OCR or
 * IndexedDB persistence.
 */

import { test, expect, Page } from '@playwright/test';
import {
  loginAsAdmin,
  gotoDocuments,
  mockOCRSuccess,
  mockOCRError,
  mockOCRNetworkError,
  uploadFile,
  runOCR,
  waitForOCRResults,
  getReviewItem,
  expectTextVisible,
  getHeaderAnomalyCount,
  getTotalAnomalyCount,
  applyGlobalLotCode,
  dismissGlobalLotProposal,
  applySuggestedLotCode,
  expectProposedLotCodeVisible,
  expectMissingLotWarningVisible,
  expectMissingLotWarningHidden,
  expectUnitUncertaintyWarning,
  expectQuantityInferredWarning,
  expectConfidenceBadgeVisible,
  expectFieldNeedsReview,
  expectFieldNoReviewNeeded,
  modifyField,
  expectModifiedIndicator,
  expectCreateLotsDisabled,
  expectCreateLotsEnabled,
  clickSaveDocument,
  clickCancelAndDiscard,
  expectUploadState,
} from './utils/test-helpers';
import {
  fixtureScenarioA,
  fixtureBasilicoOnly,
  fixtureGlobalLotEligible,
  fixtureScenarioB,
  fixtureError422,
  fixtureError500,
  fixtureNetworkError,
  scenarioAProducts,
  basilicoExpected,
  scenarioAHeader,
  scenarioAAnomalyCounts,
} from './utils/test-fixtures';
import { writeMonitorScript, assertNoWrites, resetWriteMonitor } from './utils/write-monitor';

test.describe.configure({ retries: 0 });

// ========================================================================
// ISOLATED TESTS - Each test gets fresh context/page
// ========================================================================

test.describe('Documents/OCR - Isolated E2E Tests', () => {

  // ---- Scenario 1: Fattura con supplier incerto, recipient distinto, 8 item ----
  test('Scenario 1: Fattura con supplier incerto, recipient distinto, 8 item', async ({ page }) => {
    // Setup write monitor
    await page.addInitScript(writeMonitorScript);

    // Independent setup per test
    await loginAsAdmin(page);
    await gotoDocuments(page);

    await mockOCRSuccess(page, fixtureScenarioA);
    await uploadFile(page, 'fattura-scenario1.pdf');
    await runOCR(page);
    await waitForOCRResults(page, 8, 'BASILICO');

    // Verify all 8 items present
    for (const product of scenarioAProducts) {
      await expect(page.locator(`input[placeholder="Nome prodotto"]`).filter({ visible: true }).filter({ hasValue: product }).first()).toBeVisible();
    }

    // Verify supplier and recipient are distinct
    const supplierInput = page.locator('input[name="supplierName"]').first();
    const recipientInput = page.locator('input[name="recipientName"]').first();
    await expect(supplierInput).toHaveValue(scenarioAHeader.supplierName);
    await expect(recipientInput).toHaveValue(scenarioAHeader.recipientName);
    await expect(supplierInput).not.toHaveValue(scenarioAHeader.recipientName);

    // Verify anomaly counts
    const headerAnomalyCount = await getHeaderAnomalyCount(page);
    expect(headerAnomalyCount).toBe(scenarioAAnomalyCounts.headerAnomalies);

    const totalAnomalyCount = await getTotalAnomalyCount(page);
    expect(totalAnomalyCount).toBe(scenarioAAnomalyCounts.totalAnomalies);
  });

  // ---- Scenario 2: BASILICO con unit=pz e warning quantità/unità/lotto ----
  test('Scenario 2: BASILICO con unit=pz e warning quantità/unità/lotto', async ({ page }) => {
    await page.addInitScript(writeMonitorScript);

    await loginAsAdmin(page);
    await gotoDocuments(page);

    await mockOCRSuccess(page, fixtureBasilicoOnly);
    await uploadFile(page, 'basilico-only.pdf');
    await runOCR(page);
    await waitForOCRResults(page, 1, 'BASILICO');

    // Verify BASILICO fields
    const basilico = getReviewItem(page, 'BASILICO');
    await expect(basilico.locator('input[type="number"]').first()).toHaveValue(basilicoExpected.quantity);
    await expect(basilico.locator('select').first()).toHaveValue(basilicoExpected.unit);

    // Verify confidence badge
    await expectConfidenceBadgeVisible(page, 'BASILICO', basilicoExpected.confidence);

    // Verify all warnings present
    await expectUnitUncertaintyWarning(page, 'BASILICO');
    await expectQuantityInferredWarning(page, 'BASILICO');
    await expectMissingLotWarningVisible(page, 'BASILICO');

    // Verify "Usa come lotto" suggestion is visible
    await expect(basilico.locator('text=Proposto dal numero documento').first()).toBeVisible();
    await expect(basilico.locator('button:has-text("Usa come lotto")').first()).toBeVisible();
  });

  // ---- Scenario 3: Applicazione lotto globale solo a righe eleggibili ----
  test('Scenario 3: Applicazione lotto globale solo a righe eleggibili', async ({ page }) => {
    await page.addInitScript(writeMonitorScript);

    await loginAsAdmin(page);
    await gotoDocuments(page);

    await mockOCRSuccess(page, fixtureGlobalLotEligible);
    await uploadFile(page, 'global-lot-test.pdf');
    await runOCR(page);
    await waitForOCRResults(page, 8, 'BASILICO');

    // Verify global proposal banner is shown BEFORE applying
    await expect(page.locator('button:has-text("Applica a tutte")')).toBeVisible({ timeout: 10000 });

    // Apply global lot code
    await applyGlobalLotCode(page);

    // Verify all 8 eligible items get the proposed lot code
    for (const product of scenarioAProducts) {
      await expectProposedLotCodeVisible(page, product, 'DDT-2024-001');
    }

    // After applying, the "Applica a tutte" button should be hidden
    await expect(page.locator('button:has-text("Applica a tutte")')).toBeHidden({ timeout: 5000 });
  });

  // ---- Scenario 4: After apply: "Lotto mancante" → "Lotto proposto — da confermare" ----
  test('Scenario 4: After apply: "Lotto mancante" non più attivo, "Lotto proposto — da confermare" visibile', async ({ page }) => {
    await page.addInitScript(writeMonitorScript);

    await loginAsAdmin(page);
    await gotoDocuments(page);

    await mockOCRSuccess(page, fixtureGlobalLotEligible);
    await uploadFile(page, 'lot-warning-test.pdf');
    await runOCR(page);
    await waitForOCRResults(page, 8, 'BASILICO');

    // Before: "Lotto mancante" should be visible
    for (const product of scenarioAProducts) {
      await expectMissingLotWarningVisible(page, product);
    }

    // Apply global lot code
    await applyGlobalLotCode(page);

    // After: "Lotto mancante" should be hidden, "Lotto proposto — da confermare" visible
    for (const product of scenarioAProducts) {
      await expectMissingLotWarningHidden(page, product);
      await expectProposedLotCodeVisible(page, product, 'DDT-2024-001');
    }
  });

  // ---- Scenario 5: Altri warning item rimangono visibili ----
  test('Scenario 5: Altri warning item rimangono visibili dopo applicazione lotto', async ({ page }) => {
    await page.addInitScript(writeMonitorScript);

    await loginAsAdmin(page);
    await gotoDocuments(page);

    await mockOCRSuccess(page, fixtureGlobalLotEligible);
    await uploadFile(page, 'warnings-persist-test.pdf');
    await runOCR(page);
    await waitForOCRResults(page, 8, 'BASILICO');

    // Apply global lot code
    await applyGlobalLotCode(page);

    // BASILICO should still show unit/quantity warnings
    await expectUnitUncertaintyWarning(page, 'BASILICO');
    await expectQuantityInferredWarning(page, 'BASILICO');

    // Other items with only lot_missing should now show proposed lot but no other warnings
    for (const product of scenarioAProducts.slice(1)) { // MENTA, ROSMARINO, etc.
      await expectMissingLotWarningHidden(page, product);
      await expectProposedLotCodeVisible(page, product, 'DDT-2024-001');
      // These items only had lot_missing, so no unit/quantity warnings to check
    }
  });

  // ---- Scenario 6: Errore 422 ----
  test('Scenario 6: Errore 422 - messaggio leggibile, retry disponibile', async ({ page }) => {
    await page.addInitScript(writeMonitorScript);

    await loginAsAdmin(page);
    await gotoDocuments(page);

    await mockOCRError(page, 422, fixtureError422.body.message);
    await uploadFile(page, 'corrupted.pdf');
    await runOCR(page);

    await expectTextVisible(page, 'Il file non può essere elaborato');
    await expect(page.locator('button:has-text("Riprova")')).toBeVisible();
    await expect(page.locator('button:has-text("Annulla")')).toBeVisible();
    await expect(page.locator('text=Prodotti estratti')).not.toBeVisible({ timeout: 2000 });
  });

  // ---- Scenario 7: Errore 500 ----
  test('Scenario 7: Errore 500 - messaggio leggibile, retry disponibile', async ({ page }) => {
    await page.addInitScript(writeMonitorScript);

    await loginAsAdmin(page);
    await gotoDocuments(page);

    await mockOCRError(page, 500, fixtureError500.body.message);
    await uploadFile(page, 'test.pdf');
    await runOCR(page);

    await expectTextVisible(page, 'Errore interno del server OCR');
    await expect(page.locator('button:has-text("Riprova")')).toBeVisible();
    await expect(page.locator('text=Prodotti estratti')).not.toBeVisible({ timeout: 2000 });
  });

  // ---- Scenario 8: Errore rete/timeout ----
  test('Scenario 8: Errore rete/timeout - messaggio leggibile, retry disponibile', async ({ page }) => {
    await page.addInitScript(writeMonitorScript);

    await loginAsAdmin(page);
    await gotoDocuments(page);

    await mockOCRNetworkError(page);
    await uploadFile(page, 'test.pdf');
    await runOCR(page);

    await expectTextVisible(page, 'Impossibile raggiungere il servizio OCR');
    await expect(page.locator('button:has-text("Riprova")')).toBeVisible();
    await expect(page.locator('text=Prodotti estratti')).not.toBeVisible({ timeout: 2000 });
  });

  // ---- Scenario 9: Annulla/scarta ----
  test('Scenario 9: Annulla/scarta - annullare conferma conserva stato, confermare ritorna upload', async ({ page }) => {
    await page.addInitScript(writeMonitorScript);

    await loginAsAdmin(page);
    await gotoDocuments(page);

    await mockOCRSuccess(page, fixtureScenarioA);
    await uploadFile(page, 'discard-test.pdf');
    await runOCR(page);
    await waitForOCRResults(page, 8, 'BASILICO');

    // Apply some changes
    await applyGlobalLotCode(page);
    await modifyField(page, 'BASILICO', 'Note', 'Test note');

    // Click "Annulla e scarta" and dismiss
    await clickCancelAndDiscard(page, false);

    // State should be preserved
    await expect(page.locator('text=Prodotti estratti')).toBeVisible();
    const basilicoInput = page.locator('input[placeholder="Nome prodotto"]').filter({ visible: true }).first();
    await expect(basilicoInput).toHaveValue('BASILICO');

    // Now confirm the discard
    await clickCancelAndDiscard(page, true);

    // Should return to upload state
    await expectUploadState(page);
  });

  // ---- Scenario 10: Modifica review locale non causa scritture persistenti ----
  test('Scenario 10: Modifica review locale non causa scritture IndexedDB/HTTP', async ({ page }) => {
    await page.addInitScript(writeMonitorScript);

    await loginAsAdmin(page);
    await gotoDocuments(page);

    await mockOCRSuccess(page, fixtureScenarioA);
    await uploadFile(page, 'no-write-test.pdf');
    await runOCR(page);
    await waitForOCRResults(page, 8, 'BASILICO');

    // Reset monitor after setup (we only care about review actions)
    await resetWriteMonitor(page);

    // Perform review actions that should NOT cause writes
    await modifyField(page, '', 'Fornitore', 'Nuovo Fornitore Test');
    await modifyField(page, 'BASILICO', 'Quantità', '20');
    await applySuggestedLotCode(page, 'BASILICO');
    await applyGlobalLotCode(page);
    await clickCancelAndDiscard(page, false); // Open and dismiss discard modal

    // Assert NO writes occurred
    await assertNoWrites(page, 'Review actions (modify header, modify item, apply lot, global lot, discard modal)');

    // Verify UI state still reflects changes (in-memory only)
    await expect(page.locator('button:has-text("Salva Documento")')).toBeEnabled();
    const basilico = getReviewItem(page, 'BASILICO');
    await expect(basilico.locator('input[type="number"]').first()).toHaveValue('20');
  });

});

// ========================================================================
// CLEAN DOCUMENT SCENARIO (Scenario B) - Isolated
// ========================================================================

test.describe('Documents/OCR - Clean Document Isolated Tests', () => {

  test('Documento senza anomalie: nessun banner revisione, confidence esplicito', async ({ page }) => {
    await page.addInitScript(writeMonitorScript);

    await loginAsAdmin(page);
    await gotoDocuments(page);

    await mockOCRSuccess(page, fixtureScenarioB);
    await uploadFile(page, 'clean-doc.pdf');
    await runOCR(page);
    await waitForOCRResults(page, 2, 'Pomodoro San Marzano');

    // No anomaly banners
    await expect(page.locator('text=/\\d+ anomali[àa].*da verificare/i')).not.toBeVisible({ timeout: 2000 });
    await expect(page.locator('text=/\\d+ anomalie totali/i')).not.toBeVisible({ timeout: 2000 });
    await expect(page.locator('text=Da verificare')).not.toBeVisible({ timeout: 2000 });

    // No global lot proposal
    await expect(page.locator('text=Applica a tutte')).not.toBeVisible({ timeout: 2000 });
    await expect(page.locator('button:has-text("Usa come lotto")')).not.toBeVisible({ timeout: 2000 });

    // Confidence badges with explicit text
    await expectConfidenceBadgeVisible(page, 'Pomodoro San Marzano', 'Alta');
    await expectConfidenceBadgeVisible(page, 'Zucchine', 'Alta');
    await expectTextVisible(page, 'Riconoscimento alto');

    // Actions: save enabled, create lots disabled until saved
    await expect(page.locator('button:has-text("Salva Documento")')).toBeEnabled();
    await expectCreateLotsDisabled(page, 'Rivedi e salva il documento prima di creare i lotti.');
  });

});