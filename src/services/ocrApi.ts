/**
 * OCR API Service - Frontend integration with the backend OCR service
 * Contract: docs/ocr-api-contract.md
 * Types: docs/ocr-api-types.ts (re-exported from here)
 */

import type {
  OCRExtractResponse,
  OCRApiError,
  DocumentLineItem,
  OCRHeader,
} from '../../docs/ocr-api-types';

// Re-export types for convenience
export type {
  OCRExtractResponse,
  OCRApiError,
  DocumentLineItem,
  OCRHeader,
  OCREngine,
  ConfidenceLevel,
  UnitType,
  ReviewLineItem,
  ReviewHeader,
  OCRReviewState,
} from '../../docs/ocr-api-types';

/** Default API base URL - can be overridden via VITE_API_BASE_URL */
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '';

/** OCR extraction endpoint */
const OCR_EXTRACT_ENDPOINT = '/ocr/extract';

/** Request timeout in milliseconds (OCR can take tens of seconds) */
const OCR_TIMEOUT_MS = 120_000;

/**
 * Extract text and structured data from a document using the backend OCR service.
 * @param file - The image or PDF file to process
 * @param signal - Optional AbortSignal for cancellation
 * @returns Parsed OCR extraction response
 * @throws Error with detailed message on failure
 */
export async function extractOCR(
  file: File,
  signal?: AbortSignal
): Promise<OCRExtractResponse> {
  const formData = new FormData();
  formData.append('file', file);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), OCR_TIMEOUT_MS);

  // Link external signal if provided
  if (signal) {
    signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  try {
    const response = await fetch(`${API_BASE_URL}${OCR_EXTRACT_ENDPOINT}`, {
      method: 'POST',
      body: formData,
      signal: controller.signal,
      // Don't set Content-Type - browser sets it with boundary for multipart
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      let errorMessage = `Errore HTTP ${response.status}`;
      try {
        const errorData: OCRApiError = await response.json();
        errorMessage = errorData.message || errorData.error || errorMessage;
      } catch {
        // Response is not JSON, use status text
        errorMessage = response.statusText || errorMessage;
      }
      throw new Error(errorMessage);
    }

    const data = (await response.json()) as OCRExtractResponse;

    // Validate response structure
    if (!validateOCRExtractResponse(data)) {
      throw new Error('Risposta OCR non valida: struttura dati inaspettata');
    }

    return data;
  } catch (error) {
    clearTimeout(timeoutId);

    // Re-throw AbortError for cancellation handling
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('Richiesta annullata');
    }

    // Re-throw other errors with original message
    throw error;
  }
}

/**
 * Validate that the OCR response has the expected structure.
 * Provides runtime validation of the backend contract.
 */
function validateOCRExtractResponse(data: unknown): data is OCRExtractResponse {
  if (!data || typeof data !== 'object') return false;

  const d = data as Record<string, unknown>;

  // Required fields
  if (typeof d.rawText !== 'string') return false;
  if (!d.header || typeof d.header !== 'object') return false;
  if (!Array.isArray(d.items)) return false;
  if (d.engine !== 'paddleocr') return false;
  if (typeof d.processingTimeMs !== 'number') return false;

  // Validate header
  const header = d.header as Record<string, unknown>;
  const headerFields = [
    'documentNumber',
    'documentDate',
    'supplierName',
    'supplierConfidence',
    'supplierNeedsReview',
    'supplierSource',
    'recipientName',
    'recipientConfidence',
    'documentLotCode',
    'documentLotCodeSource',
    'documentLotCodeNeedsReview',
    'notes',
    'needsReview',
  ] as const;
  for (const field of headerFields) {
    const value = header[field];
    if (field === 'supplierNeedsReview' || field === 'documentLotCodeNeedsReview' || field === 'needsReview') {
      if (typeof value !== 'boolean') return false;
    } else if (field === 'supplierConfidence' || field === 'recipientConfidence') {
      if (value !== null && !['high', 'medium', 'low'].includes(value as string)) return false;
    } else if (field === 'supplierSource') {
      if (value !== null && !['explicit', 'role_inferred', 'entity_detected', 'unknown'].includes(value as string)) return false;
    } else if (field === 'documentLotCodeSource') {
      if (value !== null && !['explicit', 'inferred'].includes(value as string)) return false;
    } else {
      if (value !== null && typeof value !== 'string') return false;
    }
  }

  // Validate each item
  for (const item of d.items) {
    if (!validateDocumentLineItem(item)) return false;
  }

  return true;
}

