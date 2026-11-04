/**
 * Test helpers for E2E tests.
 * Provides common utilities for interacting with the Documents/OCR page.
 */

import { Page, Locator, expect } from '@playwright/test';
import { scenarioAWithAnomalies, scenarioBNoAnomalies, createSuccessResponse } from '../fixtures/ocr-responses';

/** Test user credentials (admin has canCreate capability) */
export const TEST_USER = {
  username: 'admin',
  password: 'password',
};

/** Login as admin user */
export async function loginAsAdmin(page: Page) {
  await page.goto('/');
  // The app uses demo credentials: admin/password
  await page.fill('input[type="text"]', TEST_USER.username);
  await page.fill('input[type="password"]', TEST_USER.password);
  await page.click('button:has-text("Entra")');
  await expect(page).toHaveURL(/.*\/dashboard/);
}

/** Navigate to Documents page */
export async function gotoDocuments(page: Page) {
  await page.click('a[href="/documents"], nav a:has-text("Documenti")');
  await expect(page).toHaveURL(/.*\/documents/);
}

/** Mock OCR API endpoint with a successful response */
export async function mockOCRSuccess(page: Page, response: ReturnType<typeof createSuccessResponse>) {
  await page.route('**/ocr/extract', async (route) => {
    // Verify it's a multipart/form-data request
    const request = route.request();
    const url = request.url();
    const contentType = request.headers()['content-type'] || '';
    console.log('[MOCK] OCR request intercepted:', url, contentType);
    if (!contentType.includes('multipart/form-data')) {
      console.warn('[MOCK] OCR request is not multipart/form-data:', contentType);
    }
    // Simulate processing delay so loading state is visible
    await new Promise(resolve => setTimeout(resolve, 500));
    const responseBody = JSON.stringify(response.body);
    console.log('[MOCK] Response body length:', responseBody.length);
    await route.fulfill({
      status: response.status,
      contentType: 'application/json',
      body: responseBody,
    });
    console.log('[MOCK] OCR response fulfilled');
  });
}

/** Mock OCR API endpoint with an error response */
export async function mockOCRError(page: Page, status: number, message: string) {
  await page.route('**/ocr/extract', async (route) => {
    // Simulate processing delay so loading state is visible
    await new Promise(resolve => setTimeout(resolve, 500));
    await route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'error', message }),
    });
  });
}

/** Mock OCR API to simulate network failure */
export async function mockOCRNetworkError(page: Page) {
  await page.route('**/ocr/extract', async (route) => {
    // Simulate processing delay
    await new Promise(resolve => setTimeout(resolve, 500));
    await route.abort('failed');
  });
}

/** Upload a file for OCR processing */
export async function uploadFile(page: Page, fileName: string = 'test.pdf') {
  // Create a dummy file
  const fileContent = 'dummy pdf content';
  await page.setInputFiles('input[type="file"]', {
    name: fileName,
    mimeType: 'application/pdf',
    buffer: Buffer.from(fileContent),
  });
}

/** Click "Esegui OCR" button and wait for processing */
export async function runOCR(page: Page) {
  await page.click('button:has-text("Esegui OCR")');
  // Wait for loading state - use regex to match with or without ellipsis
  await expect(page.locator('text=/Elaborazione OCR in corso/')).toBeVisible({ timeout: 10000 });
}

/** Wait for OCR results to be displayed */
export async function waitForOCRResults(page: Page, expectedItemCount?: number, expectedFirstProduct?: string) {
  await expect(page.locator('text=Prodotti estratti')).toBeVisible({ timeout: 30000 });
  if (expectedItemCount !== undefined) {
    // Find visible product name input (desktop table view)
    const firstInput = page.locator('input[placeholder="Nome prodotto"]').filter({ visible: true }).first();
    await expect(firstInput).toBeVisible({ timeout: 10000 });
    if (expectedFirstProduct) {
      await expect(firstInput).toHaveValue(expectedFirstProduct);
    }
  }
}

/** Get review item by product name */
export function getReviewItem(page: Page, productName: string): Locator {
  // Find the visible item container by product name (desktop table row)
  const input = page.locator(`input[placeholder="Nome prodotto"]`).filter({ visible: true }).filter({ hasValue: productName }).first();
  // Go up to the table row (tr) or mobile card container
  return input.locator('..').locator('..');
}

