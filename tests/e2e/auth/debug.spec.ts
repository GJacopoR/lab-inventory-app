/**
 * Minimal debug test for auth
 */

import { test, expect, Page } from '@playwright/test';

test.describe('Debug Auth', () => {
  test('should load login page', async ({ page }) => {
    // Capture console messages
    page.on('console', msg => console.log(`[Browser Console] ${msg.type()}: ${msg.text()}`));
    page.on('pageerror', error => console.log(`[Browser Error] ${error.message}`));

    console.log('Navigating to /');
    await page.goto('/');

    // Wait a bit for React to render
    await page.waitForTimeout(2000);

    // Debug: print page content
    const content = await page.content();
    console.log('Page content:', content.substring(0, 3000));

    // Wait for React app to mount by checking for the main title
    await expect(page.locator('h1:has-text("Lab Inventory PWA")')).toBeVisible({ timeout: 30000 });
    console.log('React app mounted');

    // Wait for login form
    await expect(page.locator('input[type="text"]').first()).toBeVisible({ timeout: 30000 });
    console.log('Login form visible');

    // Fill credentials
    await page.fill('input[type="text"]', 'admin');
    await page.fill('input[type="password"]', 'password');
    console.log('Credentials filled');

    // Submit login
    await page.click('button:has-text("Entra")');
    console.log('Login clicked');

    // Wait for redirect to dashboard
    await expect(page).toHaveURL(/.*\/dashboard/, { timeout: 30000 });
    console.log('Redirected to dashboard');

    // Check for user info
    await expect(page.locator('text=admin').first()).toBeVisible({ timeout: 10000 });
    console.log('User info visible');
  });
});