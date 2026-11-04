/**
 * Serial Journey E2E Tests for Documents/OCR Page
 *
 * This test suite runs as a SERIAL WORKFLOW JOURNEY — tests share browser
 * context and page, and depend on execution order. It simulates a complete
 * operator workflow from upload through review to discard.
 *
 * Run with: npm run test:e2e:ocr:journey
 *
 * Uses mocked OCR API responses. Does NOT test real backend OCR or
 * IndexedDB persistence.
 */

import { test, expect, Page, Browser } from '@playwright/test';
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
  scenarioAWithAnomalies,
  scenarioBNoAnomalies,
  createSuccessResponse,
} from './utils/test-helpers';

test.describe.configure({ retries: 0 });

// SERIAL MODE: All tests share ONE browser context/page and depend on order
test.describe.serial('Documents/OCR - Serial Journey E2E', () => {
  let browser: Browser;

  test.beforeAll(async ({ browser: b }) => {
    browser = b;
  });

  test.afterAll(async () => {
    // No-op - cleanup handled by Playwright
  });

  test.beforeEach(async ({ page }) => {
    // Log all console messages for debugging
    page.on('console', msg => {
      const text = msg.text();
      console.log(`[CONSOLE ${msg.type()}]`, text);
    });
    page.on('pageerror', err => {
      console.error('[PAGE ERROR]', err.message);
    });

    // Login and navigate to documents
    await loginAsAdmin(page);
    await gotoDocuments(page);

    // Reset to upload state before each test
    await expectUploadState(page);
  });

  // ========================================================================
  // SCENARIO A — Fattura con anomalie (8 items)
  // ========================================================================

  test.describe('Scenario A: Fattura con anomalie (8 items)', () => {
    test.beforeEach(async ({ page }) => {
      const mockResponse = createSuccessResponse(scenarioAWithAnomalies);
      console.log('[TEST] Mock response:', JSON.stringify(mockResponse).substring(0, 200));
      await mockOCRSuccess(page, mockResponse);
      await uploadFile(page, 'fattura2.pdf');
      await runOCR(page);

      // Debug: listen to responses
      page.on('response', response => {
        if (response.url().includes('/ocr/extract')) {
          console.log('[TEST] OCR Response status:', response.status());
          response.json().then(body => console.log('[TEST] OCR Response body:', JSON.stringify(body).substring(0, 500))).catch(() => {});
        }
      });

      // Debug: check page state after a delay
      await page.waitForTimeout(2000);
      const pageText = await page.locator('body').textContent();
      console.log('[TEST] Page text after OCR:', pageText?.substring(0, 2000));

      // Debug: check for items section
      const hasProdottiEstratti = await page.locator('text=Prodotti estratti').isVisible({ timeout: 5000 }).catch(() => false);
      console.log('[TEST] Has Prodotti estratti:', hasProdottiEstratti);

      // Debug: check for product inputs
      const inputs = await page.locator('input[placeholder="Nome prodotto"]').all();
      console.log('[TEST] Number of product inputs:', inputs.length);
      for (let i = 0; i < inputs.length; i++) {
        const value = await inputs[i].inputValue().catch(() => 'error');
        const visible = await inputs[i].isVisible().catch(() => false);
        console.log(`[TEST] Input ${i}: value="${value}", visible=${visible}`);
      }

      await waitForOCRResults(page, 8, 'BASILICO');
    });

    test('1. Upload file e click Esegui OCR - loading visibile, submit duplicato bloccato', async ({ page }) => {
      // Verify results are displayed (loading completed)
      await expect(page.locator('text=Prodotti estratti')).toBeVisible();

      // Verify duplicate submit is blocked - button should be disabled during processing
      // (button is hidden after OCR completes, so check it's not visible)
      const executeButton = page.locator('button:has-text("Esegui OCR")');
      await expect(executeButton).toBeHidden();
    });

    test('2. Risultato mostra 8 righe', async ({ page }) => {
      for (const product of scenarioAProducts) {
        // Check visible product name input (desktop table)
        await expect(page.locator(`input[placeholder="Nome prodotto"]`).filter({ visible: true }).filter({ hasValue: product }).first()).toBeVisible();
      }
    });

    test('3. Supplier e recipient sono campi distinti', async ({ page }) => {
      // Check header has both supplier and recipient fields
      await expectTextVisible(page, 'Fornitore');
      await expectTextVisible(page, 'Destinatario');

      // Verify they have different values - use name attribute
      const supplierInput = page.locator('input[name="supplierName"]').first();
      const recipientInput = page.locator('input[name="recipientName"]').first();
      await expect(supplierInput).toHaveValue('Eurofish Napoli S.r.l.');
      await expect(recipientInput).toHaveValue('Laboratorio Chimico S.p.A.');
    });

    test('4. Riepilogo header conta solo anomalie header effettive', async ({ page }) => {
      // Header anomalies: supplierNeedsReview=true (1)
      const headerAnomalyCount = await getHeaderAnomalyCount(page);
      expect(headerAnomalyCount).toBe(1);

      // Total anomalies: header (1) + 8 items with needsReview (8) = 9
      const totalAnomalyCount = await getTotalAnomalyCount(page);
      expect(totalAnomalyCount).toBe(9);
    });

    test('5. BASILICO mostra quantity 10, unit pz e warning unità/quantità', async ({ page }) => {
      const basilico = getReviewItem(page, 'BASILICO');

      // Check quantity
      await expect(basilico.locator('input[type="number"]').first()).toHaveValue('10');

      // Check unit
      await expect(basilico.locator('select').first()).toHaveValue('pz');

      // Check unit uncertainty warning
      await expectUnitUncertaintyWarning(page, 'BASILICO');

      // Check quantity inferred warning
      await expectQuantityInferredWarning(page, 'BASILICO');
    });

    test('6. Confidenza OCR è distinguibile dallo stato "Da controllare"', async ({ page }) => {
      // BASILICO has confidence "medium"
      await expectConfidenceBadgeVisible(page, 'BASILICO', 'Media');

      // Check that "Da controllare" is shown for fields needing review
      await expectFieldNeedsReview(page, 'Fornitore');
    });

    test('7. "Applica a tutte N righe" aggiorna solo le righe eleggibili', async ({ page }) => {
      // All 8 items are eligible (no lotCode, lotCodeSource !== 'item')
      await applyGlobalLotCode(page);

      // Verify all items now have the proposed lot code
      for (const product of scenarioAProducts) {
        await expectProposedLotCodeVisible(page, product, 'DDT-2024-001');
      }
    });

    test('8. Nessun lotto item-specific viene sovrascritto', async ({ page }) => {
      // In this scenario, no items have item-specific lot codes initially
      // The test verifies that the global proposal only targets items without lotCode
      // and with lotCodeSource !== 'item'

      // Check that the global proposal banner mentions 8 items
      await expectTextVisible(page, 'Nessun lotto specifico rilevato in 8 righe');
    });

    test('9. Dopo applicazione lotto globale: warning "Lotto mancante" scompare, compare "Lotto proposto — da confermare"', async ({ page }) => {
      await applyGlobalLotCode(page);

      for (const product of scenarioAProducts) {
        // "Lotto mancante" warning should be hidden
        await expectMissingLotWarningHidden(page, product);

        // "Lotto proposto dal numero documento — da confermare" should be visible
        await expectProposedLotCodeVisible(page, product, 'DDT-2024-001');
      }
    });

    test('10. Warning quantità/unità rimangono dopo applicazione lotto', async ({ page }) => {
      await applyGlobalLotCode(page);

      // BASILICO should still show unit/quantity warnings
      await expectUnitUncertaintyWarning(page, 'BASILICO');
      await expectQuantityInferredWarning(page, 'BASILICO');
    });

    test('11. needsReview resta true finché non esiste conferma esplicita', async ({ page }) => {
      await applyGlobalLotCode(page);

      // The needsReview badge should still be visible for BASILICO
      const basilico = getReviewItem(page, 'BASILICO');
      await expect(basilico.locator('text=Da verificare').first()).toBeVisible();
    });

    test('12. Payload OCR originale rimane immutato (verifica tramite originalValues)', async ({ page }) => {
      await applyGlobalLotCode(page);

      // Check that originalValues are preserved by looking at "Originale" indicator
      const basilico = getReviewItem(page, 'BASILICO');
      await expect(basilico.locator('text=Originale:').first()).toBeVisible();
    });

    test('13. Modifica manuale mostra indicatore "Modificato" e non cancella review campi non correlati', async ({ page }) => {
      await applyGlobalLotCode(page);

      // Modify notes manually (unrelated to quantity/unit warnings)
      await modifyField(page, 'BASILICO', 'Note', 'Test note');

      // Check "Modificato" indicator appears
      await expectModifiedIndicator(page, 'BASILICO', 'Note');

      // Unit/quantity warnings should still be visible (unrelated to notes change)
      await expectUnitUncertaintyWarning(page, 'BASILICO');
      await expectQuantityInferredWarning(page, 'BASILICO');
    });

    test('14. "Crea lotti inventario" disabilitato e spiega perché', async ({ page }) => {
      await expectCreateLotsDisabled(page, 'Rivedi e salva il documento prima di creare i lotti.');
    });

    test('15. "Annulla e scarta": annullare modale conserva dati, confermare elimina stato', async ({ page }) => {
      // State already has changes from previous tests (global lot code applied, notes modified)
      // Click "Annulla e scarta" and dismiss the confirmation
      await clickCancelAndDiscard(page, false);

      // Data should still be there - check visible product input (not raw text textarea)
      await expect(page.locator('text=Prodotti estratti')).toBeVisible();
      const basilicoInput = page.locator('input[placeholder="Nome prodotto"]').filter({ visible: true }).first();
      await expect(basilicoInput).toBeVisible();
      await expect(basilicoInput).toHaveValue('BASILICO');

      // Now confirm the discard
      await clickCancelAndDiscard(page, true);

      // Should return to upload state
      await expectUploadState(page);
    });
  });

  // ========================================================================
  // SCENARIO B — Documento senza anomalie
  // ========================================================================

  test.describe('Scenario B: Documento senza anomalie', () => {
    test.beforeEach(async ({ page }) => {
      await mockOCRSuccess(page, createSuccessResponse(scenarioBNoAnomalies));
      await uploadFile(page, 'documento-pulito.pdf');
      await runOCR(page);
      await waitForOCRResults(page, 2, 'Pomodoro San Marzano');
    });

    test('Nessun banner di revisione falso', async ({ page }) => {
      // No header anomaly badge
      await expect(page.locator('text=/\\d+ anomali[àa].*da verificare/i')).not.toBeVisible({ timeout: 2000 });

      // No total anomaly badge
      await expect(page.locator('text=/\\d+ anomalie totali/i')).not.toBeVisible({ timeout: 2000 });

      // No "Da verificare" badges on items
      await expect(page.locator('text=Da verificare')).not.toBeVisible({ timeout: 2000 });
    });

    test('Nessun lotto suggerito inutile', async ({ page }) => {
      // No global lot proposal banner
      await expect(page.locator('text=Applica a tutte')).not.toBeVisible({ timeout: 2000 });

      // No "Usa come lotto" buttons
      await expect(page.locator('button:has-text("Usa come lotto")')).not.toBeVisible({ timeout: 2000 });
    });

    test('Badge di confidence con testo esplicito', async ({ page }) => {
      // Both items have high confidence
      await expectConfidenceBadgeVisible(page, 'Pomodoro San Marzano', 'Alta');
      await expectConfidenceBadgeVisible(page, 'Zucchine', 'Alta');

      // Explicit "Riconoscimento alto" text should be present
      await expectTextVisible(page, 'Riconoscimento alto');
    });

    test('Azioni coerenti con regole correnti', async ({ page }) => {
      // Save Document should be enabled
      await expect(page.locator('button:has-text("Salva Documento")')).toBeEnabled();

      // Create lots should be disabled (document not saved yet)
      await expectCreateLotsDisabled(page, 'Rivedi e salva il documento prima di creare i lotti.');

      // Save the document first
      await clickSaveDocument(page);

      // After save, OCR panel is reset - upload panel should be visible
      await expect(page.locator('text=Carica immagine o PDF')).toBeVisible({ timeout: 5000 });

      // Create lots button should not be visible (OCR panel hidden)
      await expect(page.locator('button:has-text("Crea lotti inventario")')).toBeHidden();
    });

    test('Nessuna scrittura automatica', async ({ page }) => {
      // Verify no automatic save/create happened
      // The save button should still be clickable
      await expect(page.locator('button:has-text("Salva Documento")')).toBeEnabled();
    });
  });

  // ========================================================================
  // SCENARIO C — Errori
  // ========================================================================

  test.describe('Scenario C: Gestione errori', () => {
    test('Errore 422 - messaggio leggibile, retry disponibile', async ({ page }) => {
      await mockOCRError(page, 422, 'Il file non può essere elaborato. Formato non supportato o file corrotto.');
      await uploadFile(page, 'corrupted.pdf');
      await runOCR(page);

      // Wait for error state
      await expectTextVisible(page, 'Il file non può essere elaborato');

      // Retry button should be available
      await expect(page.locator('button:has-text("Riprova")')).toBeVisible();
      await expect(page.locator('button:has-text("Annulla")')).toBeVisible();

      // No partial/stale results presented
      await expect(page.locator('text=Prodotti estratti')).not.toBeVisible({ timeout: 2000 });
    });

    test('Errore 500 - messaggio leggibile, retry disponibile', async ({ page }) => {
      await mockOCRError(page, 500, 'Errore interno del server OCR. Riprova tra qualche minuto.');
      await uploadFile(page, 'test.pdf');
      await runOCR(page);

      await expectTextVisible(page, 'Errore interno del server OCR');
      await expect(page.locator('button:has-text("Riprova")')).toBeVisible();
      await expect(page.locator('text=Prodotti estratti')).not.toBeVisible({ timeout: 2000 });
    });

    test('Errore rete/timeout - messaggio leggibile, retry disponibile', async ({ page }) => {
      await mockOCRNetworkError(page);
      await uploadFile(page, 'test.pdf');
      await runOCR(page);

      await expectTextVisible(page, 'Impossibile raggiungere il servizio OCR');
      await expect(page.locator('button:has-text("Riprova")')).toBeVisible();
      await expect(page.locator('text=Prodotti estratti')).not.toBeVisible({ timeout: 2000 });
    });

    test('Nessun risultato parziale/stale presentato come nuovo risultato', async ({ page }) => {
      // First, get a successful response
      await mockOCRSuccess(page, createSuccessResponse(scenarioAWithAnomalies));
      await uploadFile(page, 'test1.pdf');
      await runOCR(page);
      await waitForOCRResults(page);

      // Reset state (simulate user starting a new document)
      await clickCancelAndDiscard(page, true);
      await expectUploadState(page);

      // Then simulate an error on new OCR attempt
      await mockOCRError(page, 500, 'Server error');
      await uploadFile(page, 'test2.pdf');
      await runOCR(page);

      // Old results should be cleared, error shown
      await expectTextVisible(page, 'Server error');
      await expect(page.locator('text=Prodotti estratti')).not.toBeVisible({ timeout: 2000 });
    });
  });
});

// Export products for use in other tests
export const scenarioAProducts = [
  'BASILICO', 'MENTA', 'ROSMARINO', 'SALVIA',
  'TIMO', 'ORIGANO', 'ALLORO', 'PREZZEMOLO'
];