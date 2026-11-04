/**
 * Hook for OCR extraction - manages loading state, errors, and abort logic.
 */

import { useState, useCallback, useRef, useEffect } from 'react';
import { extractOCR, getOCRErrorMessage, isOCRErrorRetryable, type OCRExtractResponse } from '../services/ocrApi';
import type { OCRApiError } from '../../docs/ocr-api-types';

export interface UseOCSExtractReturn {
  extract: (file: File) => Promise<OCRExtractResponse | null>;
  isLoading: boolean;
  error: OCRApiError | null;
  errorMessage: string | null;
  isRetryable: boolean;
  abort: () => void;
  clearError: () => void;
}

/**
 * Custom hook for OCR extraction with proper state management.
 */
export function useOCSExtract(): UseOCSExtractReturn {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<OCRApiError | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Clear error when starting new extraction
  const clearError = useCallback(() => {
    setError(null);
  }, []);

  // Abort current extraction
  const abort = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsLoading(false);
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  const extract = useCallback(async (file: File): Promise<OCRExtractResponse | null> => {
    // Create new abort controller for this request
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    clearError();

    try {
      const result = await extractOCR(file, controller.signal);
      setIsLoading(false);
      abortControllerRef.current = null;
      return result;
    } catch (err) {
      setIsLoading(false);
      abortControllerRef.current = null;

      if (err instanceof DOMException && err.name === 'AbortError') {
        // User cancelled - don't set error state
        return null;
      }

      const ocrError = err as OCRApiError;
      setError(ocrError);
      return null;
    }
  }, [clearError]);

  const errorMessage = error ? getOCRErrorMessage(new Error(error.message)) : null;
  const isRetryable = error ? isOCRErrorRetryable(new Error(error.message)) : false;

  return {
    extract,
    isLoading,
    error,
    errorMessage,
    isRetryable,
    abort,
    clearError,
  };
}