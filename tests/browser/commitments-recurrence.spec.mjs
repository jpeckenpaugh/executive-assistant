import { test, expect } from '@playwright/test';
import { actionRecord, blockExternalAssets, createTaskViaUi, dbCall, gotoWorkspace, listRecords, waitForHeading } from './helpers.mjs';

test.beforeEach(async ({ page }) => {
  await blockExternalAssets(page);
});

test('commitment overlap warns without silently moving the existing meeting', async ({ page }) => {
  await gotoWorkspace(page);
  const commitmentsBefore = await listRecords(page, 'commitments');
  const existing = commitmentsBefore.find((row) => row.title === 'Product planning');
  expect(existing).toBeTruthy();
  const originalStart = existing.starts_at;
  const overlappingStart = originalStart.slice(0, 16);

  await page.locator('#nav a.nav-link', { hasText: 'Commitments' }).click();
  await waitForHeading(page, 'Commitments');
  await page.locator('[data-go="/commitments/new"]').click();
  await waitForHeading(page, 'New commitment');
  await page.locator('#title').fill('Conflicting planning meeting');
  await page.locator('#kind').selectOption('meeting');
  await page.locator('#starts_at').fill(overlappingStart);
  await page.locator('#duration_minutes').fill('30');
  await page.locator('#location').fill('Room B');
  await page.locator('form[data-form-type="commitments"] button[type="submit"], form[data-form-type="commitments"] button:not([type])').first().click();
  await waitForHeading(page, 'Commitments');

  await expect(page.locator('#flash')).toContainText('overlap warning');
  await expect(page.locator('#app')).toContainText('Conflicting planning meeting');

  const commitmentsAfter = await listRecords(page, 'commitments');
  expect(commitmentsAfter).toHaveLength(commitmentsBefore.length + 1);

  const unchanged = commitmentsAfter.find((row) => row.id === existing.id);
  expect(unchanged.starts_at).toBe(originalStart);
  expect(unchanged.duration_minutes).toBe(existing.duration_minutes);
  expect(unchanged.status).toBe('scheduled');
  expect(unchanged.title).toBe('Product planning');

  const conflict = commitmentsAfter.find((row) => row.title === 'Conflicting planning meeting');
  expect(conflict).toBeTruthy();
  expect(conflict.starts_at).toBe(overlappingStart);
  expect(conflict.duration_minutes).toBe(30);
  expect(conflict.status).toBe('scheduled');
});

test('completing a recurring task advances the next occurrence once and repeat completion is a no-op', async ({ page }) => {
  await gotoWorkspace(page);
  await createTaskViaUi(page, {
    title: 'Weekly UI report',
    description: 'Recurrence regression fixture',
    priority: 'medium',
    dueAt: '2030-01-01T09:00',
    recurrence: 'weekly'
  });

  const rowsBefore = await listRecords(page, 'tasks');
  const original = rowsBefore.find((row) => row.title === 'Weekly UI report');
  expect(original).toBeTruthy();
  expect(original.status).toBe('open');
  expect(original.recurrence).toBe('weekly');
  expect(original.due_at).toBe('2030-01-01T09:00');

  // Complete through the listing UI action.
  const row = page.locator('.record-row', { hasText: 'Weekly UI report' });
  await row.locator('button[data-action="complete"]').click();
  await expect(page.locator('#flash')).toContainText('Saved');
  await expect(page.locator('#app .record-row', { hasText: 'Weekly UI report' })).toHaveCount(2);

  const occurrences = (await listRecords(page, 'tasks')).filter((row) => row.title === 'Weekly UI report');
  expect(occurrences).toHaveLength(2);
  const completed = occurrences.find((row) => row.id === original.id);
  const following = occurrences.find((row) => row.id !== original.id);
  expect(completed.status).toBe('completed');
  expect(completed.completed_at).toBeTruthy();
  expect(following.status).toBe('open');
  expect(following.source_task_id).toBe(original.id);
  expect(following.recurrence).toBe('weekly');
  expect(following.due_at).toBe('2030-01-08T09:00:00');

  // Completing the same original record again must not create another occurrence.
  await actionRecord(page, 'tasks', original.id, 'complete');
  const afterRepeat = (await listRecords(page, 'tasks')).filter((row) => row.title === 'Weekly UI report');
  expect(afterRepeat).toHaveLength(2);

  // Completed occurrence is still visible/editable state via the worker API.
  const fetched = await dbCall(page, 'records.get', { type: 'tasks', id: original.id });
  expect(fetched.status).toBe('completed');
});
