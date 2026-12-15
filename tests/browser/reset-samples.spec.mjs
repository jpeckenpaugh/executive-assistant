import { test, expect } from '@playwright/test';
import { blockExternalAssets, createTaskViaUi, gotoWorkspace, listRecords, waitForHeading } from './helpers.mjs';

test.beforeEach(async ({ page }) => {
  await blockExternalAssets(page);
});

test('reset sample data preserves user task and contact and never multiplies samples', async ({ page }) => {
  await gotoWorkspace(page);
  await createTaskViaUi(page, { title: 'My own surviving task', priority: 'high' });

  await page.locator('#nav a.nav-link', { hasText: 'Contacts' }).click();
  await waitForHeading(page, 'Contacts');
  await page.locator('[data-go="/contacts/new"]').click();
  await waitForHeading(page, 'New contact');
  await page.locator('#name').fill('My Own Contact');
  await page.locator('#email').fill('mine@example.test');
  await page.locator('form[data-form-type="contacts"] button[type="submit"], form[data-form-type="contacts"] button:not([type])').first().click();
  await waitForHeading(page, 'Contacts');
  await expect(page.locator('#app')).toContainText('My Own Contact');

  const types = ['tasks', 'commitments', 'contacts', 'notes', 'reminders', 'inbox_items'];
  const sampleCounts = async () => {
    const result = {};
    for (const type of types) {
      const rows = await listRecords(page, type);
      result[type] = {
        total: rows.length,
        samples: rows.filter((row) => Number(row.is_sample) === 1).length
      };
    }
    return result;
  };

  const before = await sampleCounts();
  expect(before.tasks.samples).toBe(11);
  expect(before.contacts.samples).toBe(8);
  expect(before.tasks.total).toBe(12);
  expect(before.contacts.total).toBe(9);

  await page.locator('#nav a.nav-link', { hasText: 'Workspace' }).click();
  await waitForHeading(page, 'Workspace');

  for (let round = 0; round < 2; round++) {
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('[data-workspace="reset"]').click();
    await expect(page.locator('#flash')).toContainText('Sample data reset');
  }

  const after = await sampleCounts();
  expect(after).toEqual(before);

  const tasks = await listRecords(page, 'tasks');
  const contacts = await listRecords(page, 'contacts');
  expect(tasks.filter((row) => row.title === 'My own surviving task')).toHaveLength(1);
  expect(tasks.filter((row) => titleOf(row) === 'My own surviving task')[0].is_sample).toBe(0);
  expect(contacts.filter((row) => row.name === 'My Own Contact')).toHaveLength(1);
  expect(contacts.filter((row) => row.name === 'My Own Contact')[0].is_sample).toBe(0);
  expect(tasks.filter((row) => row.title === 'Review weekly priorities')).toHaveLength(1);
  expect(contacts.filter((row) => row.name === 'Jordan Lee')).toHaveLength(1);
});

function titleOf(row) {
  return row.title || row.name;
}