function validateDocumentLineItem(item: unknown): item is DocumentLineItem {
  if (!item || typeof item !== 'object') return false;

  const i = item as Record<string, unknown>;

  if (typeof i.id !== 'string') return false;
  if (typeof i.productName !== 'string') return false;
  if (i.quantity !== null && typeof i.quantity !== 'number') return false;
  if (i.unit !== null && !['kg', 'g', 'l', 'ml', 'pz'].includes(i.unit as string))
    return false;
  if (i.lotCode !== null && typeof i.lotCode !== 'string') return false;
  if (i.lotCodeSource !== null && !['item', 'document', 'missing'].includes(i.lotCodeSource as string)) return false;
  if (typeof i.lotCodeNeedsReview !== 'boolean') return false;
  if (i.suggestedLotCode !== null && typeof i.suggestedLotCode !== 'string') return false;
  if (i.suggestedLotCodeSource !== null && i.suggestedLotCodeSource !== 'document-number') return false;
  if (i.expiryDate !== null && typeof i.expiryDate !== 'string') return false;
  if (i.notes !== null && typeof i.notes !== 'string') return false;
  if (!['high', 'medium', 'low'].includes(i.confidence as string)) return false;
  if (typeof i.needsReview !== 'boolean') return false;
  if (i.reviewReasons !== null && !Array.isArray(i.reviewReasons)) return false;
  if (i.reviewCodes !== null && !Array.isArray(i.reviewCodes)) return false;
  if (i.reviewMessages !== null && !Array.isArray(i.reviewMessages)) return false;
  if (Array.isArray(i.reviewReasons)) {
    for (const reason of i.reviewReasons) {
      if (typeof reason !== 'string') return false;
    }
  }
  if (Array.isArray(i.reviewCodes)) {
    for (const code of i.reviewCodes) {
      if (typeof code !== 'string') return false;
    }
  }
  if (Array.isArray(i.reviewMessages)) {
    for (const msg of i.reviewMessages) {
      if (typeof msg !== 'string') return false;
    }
  }

  return true;
}

/**
 * Get user-friendly error message for common error scenarios
 */
export function getOCRErrorMessage(error: Error): string {
  const message = error.message.toLowerCase();

  if (message.includes('annullat')) {
    return 'Elaborazione annullata';
  }
  if (message.includes('timeout') || message.includes('timed out')) {
    return 'Timeout: l\'elaborazione OCR sta impiegando troppo tempo. Riprova o usa un file più piccolo.';
  }
  if (message.includes('network') || message.includes('fetch') || message.includes('ECONNREFUSED')) {
    return 'Impossibile raggiungere il servizio OCR. Verifica la connessione e riprova.';
  }
  if (message.includes('400') || message.includes('invalid file')) {
    return 'File non valido. Assicurati che sia un\'immagine (JPG, PNG) o un PDF.';
  }
  if (message.includes('422') || message.includes('unprocessable')) {
    return 'Il file non può essere elaborato. Prova con un\'immagine più nitida o un PDF diverso.';
  }
  if (message.includes('500') || message.includes('internal')) {
    return 'Errore del server OCR. Riprova tra qualche minuto.';
  }

  return error.message || 'Errore sconosciuto durante l\'elaborazione OCR';
}

/**
 * Check if an error is retryable
 */
export function isOCRErrorRetryable(error: Error): boolean {
  const message = error.message.toLowerCase();
  return (
    message.includes('timeout') ||
    message.includes('network') ||
    message.includes('fetch') ||
    message.includes('500') ||
    message.includes('internal')
  );
}