/** Check if an element has a specific text */
export async function expectTextVisible(page: Page, text: string, options?: { timeout?: number }) {
  await expect(page.locator(`text=${text}`).first()).toBeVisible({ timeout: options?.timeout || 10000 });
}

/** Check header anomaly badge count */
export async function getHeaderAnomalyCount(page: Page): Promise<number> {
  // Target the header anomaly badge specifically: "N anomalia/e da verificare" (with accent)
  const badge = page.locator('text=/\\d+ anomali[àa].*da verificare/i').first();
  const isVisible = await badge.isVisible({ timeout: 2000 }).catch(() => false);
  if (isVisible) {
    const text = await badge.textContent();
    const match = text?.match(/(\d+)/);
    return match ? parseInt(match[1], 10) : 0;
  }
  return 0;
}

/** Check total anomaly badge count */
export async function getTotalAnomalyCount(page: Page): Promise<number> {
  const badge = page.locator('text=/\\d+ anomalie totali/i').first();
  if (await badge.isVisible({ timeout: 2000 }).catch(() => false)) {
    const text = await badge.textContent();
    const match = text?.match(/(\d+)/);
    return match ? parseInt(match[1], 10) : 0;
  }
  return 0;
}

/** Click "Applica a tutte N righe" button */
export async function applyGlobalLotCode(page: Page) {
  await page.click('button:has-text("Applica a tutte")');
}

/** Click "Rivedi singolarmente" button */
export async function dismissGlobalLotProposal(page: Page) {
  await page.click('button:has-text("Rivedi singolarmente")');
}

/** Click "Usa come lotto" button for a specific item */
export async function applySuggestedLotCode(page: Page, productName: string) {
  const item = getReviewItem(page, productName);
  await item.locator('button:has-text("Usa come lotto")').click();
}

/** Check if "Lotto proposto dal numero documento — da conferma" is visible */
export async function expectProposedLotCodeVisible(page: Page, productName: string, lotCode: string) {
  const item = getReviewItem(page, productName);
  await expect(item.locator(`text=Lotto proposto dal numero documento — da confermare: ${lotCode}`)).toBeVisible();
}

/** Check if "Lotto mancante" warning is visible */
export async function expectMissingLotWarningVisible(page: Page, productName: string) {
  const item = getReviewItem(page, productName);
  // UI shows: "Il lotto non è stato rilevato. Inserire manualmente o usare il lotto suggerito."
  await expect(item.locator('text=Il lotto non è stato rilevato')).toBeVisible();
}

/** Check if "Lotto mancante" warning is NOT visible */
export async function expectMissingLotWarningHidden(page: Page, productName: string) {
  const item = getReviewItem(page, productName);
  await expect(item.locator('text=Il lotto non è stato rilevato')).not.toBeVisible();
}

/** Check if unit uncertainty warning is visible */
export async function expectUnitUncertaintyWarning(page: Page, productName: string) {
  const item = getReviewItem(page, productName);
  await expect(item.locator('text=Unità incerta').first()).toBeVisible();
}

/** Check if quantity inferred warning is visible */
export async function expectQuantityInferredWarning(page: Page, productName: string) {
  const item = getReviewItem(page, productName);
  // Match the Italian text: "La quantità è stata inferita da importo e prezzo unitario"
  await expect(item.locator('text=quantità è stata inferita').first()).toBeVisible();
}

/** Check if confidence badge is visible and distinguishable from "Da controllare" */
export async function expectConfidenceBadgeVisible(page: Page, productName: string, confidence: 'Alta' | 'Media' | 'Bassa') {
  const item = getReviewItem(page, productName);
  // ConfidenceBadge renders just the label (e.g., "Media") with an icon
  await expect(item.locator(`text=${confidence}`).first()).toBeVisible();
}

/** Check if "Da controllare" status is visible for a field */
export async function expectFieldNeedsReview(page: Page, fieldLabel: string) {
  await expect(page.locator(`text=Da controllare`).first()).toBeVisible();
}

/** Check if "Nessuna verifica richiesta" status is visible */
export async function expectFieldNoReviewNeeded(page: Page, fieldLabel: string) {
  await expect(page.locator(`text=Nessuna verifica richiesta`).first()).toBeVisible();
}

