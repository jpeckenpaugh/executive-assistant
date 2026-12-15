import { expect } from '@playwright/test';

export const EXTERNAL_HOSTS = [
  'https://cdn.jsdelivr.net/**',
  'https://idx.getops.net/**',
  'https://fonts.googleapis.com/**',
  'https://fonts.gstatic.com/**'
];

/** Keep browser tests offline except for loopback and explicit per-test mocks. */
export async function blockExternalAssets(page) {
  for (const pattern of EXTERNAL_HOSTS) {
    await page.route(pattern, (route) => route.abort());
  }
}

export async function waitForWorkspaceReady(page) {
  await expect(page.locator('#nav .nav-link').first()).toBeVisible();
  await expect(page.locator('#app h1')).toBeVisible();
}

export async function gotoWorkspace(page, hash = '/') {
  await page.goto(`/workspace.html#${hash}`);
  await waitForWorkspaceReady(page);
}

export async function waitForHeading(page, heading) {
  await expect(page.locator('#app h1')).toHaveText(heading);
}

/** Call the app's existing worker client directly (same module instance as the UI). */
export async function dbCall(page, op, payload = {}) {
  return page.evaluate(async ({ op, payload }) => {
    const { db } = await import('/js/db/client.js');
    return db.call(op, payload);
  }, { op, payload });
}

export async function listRecords(page, type) {
  return dbCall(page, 'records.list', { type });
}

export async function saveRecord(page, type, data) {
  return dbCall(page, 'records.save', { type, id: null, data });
}

export async function actionRecord(page, type, id, name, data = {}) {
  return dbCall(page, 'records.action', { type, id, name, data });
}

export async function createTaskViaUi(page, { title, description = '', priority = 'medium', dueAt = '', recurrence = 'none' } = {}) {
  await page.locator('#nav a.nav-link', { hasText: 'Tasks' }).click();
  await waitForHeading(page, 'Tasks');
  await page.locator('[data-go="/tasks/new"]').click();
  await waitForHeading(page, 'New task');
  await page.locator('#title').fill(title);
  if (description) await page.locator('#description').fill(description);
  await page.locator('#priority').selectOption(priority);
  if (dueAt) await page.locator('#due_at').fill(dueAt);
  if (recurrence !== 'none') await page.locator('#recurrence').selectOption(recurrence);
  await page.locator('form[data-form-type="tasks"] button[type="submit"], form[data-form-type="tasks"] button:not([type])').first().click();
  await waitForHeading(page, 'Tasks');
  await expect(page.locator('#app')).toContainText(title);
}

export function localDateStamp(now = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function geminiResponse(actions) {
  return {
    candidates: [{
      content: {
        parts: [{ text: JSON.stringify({ actions }) }]
      }
    }]
  };
}

export async function configureGemini(page, { apiKey = 'test-key-not-real', timeoutMs = '' } = {}) {
  await page.locator('#nav a.nav-link', { hasText: 'Workspace' }).click();
  await waitForHeading(page, 'Workspace');
  await page.locator('#ai_provider').selectOption('gemini');
  await page.locator('#ai_api_key').fill(apiKey);
  if (timeoutMs !== '') await page.locator('#ai_timeout_ms').fill(String(timeoutMs));
  await page.locator('[data-form-ai-config] button[type="submit"]').click();
  await expect(page.locator('[data-ai-status]')).toContainText('AI settings saved');
}

/** Convert an ArrayBuffer/typed bytes returned inside the page to a Node Buffer. */
export async function exportWorkspaceToBuffer(page) {
  const base64 = await page.evaluate(async () => {
    const { db } = await import('/js/db/client.js');
    const buffer = await db.call('workspace.export');
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  });
  return Buffer.from(base64, 'base64');
}
