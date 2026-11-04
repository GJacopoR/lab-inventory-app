/**
 * OCR API types - aligned with backend contract at docs/ocr-api-contract.md
 * These types mirror the backend response exactly.
 */

/** Backend OCR engine identifier */
export type OCSEngine = 'paddleocr';

/** Confidence levels returned by the OCR backend */
export type ConfidenceLevel = 'high' | 'medium' | 'low';

/** Document header as returned by the OCR backend */
export interface OCRHeader {
  documentNumber: string | null;
  documentDate: string | null; // YYYY-MM-DD
  supplierName: string | null;
  notes: string | null;
  needsReview: boolean;
}

/** A single line item from OCR extraction */
export interface OCRLIneItem {
  id: string;
  productName: string;
  quantity: number | null;
  unit: 'kg' | 'g' | 'l' | 'ml' | 'pz' | null;
  lotCode: string | null;
  expiryDate: string | null; // YYYY-MM-DD
  notes: string | null;
  confidence: ConfidenceLevel;
  needsReview: boolean;
  reviewReasons: string[] | null;
}

/** Full OCR extraction response from backend */
export interface OCRExtractResponse {
  rawText: string;
  header: OCRHeader;
  items: OCRLIneItem[];
  engine: OCSEngine;
  processingTimeMs: number;
}

/** Error response from OCR backend */
export interface OCRErrorResponse {
  error: string;
  detail?: string;
  statusCode: number;
}

/** Request configuration for OCR extraction */
export interface OCSExtractRequest {
  file: File;
  signal?: AbortSignal;
}

/** Hook return type for OCR extraction */
export interface UseOCSExtractReturn {
  extract: (file: File) => Promise<OCRExtractResponse>;
  isLoading: boolean;
  error: OCRErrorResponse | null;
  abort: () => void;
}

/** Local UI state for line items (extends backend type with local modifications) */
export interface OCRLIneItemUI extends OCRLIneItem {
  /** Original backend values, kept for comparison */
  originalValues?: Partial<OCRLIneItem>;
  /** Whether this item has been locally modified */
  isModified?: boolean;
}

/** Local UI state for header (extends backend type with local modifications) */
export interface OCRHeaderUI extends OCRHeader {
  originalValues?: Partial<OCRHeader>;
  isModified?: boolean;
}