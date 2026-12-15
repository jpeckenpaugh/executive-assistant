import { test, expect } from '@playwright/test';
import { blockExternalAssets, gotoWorkspace, listRecords, waitForHeading } from './helpers.mjs';

test.beforeEach(async ({ page }) => {
  await blockExternalAssets(page);
});

test('linked browser reminders keep their related record and snooze/ack update only the target reminder', async ({ page }) => {
  await gotoWorkspace(page);
  const tasks = await listRecords(page, 'tasks');
  const commitments = await listRecords(page, 'commitments');
  const task = tasks.find((row) => row.title === 'Review weekly priorities');
  const commitment = commitments.find((row) => row.title === 'Product planning');
  expect(task).toBeTruthy();
  expect(commitment).toBeTruthy();

  await page.locator('#nav a.nav-link', { hasText: 'Reminders' }).click();
  await waitForHeading(page, 'Reminders');

  // Create a reminder linked to a task through the UI.
  await page.locator('[data-go="/reminders/new"]').click();
  await waitForHeading(page, 'New reminder');
  await page.locator('#title').fill('Linked task reminder');
  await page.locator('#remind_at').fill('2030-03-01T09:00');
  await page.locator('#task_id').selectOption(String(task.id));
  await page.locator('form[data-form-type="reminders"] button[type="submit"], form[data-form-type="reminders"] button:not([type])').first().click();
  await waitForHeading(page, 'Reminders');
  await expect(page.locator('#app')).toContainText('Linked task reminder');

  // Create a reminder linked to a commitment through the UI.
  await page.locator('[data-go="/reminders/new"]').click();
  await waitForHeading(page, 'New reminder');
  await page.locator('#title').fill('Linked commitment reminder');
  await page.locator('#remind_at').fill('2030-03-02T09:00');
  await page.locator('#commitment_id').selectOption(String(commitment.id));
  await page.locator('form[data-form-type="reminders"] button[type="submit"], form[data-form-type="reminders"] button:not([type])').first().click();
  await waitForHeading(page, 'Reminders');
  await expect(page.locator('#app')).toContainText('Linked commitment reminder');

  const created = await listRecords(page, 'reminders');
  const taskReminder = created.find((row) => row.title === 'Linked task reminder');
  const commitmentReminder = created.find((row) => row.title === 'Linked commitment reminder');
  expect(taskReminder.task_id).toBe(task.id);
  expect(taskReminder.commitment_id).toBeNull();
  expect(commitmentReminder.commitment_id).toBe(commitment.id);
  expect(commitmentReminder.task_id).toBeNull();

  // The reminder editor round-trips the linked record selection.
  await page.locator('.record-row', { hasText: 'Linked task reminder' }).locator('a').click();
  await waitForHeading(page, 'Edit reminder');
  await expect(page.locator('#task_id')).toHaveValue(String(task.id));
  await expect(page.locator('#commitment_id')).toHaveValue('');
  await page.locator('[data-go="/reminders"]').click();
  await waitForHeading(page, 'Reminders');

  // Snooze the task-linked reminder.
  page.once('dialog', (dialog) => dialog.accept('2030-04-05T11:30'));
  await page.locator('.record-row', { hasText: 'Linked task reminder' }).locator('button[data-action="snooze"]').click();
  await expect.poll(async () => {
    const found = (await listRecords(page, 'reminders')).find((row) => row.id === taskReminder.id);
    return found && found.status;
  }).toBe('snoozed');

  const afterSnooze = await listRecords(page, 'reminders');
  const snoozed = afterSnooze.find((row) => row.id === taskReminder.id);
  const untouched = afterSnooze.find((row) => row.id === commitmentReminder.id);
  expect(snoozed.status).toBe('snoozed');
  expect(snoozed.remind_at).toBe('2030-04-05T11:30');
  expect(snoozed.task_id).toBe(task.id);
  expect(untouched.status).toBe('upcoming');
  expect(untouched.remind_at).toBe('2030-03-02T09:00');
  expect(untouched.commitment_id).toBe(commitment.id);

  // Acknowledge the commitment-linked reminder.
  await page.locator('.record-row', { hasText: 'Linked commitment reminder' }).locator('button[data-action="acknowledge"]').click();
  await expect.poll(async () => {
    const found = (await listRecords(page, 'reminders')).find((row) => row.id === commitmentReminder.id);
    return found && found.status;
  }).toBe('acknowledged');

  const afterAck = await listRecords(page, 'reminders');
  const acknowledged = afterAck.find((row) => row.id === commitmentReminder.id);
  const snoozedStill = afterAck.find((row) => row.id === taskReminder.id);
  expect(acknowledged.status).toBe('acknowledged');
  expect(acknowledged.commitment_id).toBe(commitment.id);
  expect(snoozedStill.status).toBe('snoozed');
  expect(snoozedStill.remind_at).toBe('2030-04-05T11:30');

  // Snoozing without a time is rejected and leaves the record unchanged.
  page.once('dialog', (dialog) => { dialog.accept(''); });
  await page.locator('.record-row', { hasText: 'Linked task reminder' }).locator('button[data-action="snooze"]').click();
  await expect(page.locator('#flash')).toContainText('New reminder time is required');
  const unchanged = (await listRecords(page, 'reminders')).find((row) => row.id === taskReminder.id);
  expect(unchanged.status).toBe('snoozed');
  expect(unchanged.remind_at).toBe('2030-04-05T11:30');
});
