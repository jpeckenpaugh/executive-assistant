import { readFile, writeFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { blockExternalAssets, createTaskViaUi, gotoWorkspace, listRecords, waitForHeading } from './helpers.mjs';

test.beforeEach(async ({ page }) => {
  await blockExternalAssets(page);
});

test('browser form validation preserves input and commits no partial record', async ({ page }) => {
  await gotoWorkspace(page);
  const before = await listRecords(page, 'tasks');

  await page.locator('#nav a.nav-link', { hasText: 'Tasks' }).click();
  await waitForHeading(page, 'Tasks');
  await page.locator('[data-go="/tasks/new"]').click();
  await waitForHeading(page, 'New task');

  // Native browser required-field validation blocks submission and keeps the rest of the input.
  await page.locator('#description').fill('Preserved description');
  await page.locator('form[data-form-type="tasks"] button[type="submit"], form[data-form-type="tasks"] button:not([type])').first().click();
  await expect(page).toHaveURL(/#\/tasks\/new$/);
  expect(await page.locator('#title').evaluate((el) => el.validity.valueMissing)).toBe(true);
  await expect(page.locator('#description')).toHaveValue('Preserved description');
  expect(await listRecords(page, 'tasks')).toHaveLength(before.length);

  // Worker-side validation (equivalent of HTTP 422 in the browser app) reports the field error
  // and leaves the form input and workspace unchanged.
  await page.locator('#title').fill('Invalid priority preserved');
  await page.locator('#priority').evaluate((select) => {
    const option = new Option('urgent', 'urgent');
    select.appendChild(option);
    select.value = 'urgent';
  });
  await page.locator('form[data-form-type="tasks"] button[type="submit"], form[data-form-type="tasks"] button:not([type])').first().click();
  await expect(page.locator('#flash')).toContainText('Invalid priority');
  await expect(page).toHaveURL(/#\/tasks\/new$/);
  await expect(page.locator('#title')).toHaveValue('Invalid priority preserved');
  await expect(page.locator('#description')).toHaveValue('Preserved description');
  expect(await listRecords(page, 'tasks')).toHaveLength(before.length);
  expect((await listRecords(page, 'tasks')).some((row) => row.title === 'Invalid priority preserved')).toBe(false);
});

test('export downloads a valid SQLite workspace backup', async ({ page }) => {
  await gotoWorkspace(page);
  await page.locator('#nav a.nav-link', { hasText: 'Workspace' }).click();
  await waitForHeading(page, 'Workspace');
  const countsBefore = {};
  for (const type of ['tasks', 'commitments', 'contacts', 'notes', 'reminders', 'inbox_items']) {
    countsBefore[type] = (await listRecords(page, type)).length;
  }
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-workspace="export"]').click()
  ]);
  expect(download.suggestedFilename()).toMatch(/^executive-assistant-\d{4}-\d{2}-\d{2}\.db$/);
  const downloadPath = await download.path();
  const bytes = await readFile(downloadPath);
  expect(bytes.byteLength).toBeGreaterThan(1000);
  expect(bytes.subarray(0, 15).toString('utf8')).toBe('SQLite format 3');
  await expect(page.locator('#flash')).toContainText('Database exported');
  // Export is read-only: workspace counts stay unchanged.
  for (const type of Object.keys(countsBefore)) {
    expect((await listRecords(page, type)).length).toBe(countsBefore[type]);
  }
});

