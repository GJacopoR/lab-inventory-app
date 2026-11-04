/**
 * Deterministic OCR response fixtures for E2E tests.
 * These mock the backend OCR API responses for consistent testing.
 */

import type { OCRExtractResponse, DocumentLineItem, OCRHeader } from '../../../docs/ocr-api-types';

/** Create a base header with common fields */
const createBaseHeader = (overrides: Partial<OCRHeader> = {}): OCRHeader => ({
  documentNumber: 'DDT-2024-001',
  documentDate: '2024-01-15',
  supplierName: 'Eurofish Napoli S.r.l.',
  supplierConfidence: 'high',
  supplierNeedsReview: false,
  supplierSource: 'explicit',
  recipientName: 'Eurofish Napoli S.r.l.',
  recipientConfidence: 'high',
  documentLotCode: 'LOT-20240115-001',
  documentLotCodeSource: 'explicit',
  documentLotCodeNeedsReview: false,
  notes: 'Consegna urgente',
  needsReview: false,
  ...overrides,
});

/** Create a base line item with common fields */
const createBaseItem = (overrides: Partial<DocumentLineItem> = {}): DocumentLineItem => ({
  id: 'item-1',
  productName: 'Prodotto generico',
  quantity: 10,
  unit: 'kg',
  lotCode: null,
  lotCodeSource: 'missing',
  lotCodeNeedsReview: true,
  suggestedLotCode: 'DDT-2024-001',
  suggestedLotCodeSource: 'document-number',
  expiryDate: null,
  notes: '',
  confidence: 'high',
  needsReview: false,
  reviewReasons: null,
  reviewCodes: null,
  reviewMessages: null,
  ...overrides,
});

/**
 * Scenario A — Fattura con anomalie (8 items)
 * - header con supplierNeedsReview=true e recipientName valorizzato
 * - BASILICO: quantity=10, unit=pz, reviewCodes includono
 *   quantity_inferred_from_amount_price, unit_inferred_or_uncertain, lot_missing
 * - tutte le righe senza lotCode hanno lo stesso suggestedLotCode derivato dal numero documento
 */
export const scenarioAWithAnomalies: OCRExtractResponse = {
  rawText: 'DDT-2024-001\nEurofish Napoli S.r.l.\n15/01/2024\nBASILICO 10 pz\nMENTA 5 pz\nROSMARINO 3 kg\nSALVIA 2 kg\nTIMO 1 kg\nORIGANO 0.5 kg\nALLORO 10 pz\nPREZZEMOLO 20 pz',
  header: createBaseHeader({
    supplierNeedsReview: true,
    supplierSource: 'entity_detected',
    supplierConfidence: 'medium',
    recipientName: 'Laboratorio Chimico S.p.A.',
    recipientConfidence: 'high',
  }),
  items: [
    createBaseItem({
      id: 'item-basilico',
      productName: 'BASILICO',
      quantity: 10,
      unit: 'pz',
      lotCode: null,
      lotCodeSource: 'missing',
      lotCodeNeedsReview: true,
      suggestedLotCode: 'DDT-2024-001',
      suggestedLotCodeSource: 'document-number',
      confidence: 'medium',
      needsReview: true,
      reviewReasons: ['Quantità inferita da importo/prezzo', 'Unità non rilevata con certezza', 'Lotto mancante'],
      reviewCodes: ['quantity_inferred_from_amount_price', 'unit_inferred_or_uncertain', 'lot_missing'],
      reviewMessages: [
        'La quantità è stata inferita da importo e prezzo unitario. Verificare.',
        'L\'unità di misura non è stata rilevata con certezza. Selezionare l\'unità corretta.',
        'Il lotto non è stato rilevato. Inserire manualmente o usare il lotto suggerito.',
      ],
    }),
    createBaseItem({
      id: 'item-menta',
      productName: 'MENTA',
      quantity: 5,
      unit: 'pz',
      lotCode: null,
      lotCodeSource: 'missing',
      lotCodeNeedsReview: true,
      suggestedLotCode: 'DDT-2024-001',
      suggestedLotCodeSource: 'document-number',
      confidence: 'high',
      needsReview: true,
      reviewReasons: ['Lotto mancante'],
      reviewCodes: ['lot_missing'],
      reviewMessages: ['Il lotto non è stato rilevato. Inserire manualmente o usare il lotto suggerito.'],
    }),
    createBaseItem({
      id: 'item-rosmarino',
      productName: 'ROSMARINO',
      quantity: 3,
      unit: 'kg',
      lotCode: null,
      lotCodeSource: 'missing',
      lotCodeNeedsReview: true,
      suggestedLotCode: 'DDT-2024-001',
      suggestedLotCodeSource: 'document-number',
      confidence: 'high',
      needsReview: true,
      reviewReasons: ['Lotto mancante'],
      reviewCodes: ['lot_missing'],
      reviewMessages: ['Il lotto non è stato rilevato. Inserire manualmente o usare il lotto suggerito.'],
    }),
    createBaseItem({
      id: 'item-salvia',
      productName: 'SALVIA',
      quantity: 2,
      unit: 'kg',
      lotCode: null,
      lotCodeSource: 'missing',
      lotCodeNeedsReview: true,
      suggestedLotCode: 'DDT-2024-001',
      suggestedLotCodeSource: 'document-number',
      confidence: 'high',
      needsReview: true,
      reviewReasons: ['Lotto mancante'],
      reviewCodes: ['lot_missing'],
      reviewMessages: ['Il lotto non è stato rilevato. Inserire manualmente o usare il lotto suggerito.'],
    }),
    createBaseItem({
      id: 'item-timo',
      productName: 'TIMO',
      quantity: 1,
      unit: 'kg',
      lotCode: null,
      lotCodeSource: 'missing',
      lotCodeNeedsReview: true,
      suggestedLotCode: 'DDT-2024-001',
      suggestedLotCodeSource: 'document-number',
      confidence: 'high',
      needsReview: true,
      reviewReasons: ['Lotto mancante'],
      reviewCodes: ['lot_missing'],
      reviewMessages: ['Il lotto non è stato rilevato. Inserire manualmente o usare il lotto suggerito.'],
    }),
    createBaseItem({
      id: 'item-origano',
      productName: 'ORIGANO',
      quantity: 0.5,
      unit: 'kg',
      lotCode: null,
      lotCodeSource: 'missing',
      lotCodeNeedsReview: true,
      suggestedLotCode: 'DDT-2024-001',
      suggestedLotCodeSource: 'document-number',
      confidence: 'high',
      needsReview: true,
      reviewReasons: ['Lotto mancante'],
      reviewCodes: ['lot_missing'],
      reviewMessages: ['Il lotto non è stato rilevato. Inserire manualmente o usare il lotto suggerito.'],
    }),
    createBaseItem({
      id: 'item-alloro',
      productName: 'ALLORO',
      quantity: 10,
      unit: 'pz',
      lotCode: null,
      lotCodeSource: 'missing',
      lotCodeNeedsReview: true,
      suggestedLotCode: 'DDT-2024-001',
      suggestedLotCodeSource: 'document-number',
      confidence: 'high',
      needsReview: true,
      reviewReasons: ['Lotto mancante'],
      reviewCodes: ['lot_missing'],
      reviewMessages: ['Il lotto non è stato rilevato. Inserire manualmente o usare il lotto suggerito.'],
    }),
    createBaseItem({
      id: 'item-prezzemolo',
      productName: 'PREZZEMOLO',
      quantity: 20,
      unit: 'pz',
      lotCode: null,
      lotCodeSource: 'missing',
      lotCodeNeedsReview: true,
      suggestedLotCode: 'DDT-2024-001',
      suggestedLotCodeSource: 'document-number',
      confidence: 'high',
      needsReview: true,
      reviewReasons: ['Lotto mancante'],
      reviewCodes: ['lot_missing'],
      reviewMessages: ['Il lotto non è stato rilevato. Inserire manualmente o usare il lotto suggerito.'],
    }),
  ],
  engine: 'paddleocr',
  processingTimeMs: 12450,
};

