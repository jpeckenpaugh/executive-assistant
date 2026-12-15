import { test, expect } from '@playwright/test';
import { blockExternalAssets, createTaskViaUi, gotoWorkspace, listRecords, waitForHeading } from './helpers.mjs';

test.beforeEach(async ({ page }) => {
  await blockExternalAssets(page);
});

test('welcome page stays usable with blocked idx.js and launches the workspace', async ({ page }) => {
  const failedRequests = [];
  page.on('requestfailed', (request) => {
    if (request.url().includes('idx.getops.net')) failedRequests.push(request.url());
  });

  await page.goto('/index.html');
  await expect(page.locator('#welcome h1')).toBeVisible();
  const cta = page.locator('a.cta');
  await expect(cta).toBeVisible();
  await expect(cta).toHaveAttribute('href', './workspace/');
  await expect(cta).toContainText('Open the browser workspace');
  expect(failedRequests.length).toBeGreaterThanOrEqual(1);

  await cta.click();
  await expect(page).toHaveURL(/\/workspace\/(?:#.*)?$/);
  await waitForHeading(page, 'Daily dashboard');
  await expect(page.locator('#nav .nav-link')).toHaveCount(9);
});

test('workspace remains usable without AI configuration and when INDEX is blocked', async ({ page }) => {
  await gotoWorkspace(page);
  const before = await listRecords(page, 'tasks').then((rows) => rows.length);

  // No key configured: the AI command reports a clear error and writes nothing.
  await page.locator('#ai-command-input').fill('Add a task without configuring AI');
  await page.locator('#ai-command-form button[type="submit"]').click();
  await expect(page.locator('#flash')).toContainText('Please configure your AI API key');
  await expect(page.locator('#ai-command-modal')).toHaveCount(0);
  expect(await listRecords(page, 'tasks')).toHaveLength(before);

  // Dashboard navigation and manual editing still work.
  await page.locator('#nav a.nav-link', { hasText: 'Tasks' }).click();
  await waitForHeading(page, 'Tasks');
  await createTaskViaUi(page, { title: 'Offline manual task', priority: 'medium' });
  const tasks = await listRecords(page, 'tasks');
  expect(tasks).toHaveLength(before + 1);
  expect(tasks.filter((row) => row.title === 'Offline manual task')).toHaveLength(1);

  await page.locator('#nav a.nav-link', { hasText: 'Dashboard' }).click();
  await waitForHeading(page, 'Daily dashboard');
  await expect(page.locator('[data-plan-day]')).toBeVisible();
  await expect(page.locator('[data-go="/tasks/new"]')).toBeVisible();
});

test('welcome page and workspace actions remain visible at a narrow mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });

  await page.goto('/index.html');
  const cta = page.locator('a.cta');
  await expect(cta).toBeVisible();
  const ctaBox = await cta.boundingBox();
  expect(ctaBox).not.toBeNull();
  expect(ctaBox.x).toBeGreaterThanOrEqual(0);
  expect(ctaBox.x + ctaBox.width).toBeLessThanOrEqual(391);

  await gotoWorkspace(page);
  await waitForHeading(page, 'Daily dashboard');
  const navLinks = page.locator('#nav .nav-link');
  await expect(navLinks).toHaveCount(9);
  for (const label of ['Dashboard', 'Tasks', 'Commitments', 'Contacts', 'Workspace']) {
    await expect(page.locator('#nav .nav-link', { hasText: label })).toBeVisible();
  }
  await expect(page.locator('[data-go="/tasks/new"]')).toBeVisible();
  await expect(page.locator('[data-plan-day]')).toBeVisible();

  // Planner modal keeps both actions visible on a narrow viewport.
  await page.locator('[data-plan-day]').click();
  const modal = page.locator('#plan-day-modal');
  await expect(modal).toBeVisible();
  await expect(modal.locator('[data-plan-cancel]')).toBeVisible();
  await expect(modal.locator('[data-plan-apply]')).toBeVisible();
  const dialogBox = await modal.locator('.plan-dialog').boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(dialogBox.x).toBeGreaterThanOrEqual(0);
  expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(391);
  await modal.locator('[data-plan-cancel]').click();
  await expect(modal).toHaveCount(0);

  // New task form and Save action are reachable and visible.
  await page.locator('#nav a.nav-link', { hasText: 'Tasks' }).click();
  await waitForHeading(page, 'Tasks');
  await page.locator('[data-go="/tasks/new"]').click();
  await waitForHeading(page, 'New task');
  await expect(page.locator('#title')).toBeVisible();
  const saveButton = page.locator('form[data-form-type="tasks"] button[type="submit"], form[data-form-type="tasks"] button:not([type])').first();
  await expect(saveButton).toBeVisible();
  const saveBox = await saveButton.boundingBox();
  expect(saveBox).not.toBeNull();
  expect(saveBox.x).toBeGreaterThanOrEqual(0);
  expect(saveBox.x + saveBox.width).toBeLessThanOrEqual(391);
});