test('export and import round-trip valid data', async ({ page }, testInfo) => {
  // workspace.import validates the candidate database, swaps it in outside the
  // SQL transaction, then persists atomically to OPFS.
  await gotoWorkspace(page);
  await createTaskViaUi(page, { title: 'Round trip task', priority: 'high' });
  const exportedCounts = {};
  for (const type of ['tasks', 'commitments', 'contacts', 'notes', 'reminders', 'inbox_items']) {
    exportedCounts[type] = (await listRecords(page, type)).length;
  }

  await page.locator('#nav a.nav-link', { hasText: 'Workspace' }).click();
  await waitForHeading(page, 'Workspace');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-workspace="export"]').click()
  ]);
  expect(download.suggestedFilename()).toMatch(/^executive-assistant-\d{4}-\d{2}-\d{2}\.db$/);
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const exportedBytes = await readFile(downloadPath);
  expect(exportedBytes.byteLength).toBeGreaterThan(1000);
  expect(exportedBytes.subarray(0, 15).toString('utf8')).toBe('SQLite format 3');

  // Change the active workspace before importing the backup.
  await createTaskViaUi(page, { title: 'Transient task after export' });
  await page.locator('#nav a.nav-link', { hasText: 'Workspace' }).click();
  await waitForHeading(page, 'Workspace');
  await page.locator('#import-file').setInputFiles(downloadPath);
  await expect(page.locator('#flash')).toContainText('Workspace imported', { timeout: 5000 });
  await expect.poll(async () => (await listRecords(page, 'tasks')).some((row) => row.title === 'Transient task after export')).toBe(false);

  for (const type of Object.keys(exportedCounts)) {
    expect((await listRecords(page, type)).length, `${type} after round-trip import`).toBe(exportedCounts[type]);
  }
  const roundTripped = await listRecords(page, 'tasks');
  expect(roundTripped.filter((row) => row.title === 'Round trip task')).toHaveLength(1);
  expect(roundTripped.some((row) => row.title === 'Transient task after export')).toBe(false);
});

test('reject corrupt or incompatible files without replacing the active workspace', async ({ page }, testInfo) => {
  await gotoWorkspace(page);
  await createTaskViaUi(page, { title: 'Active workspace marker', priority: 'high' });
  await page.locator('#nav a.nav-link', { hasText: 'Workspace' }).click();
  await waitForHeading(page, 'Workspace');

  const types = ['tasks', 'commitments', 'contacts', 'notes', 'reminders', 'inbox_items'];
  const activeBeforeReject = {};
  for (const type of types) {
    activeBeforeReject[type] = (await listRecords(page, type)).length;
  }

  const corruptPath = testInfo.outputPath('corrupt.db');
  await writeFile(corruptPath, Buffer.from('this is not a sqlite database at all'));
  await page.locator('#import-file').setInputFiles(corruptPath);
  await expect(page.locator('#flash .alert-danger')).toBeVisible();
  await expect(page.locator('#flash')).not.toContainText('Workspace imported');
  await expect.poll(async () => (await listRecords(page, 'tasks')).some((row) => row.title === 'Active workspace marker')).toBe(true);
  for (const type of types) {
    expect((await listRecords(page, type)).length, `${type} after corrupt import`).toBe(activeBeforeReject[type]);
  }

  // Build a valid SQLite file with an unsupported schema revision using the app's own sql.js.
  const incompatibleBase64 = await page.evaluate(async () => {
    const { db } = await import('/js/db/client.js');
    const buffer = await db.call('workspace.export');
    if (!globalThis.initSqlJs) {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/vendor/sql.js/sql-wasm.js';
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      });
    }
    const SQL = await globalThis.initSqlJs({ locateFile: () => '/vendor/sql.js/sql-wasm.wasm' });
    const candidate = new SQL.Database(new Uint8Array(buffer));
    candidate.run("UPDATE app_meta SET value='incompatible-revision-test' WHERE key='schema_revision'");
    const bytes = candidate.export();
    candidate.close();
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  });
  const incompatiblePath = testInfo.outputPath('incompatible-revision.db');
  await writeFile(incompatiblePath, Buffer.from(incompatibleBase64, 'base64'));
  await page.locator('#import-file').setInputFiles(incompatiblePath);
  await expect(page.locator('#flash')).toContainText('Unsupported Executive Assistant workspace revision');
  await expect.poll(async () => (await listRecords(page, 'tasks')).some((row) => row.title === 'Active workspace marker')).toBe(true);
  for (const type of types) {
    expect((await listRecords(page, type)).length, `${type} after incompatible import`).toBe(activeBeforeReject[type]);
  }
});