/**
 * Scenario B — Documento senza anomalie
 * - item affidabili
 * - nessun header/item needsReview
 * - lotto specifico sulla riga
 */
export const scenarioBNoAnomalies: OCRExtractResponse = {
  rawText: 'DDT-2024-002\nFornitore Affidabile S.r.l.\n20/01/2024\nPomodoro San Marzano 25 kg LOT-20240120-001 2024-06-30\nZucchine 15 kg LOT-20240120-002 2024-06-25',
  header: createBaseHeader({
    documentNumber: 'DDT-2024-002',
    documentDate: '2024-01-20',
    supplierName: 'Fornitore Affidabile S.r.l.',
    supplierConfidence: 'high',
    supplierNeedsReview: false,
    supplierSource: 'explicit',
    recipientName: 'Laboratorio Chimico S.p.A.',
    recipientConfidence: 'high',
    documentLotCode: 'LOT-20240120-001',
    documentLotCodeSource: 'explicit',
    documentLotCodeNeedsReview: false,
    notes: '',
    needsReview: false,
  }),
  items: [
    createBaseItem({
      id: 'item-pomodoro',
      productName: 'Pomodoro San Marzano',
      quantity: 25,
      unit: 'kg',
      lotCode: 'LOT-20240120-001',
      lotCodeSource: 'item',
      lotCodeNeedsReview: false,
      suggestedLotCode: null,
      suggestedLotCodeSource: null,
      expiryDate: '2024-06-30',
      confidence: 'high',
      needsReview: false,
      reviewReasons: null,
      reviewCodes: null,
      reviewMessages: null,
    }),
    createBaseItem({
      id: 'item-zucchine',
      productName: 'Zucchine',
      quantity: 15,
      unit: 'kg',
      lotCode: 'LOT-20240120-002',
      lotCodeSource: 'item',
      lotCodeNeedsReview: false,
      suggestedLotCode: null,
      suggestedLotCodeSource: null,
      expiryDate: '2024-06-25',
      confidence: 'high',
      needsReview: false,
      reviewReasons: null,
      reviewCodes: null,
      reviewMessages: null,
    }),
  ],
  engine: 'paddleocr',
  processingTimeMs: 8200,
};

/**
 * Scenario C — Errori
 * Fixtures for error responses (422, 500, network/timeout)
 */
export const errorResponses = {
  /** 422 Unprocessable Entity - invalid file */
  error422: {
    status: 422,
    body: {
      error: 'unprocessable_entity',
      message: 'Il file non può essere elaborato. Formato non supportato o file corrotto.',
    } as any,
  },

  /** 500 Internal Server Error */
  error500: {
    status: 500,
    body: {
      error: 'internal_server_error',
      message: 'Errore interno del server OCR. Riprova tra qualche minuto.',
    } as any,
  },

  /** Network error / timeout - handled by fetch abort */
  networkError: new Error('Network request failed'),
  timeoutError: new DOMException('The operation was aborted due to timeout', 'AbortError'),
};

/** Helper to create a successful OCR response from any fixture */
export const createSuccessResponse = (data: OCRExtractResponse) => ({
  status: 200,
  body: data,
});

/** Helper to create error response */
export const createErrorResponse = (status: number, message: string) => ({
  status,
  body: { error: 'error', message },
});