/** Modify a field value */
export async function modifyField(page: Page, productName: string, fieldLabel: string, newValue: string) {
  const item = productName ? getReviewItem(page, productName) : page;
  // Map field labels to input name attributes for header fields
  const nameMap: Record<string, string> = {
    'Numero documento': 'documentNumber',
    'Data documento': 'documentDate',
    'Fornitore': 'supplierName',
    'Destinatario': 'recipientName',
    'Lotto documento': 'documentLotCode',
    'Note documento': 'notes',
    'Note': 'notes',
    'Quantità': 'quantity',
    'Unità': 'unit',
    'Lotto': 'lotCode',
    'Scadenza': 'expiryDate',
  };
  const nameAttr = nameMap[fieldLabel];
  // Try multiple selectors for both mobile card view (label + input) and desktop table view (direct input)
  const selectors = [
    `label:has-text("${fieldLabel}") + input`,
    `label:has-text("${fieldLabel}") + select`,
    `label:has-text("${fieldLabel}") ~ input`,
    `label:has-text("${fieldLabel}") ~ select`,
    `input[placeholder="${fieldLabel}"]`,
    `input[type="number"]:near(label:has-text("${fieldLabel}"))`,
    `select:near(label:has-text("${fieldLabel}"))`,
  ];
  if (nameAttr) {
    selectors.unshift(`input[name="${nameAttr}"]`, `select[name="${nameAttr}"]`, `textarea[name="${nameAttr}"]`);
  }
  const input = item.locator(selectors.join(', ')).first();
  await input.fill(newValue);
}

/** Check if "Modificato" indicator is visible */
export async function expectModifiedIndicator(page: Page, productName: string, fieldLabel: string) {
  const item = getReviewItem(page, productName);
  await expect(item.locator('text=(modificato)').first()).toBeVisible();
}

/** Check "Crea lotti inventario" button state */
export async function expectCreateLotsDisabled(page: Page, reason?: string) {
  const button = page.locator('button:has-text("Crea lotti inventario")');
  await expect(button).toBeDisabled();
  if (reason) {
    await expect(page.locator(`text=${reason}`)).toBeVisible();
  }
}

/** Check "Crea lotti inventario" button is enabled */
export async function expectCreateLotsEnabled(page: Page) {
  const button = page.locator('button:has-text("Crea lotti inventario")');
  await expect(button).toBeEnabled();
}

/** Click "Salva Documento" */
export async function clickSaveDocument(page: Page) {
  // Handle the native alert that appears after save
  let dialogHandled = false;
  const alertPromise = new Promise<void>((resolve) => {
    page.once('dialog', async (dialog) => {
      console.log('[TEST] Save dialog triggered:', dialog.message());
      dialogHandled = true;
      await dialog.accept();
      resolve();
    });
  });

  await page.click('button:has-text("Salva Documento")');

  // Wait for dialog with timeout
  try {
    await Promise.race([
      alertPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Save dialog did not appear')), 5000))
    ]);
  } catch (e) {
    console.log('[TEST] Dialog not handled:', dialogHandled, e);
    throw e;
  }

  // Wait for React state to update after reset()
  await page.waitForTimeout(1000);

  // Verify we're back at a state where save succeeded (upload state or document list updated)
  await expect(page.locator('h1:has-text("Documenti")')).toBeVisible({ timeout: 10000 });
}

/** Click "Annulla e scarta" and confirm */
export async function clickCancelAndDiscard(page: Page, confirm: boolean = true) {
  // Set up dialog handler before clicking
  const dialogPromise = new Promise<void>((resolve) => {
    page.once('dialog', async (dialog) => {
      if (confirm) {
        await dialog.accept();
      } else {
        await dialog.dismiss();
      }
      resolve();
    });
  });

  await page.click('button:has-text("Annulla e scarta")');
  await dialogPromise;

  if (confirm) {
    await expect(page.locator('input[type="file"]')).toBeVisible({ timeout: 5000 });
  }
}

/** Check if we're back at upload state */
export async function expectUploadState(page: Page) {
  await expect(page.locator('text=Carica immagine o PDF')).toBeVisible();
  await expect(page.locator('input[type="file"]')).toBeVisible();
}

/** Re-export fixtures for test convenience */
export { scenarioAWithAnomalies, scenarioBNoAnomalies, createSuccessResponse } from '../fixtures/ocr-responses';