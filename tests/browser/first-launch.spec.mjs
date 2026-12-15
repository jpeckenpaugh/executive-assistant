import { test, expect } from '@playwright/test';
import { blockExternalAssets, createTaskViaUi, dbCall, gotoWorkspace, listRecords, waitForHeading } from './helpers.mjs';

test.beforeEach(async ({ page }) => {
  await blockExternalAssets(page);
});

test('first launch seeds once and a created task survives a fresh page load', async ({ page }) => {
  await gotoWorkspace(page);
  await waitForHeading(page, 'Daily dashboard');

  const expectedSamples = {
    contacts: 8,
    tasks: 11,
    commitments: 8,
    notes: 7,
    reminders: 6,
    inbox_items: 7
  };
  for (const [type, count] of Object.entries(expectedSamples)) {
    const rows = await listRecords(page, type);
    expect(rows.length, `${type} seed count`).toBe(count);
  }
  const seededOnce = (await listRecords(page, 'tasks')).filter((row) => row.title === 'Review weekly priorities');
  expect(seededOnce).toHaveLength(1);

  await createTaskViaUi(page, {
    title: 'Persistent browser task',
    description: 'Created through the packaged app UI',
    priority: 'high'
  });

  // Fresh page load in the same browser context/profile (same hash route after reload).
  await page.reload();
  await waitForHeading(page, 'Tasks');
  await expect(page.locator('#app')).toContainText('Persistent browser task');

  const afterReload = await listRecords(page, 'tasks');
  expect(afterReload).toHaveLength(11 + 1);
  expect(afterReload.filter((row) => row.title === 'Persistent browser task')).toHaveLength(1);
  expect(afterReload.filter((row) => row.title === 'Review weekly priorities')).toHaveLength(1);
  for (const [type, count] of Object.entries(expectedSamples)) {
    if (type === 'tasks') continue;
    expect((await listRecords(page, type)).length, `${type} seed count after reload`).toBe(count);
  }

  await expect(page.locator('#app')).toContainText('Review weekly priorities');

  // Dashboard navigation and stats still work in the fresh page load.
  await page.locator('#nav a.nav-link', { hasText: 'Dashboard' }).click();
  await waitForHeading(page, 'Daily dashboard');
  const dashboard = await dbCall(page, 'dashboard.get');
  expect(dashboard.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});
