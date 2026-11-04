/**
 * OCR API Types - Frontend copy of the backend contract
 * Source of truth: docs/ocr-api-contract.md
 * DO NOT modify these types without updating the backend contract.
 */

export interface OCRHeader {
  documentNumber: string | null;
  documentDate: string | null;  // YYYY-MM-DD format
  supplierName: string | null;
  supplierConfidence: "high" | "medium" | "low" | null;
  supplierNeedsReview: boolean;
  supplierSource: "explicit" | "role_inferred" | "entity_detected" | "unknown" | null;
  recipientName: string | null;
  recipientConfidence: "high" | "medium" | "low" | null;
  documentLotCode: string | null;
  documentLotCodeSource: "explicit" | "inferred" | null;
  documentLotCodeNeedsReview: boolean;
  notes: string | null;
  needsReview: boolean;
}

export interface DocumentLineItem {
  id: string;
  productName: string;
  quantity: number | null;
  unit: "kg" | "g" | "l" | "ml" | "pz" | null;
  lotCode: string | null;
  lotCodeSource: "item" | "document" | "missing" | null;
  lotCodeNeedsReview: boolean;
  suggestedLotCode: string | null;
  suggestedLotCodeSource: "document-number" | null;
  expiryDate: string | null;  // YYYY-MM-DD format
  notes: string | null;
  confidence: "high" | "medium" | "low";
  needsReview: boolean;
  reviewReasons: string[] | null;
  reviewCodes: string[] | null;
  reviewMessages: string[] | null;
}

export interface OCRExtractResponse {
  rawText: string;
  header: OCRHeader;
  items: DocumentLineItem[];
  engine: "paddleocr";
  processingTimeMs: number;
}

export interface OCRApiError {
  error: string;
  message?: string;
}

export type OCREngine = "paddleocr";
export type ConfidenceLevel = "high" | "medium" | "low";
export type UnitType = "kg" | "g" | "l" | "ml" | "pz";
export type SupplierSource = "explicit" | "role_inferred" | "entity_detected" | "unknown";
export type DocumentLotCodeSource = "explicit" | "inferred";
export type LotCodeSource = "item" | "document" | "missing";
export type SuggestedLotCodeSource = "document-number";

/**
 * UI state for a line item during review
 * Extends the backend type with local modification tracking
 */
export interface ReviewLineItem extends DocumentLineItem {
  /** Original values from OCR for comparison */
  originalValues: Partial<DocumentLineItem>;
  /** Whether user has modified this item */
  isModified: boolean;
}

/**
 * UI state for header during review
 */
export interface ReviewHeader extends OCRHeader {
  originalValues: Partial<OCRHeader>;
  isModified: boolean;
}

/**
 * Complete review state
 */
export interface OCRReviewState {
  rawText: string;
  header: ReviewHeader;
  items: ReviewLineItem[];
  engine: OCREngine;
  processingTimeMs: number;
  status: 'idle' | 'uploading' | 'processing' | 'error' | 'ready';
  error?: string;
  selectedFile?: File | null;
}