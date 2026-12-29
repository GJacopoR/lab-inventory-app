/**
 * Client API per il flusso OCR → Review → Create Lots (backend).
 *
 * Tutti gli endpoint passano attraverso il backend FastAPI:
 *   POST /documents/{id}/ocr
 *   GET  /documents/{id}/ocr/result
 *   PUT  /documents/{id}/review
 *   GET  /documents/{id}/review
 *   POST /documents/{id}/create-lots
 *
 * Nessuna chiamata diretta al servizio OCR dal browser in questo flusso
 * (il flusso legacy con OCR diretto dal browser è stato rimosso, audit D07).
 */

import apiClient from '../api/client';

const API_BASE = '/documents';

/* ========================================================================
   Tipi allineati a docs/documents-api-contract.md
   ======================================================================== */

export interface OCRRunResponse {
  id: number;
  status: string;
  rawText?: string | null;
  ocrHeaderJson?: string | null;
  ocrItemsJson?: string | null;
  ocrEngine?: string | null;
  ocrProcessingMs?: number | null;
  ocrError?: string | null;
}

export interface ReviewHeader {
  documentNumber?: string | null;
  documentDate?: string | null;
  supplierName?: string | null;
  notes?: string | null;
  needsReview?: boolean;
  supplierNeedsReview?: boolean;
  supplierConfidence?: 'high' | 'medium' | 'low' | null;
  supplierSource?: string | null;
  recipientName?: string | null;
  recipientConfidence?: 'high' | 'medium' | 'low' | null;
  documentLotCode?: string | null;
  documentLotCodeSource?: string | null;
  documentLotCodeNeedsReview?: boolean;
}

export interface ReviewLineItem {
  id: string;
  productName: string;
  quantity: number | null;
  unit: 'kg' | 'g' | 'l' | 'ml' | 'pz' | null;
  lotCode: string | null;
  lotCodeSource: 'item' | 'document' | 'missing' | null;
  lotCodeNeedsReview: boolean;
  suggestedLotCode: string | null;
  suggestedLotCodeSource: 'document-number' | null;
  expiryDate: string | null;
  notes: string | null;
  confidence: 'high' | 'medium' | 'low';
  needsReview: boolean;
  reviewReasons: string[] | null;
  reviewCodes: string[] | null;
  reviewMessages: string[] | null;
}

export interface ReviewRequest {
  header: ReviewHeader;
  items: ReviewLineItem[];
  version: number;
}

export interface ReviewResponse {
  header: Record<string, unknown>;
  items: Record<string, unknown>[];
  version: number;
  reviewedAt: string | null;
  reviewedBy: number | null;
}

export interface NewProductInput {
  name: string;
  sku?: string;
  unit: string;
  defaultSupplierId?: number;
}

export interface CreateLotItem {
  lineIndex: number;
  productId?: number;
  newProduct?: NewProductInput;
  lotNumber?: string;
  quantity: number;
  unit: string;
  /** Data di scadenza AAAA-MM-GG; senza, serve `noExpiry` (il server rifiuta la riga, D66). */
  expiryDate?: string;
  noExpiry?: boolean;
}

export interface CreateLotsRequest {
  supplierId?: number;
  items: CreateLotItem[];
}

export interface CreatedProduct {
  lineIndex: number;
  productId: number;
  name: string;
}

export interface CreatedLot {
  lineIndex: number;
  lotId: number;
  lotNumber: string;
  productId: number;
  quantity: number;
  unit: string;
}

export interface CreatedMovement {
  lineIndex: number;
  movementId: number;
  type: string;
  quantity: number;
}

export interface CreateLotsResponse {
  documentId: number;
  status: 'linked';
  createdProducts: CreatedProduct[];
  createdLots: CreatedLot[];
  createdMovements: CreatedMovement[];
}

/* ========================================================================
   Client API
   ======================================================================== */

/** Timeout per singola richiesta OCR: > del timeout backend (60 s). */
export const OCR_EXTRACT_TIMEOUT_MS = 75_000;

/** Record documento restituito dal backend (DocumentResponse, chiavi snake_case). */
interface DocumentOcrRecordWire {
  id: number;
  status: string;
  raw_text?: string | null;
  ocr_header_json?: string | null;
  ocr_items_json?: string | null;
  ocr_engine?: string | null;
  ocr_processing_ms?: number | null;
  ocr_error?: string | null;
}

/**
 * Esegue l'OCR su un documento già caricato sul backend (POST /documents/{id}/ocr).
 * Il backend risponde con DocumentResponse in snake_case (vedi
 * docs/documents-api-contract.md): qui viene convertito in OCRRunResponse.
 */
export async function runOcr(documentId: number): Promise<OCRRunResponse> {
  const response = await apiClient.post<DocumentOcrRecordWire>(`${API_BASE}/${documentId}/ocr`, {}, { timeout: OCR_EXTRACT_TIMEOUT_MS });
  const d = response.data;
  return {
    id: d.id,
    status: d.status,
    rawText: d.raw_text ?? null,
    ocrHeaderJson: d.ocr_header_json ?? null,
    ocrItemsJson: d.ocr_items_json ?? null,
    ocrEngine: d.ocr_engine ?? null,
    ocrProcessingMs: d.ocr_processing_ms ?? null,
    ocrError: d.ocr_error ?? null,
  };
}

/** Restituisce il risultato OCR salvato (GET /documents/{id}/ocr/result). */
export async function getOcrResult(documentId: number): Promise<{
  rawText: string;
  header: Record<string, unknown>;
  items: Record<string, unknown>[];
  engine: string;
  processingTimeMs: number;
}> {
  const response = await apiClient.get(`${API_BASE}/${documentId}/ocr/result`);
  return response.data;
}

/** Salva la review operatore (PUT /documents/{id}/review). */
export async function saveReview(documentId: number, payload: ReviewRequest): Promise<OCRRunResponse> {
  const response = await apiClient.put<OCRRunResponse>(`${API_BASE}/${documentId}/review`, payload);
  return response.data;
}

/** Restituisce la review salvata (GET /documents/{id}/review). */
export async function getReview(documentId: number): Promise<ReviewResponse> {
  const response = await apiClient.get<ReviewResponse>(`${API_BASE}/${documentId}/review`);
  return response.data;
}

/** Crea lotti e movimenti di carico da un documento revisionato (POST /documents/{id}/create-lots). */
export async function createLots(documentId: number, payload: CreateLotsRequest): Promise<CreateLotsResponse> {
  const response = await apiClient.post<CreateLotsResponse>(`${API_BASE}/${documentId}/create-lots`, payload);
  return response.data;
}
