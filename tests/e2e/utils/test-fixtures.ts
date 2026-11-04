/**
 * Test Fixtures for Isolated E2E Tests
 *
 * Consolidated fixtures that can be used independently in each test.
 * Each fixture is self-contained and doesn't depend on other tests.
 */

import { createSuccessResponse, scenarioAWithAnomalies, scenarioBNoAnomalies } from '../fixtures/ocr-responses';
import type { OCRExtractResponse } from '../../docs/ocr-api-types';

/**
 * Scenario 1: Fattura con supplier incerto, recipient distinto, 8 item
 * Uses scenarioAWithAnomalies from fixtures
 */
export const fixtureScenarioA = createSuccessResponse(scenarioAWithAnomalies);

/**
 * Scenario 2: BASILICO specific fixture with unit=pz and warnings
 * Extracted from scenarioA for focused testing
 */
export const fixtureBasilicoOnly: ReturnType<typeof createSuccessResponse> = createSuccessResponse({
  ...scenarioAWithAnomalies,
  items: [scenarioAWithAnomalies.items[0]] // Only BASILICO
});

/**
 * Scenario 3 & 4: Multiple items with missing lot codes for global lot testing
 * Uses full scenarioA (8 items all missing lotCode)
 */
export const fixtureGlobalLotEligible = fixtureScenarioA;

/**
 * Scenario 5: Clean document without anomalies (Scenario B)
 */
export const fixtureScenarioB = createSuccessResponse(scenarioBNoAnomalies);

/**
 * Scenario 6: 422 Error response
 */
export const fixtureError422 = {
  status: 422,
  body: {
    error: 'unprocessable_entity',
    message: 'Il file non può essere elaborato. Formato non supportato o file corrotto.'
  }
};

/**
 * Scenario 7: 500 Error response
 */
export const fixtureError500 = {
  status: 500,
  body: {
    error: 'internal_server_error',
    message: 'Errore interno del server OCR. Riprova tra qualche minuto.'
  }
};

/**
 * Scenario 8: Network error (handled by route.abort)
 */
export const fixtureNetworkError = 'network';

/**
 * All product names from Scenario A for assertions
 */
export const scenarioAProducts = [
  'BASILICO', 'MENTA', 'ROSMARINO', 'SALVIA',
  'TIMO', 'ORIGANO', 'ALLORO', 'PREZZEMOLO'
];

/**
 * Expected values for BASILICO in Scenario A
 */
export const basilicoExpected = {
  productName: 'BASILICO',
  quantity: '10',
  unit: 'pz',
  confidence: 'Media',
  warnings: ['Unità incerta', 'quantità è stata inferita', 'Lotto non rilevato'],
  reviewCodes: ['quantity_inferred_from_amount_price', 'unit_inferred_or_uncertain', 'lot_missing']
};

/**
 * Header values for Scenario A
 */
export const scenarioAHeader = {
  supplierName: 'Eurofish Napoli S.r.l.',
  recipientName: 'Laboratorio Chimico S.p.A.',
  documentNumber: 'DDT-2024-001',
  documentDate: '2024-01-15',
  documentLotCode: 'LOT-20240115-001',
  notes: 'Consegna urgente'
};

/**
 * Expected anomaly counts for Scenario A
 */
export const scenarioAAnomalyCounts = {
  headerAnomalies: 1, // supplierNeedsReview
  totalAnomalies: 9   // 1 header + 8 items
};

/**
 * Creates a minimal OCR response for custom scenarios
 */
export function createCustomFixture(overrides: Partial<OCRExtractResponse>): ReturnType<typeof createSuccessResponse> {
  const base: OCRExtractResponse = {
    rawText: '',
    header: {
      documentNumber: null,
      documentDate: null,
      supplierName: null,
      supplierConfidence: null,
      supplierNeedsReview: false,
      supplierSource: null,
      recipientName: null,
      recipientConfidence: null,
      documentLotCode: null,
      documentLotCodeSource: null,
      documentLotCodeNeedsReview: false,
      notes: null,
      needsReview: false,
    },
    items: [],
    engine: 'paddleocr',
    processingTimeMs: 0,
  };
  return createSuccessResponse({ ...base, ...overrides });
}