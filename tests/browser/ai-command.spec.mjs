import { test, expect } from '@playwright/test';
import { blockExternalAssets, configureGemini, createTaskViaUi, geminiResponse, gotoWorkspace, listRecords, waitForHeading } from './helpers.mjs';

const GEMINI_ROUTE = 'https://generativelanguage.googleapis.com/**';

test.beforeEach(async ({ page }) => {
  await blockExternalAssets(page);
});

async function runAiCommand(page, command) {
  const before = await listRecords(page, 'tasks');
  await page.locator('#ai-command-input').fill(command);
  await page.locator('#ai-command-form button[type="submit"]').click();
  return before.length;
}

test('AI command preview cancel writes nothing and confirm writes exactly once (double-click safe)', async ({ page }) => {
  await gotoWorkspace(page);
  await configureGemini(page);

  let requests = 0;
  await page.route(GEMINI_ROUTE, async (route) => {
    requests += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(geminiResponse([
        { type: 'task', data: { title: 'AI planned task', description: 'From deterministic mock', priority: 'high' } }
      ]))
    });
  });

  const taskCountBefore = await listRecords(page, 'tasks').then((rows) => rows.length);

  // Cancel leaves the database untouched.
  await runAiCommand(page, 'Add a task to prepare the vendor review');
  const modal = page.locator('#ai-command-modal');
  await expect(modal).toBeVisible();
  await expect(modal).toContainText('Proposed AI Actions (1)');
  await expect(modal).toContainText('AI planned task');
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await expect(modal).toHaveCount(0);
  expect(requests).toBe(1);
  let tasks = await listRecords(page, 'tasks');
  expect(tasks).toHaveLength(taskCountBefore);
  expect(tasks.some((row) => row.title === 'AI planned task')).toBe(false);

  // Confirm writes once, even if the confirm button is activated twice in the same tick.
  await runAiCommand(page, 'Add a task to prepare the vendor review');
  await expect(modal).toBeVisible();
  await expect(modal).toContainText('AI planned task');
  await page.evaluate(() => {
    const button = document.querySelector('#ai-command-confirm-btn');
    button.click();
    button.click();
  });
  await expect(modal).toHaveCount(0);
  await expect.poll(async () => (await listRecords(page, 'tasks')).filter((row) => row.title === 'AI planned task').length).toBe(1);
  tasks = await listRecords(page, 'tasks');
  expect(tasks).toHaveLength(taskCountBefore + 1);
  expect(requests).toBe(2);
});

test('AI invalid output retries once and never duplicates records', async ({ page }) => {
  await gotoWorkspace(page);
  await configureGemini(page);

  let requests = 0;
  await page.route(GEMINI_ROUTE, async (route) => {
    requests += 1;
    const body = requests === 1
      ? { candidates: [{ content: { parts: [{ text: 'this is not valid json' }] } }] }
      : geminiResponse([
          { type: 'task', data: { title: 'Retry safe task', priority: 'medium' } }
        ]);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body)
    });
  });

  const taskCountBefore = await listRecords(page, 'tasks').then((rows) => rows.length);
  await runAiCommand(page, 'Create one retry-safe task');

  const modal = page.locator('#ai-command-modal');
  await expect(modal).toBeVisible();
  await expect.poll(() => requests).toBe(2);
  await expect(modal).toContainText('Retry safe task');
  // Invalid output alone must not write anything; only confirmation writes.
  expect(await listRecords(page, 'tasks')).toHaveLength(taskCountBefore);

  await page.locator('#ai-command-confirm-btn').click();
  await expect(modal).toHaveCount(0);
  await expect.poll(async () => (await listRecords(page, 'tasks')).filter((row) => row.title === 'Retry safe task').length).toBe(1);
  expect(await listRecords(page, 'tasks')).toHaveLength(taskCountBefore + 1);
  expect(requests).toBe(2);
});

test('invalid AI schema after retries fails without writing records', async ({ page }) => {
  await gotoWorkspace(page);
  await configureGemini(page);

  let requests = 0;
  await page.route(GEMINI_ROUTE, async (route) => {
    requests += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ actions: [{ type: 'task', data: {} }] }) }] } }]
      })
    });
  });

  const taskCountBefore = await listRecords(page, 'tasks').then((rows) => rows.length);
  await runAiCommand(page, 'Create a task with missing title');
  await expect(page.locator('#flash')).toContainText('missing required field');
  await expect(page.locator('#ai-command-modal')).toHaveCount(0);
  await expect.poll(() => requests).toBe(2);
  expect(await listRecords(page, 'tasks')).toHaveLength(taskCountBefore);
});

test('AI request timeout reports an error and writes no records', async ({ page }) => {
  await gotoWorkspace(page);
  await configureGemini(page, { timeoutMs: 1000 });

  await page.route(GEMINI_ROUTE, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(geminiResponse([{ type: 'task', data: { title: 'Too late task' } }]))
      });
    } catch {
      // The browser aborts the request when the configured timeout fires.
    }
  });

  const taskCountBefore = await listRecords(page, 'tasks').then((rows) => rows.length);
  await runAiCommand(page, 'Add a task that times out');
  await expect(page.locator('#flash')).toContainText('timed out after 1000 ms');
  await expect(page.locator('#ai-command-modal')).toHaveCount(0);
  const tasks = await listRecords(page, 'tasks');
  expect(tasks).toHaveLength(taskCountBefore);
  expect(tasks.some((row) => row.title === 'Too late task')).toBe(false);
});

test('manual task editing still works when the AI provider is unavailable', async ({ page }) => {
  await gotoWorkspace(page);
  await configureGemini(page, { apiKey: 'test-key-not-real' });

  await page.route(GEMINI_ROUTE, async (route) => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: { message: 'provider temporarily unavailable' } })
    });
  });

  const taskCountBefore = await listRecords(page, 'tasks').then((rows) => rows.length);
  await runAiCommand(page, 'Add a task while provider is down');
  await expect(page.locator('#flash')).toContainText('Gemini API error (503)');
  await expect(page.locator('#ai-command-modal')).toHaveCount(0);
  expect(await listRecords(page, 'tasks')).toHaveLength(taskCountBefore);

  // Manual editing remains functional with the provider unavailable.
  await createTaskViaUi(page, { title: 'Manual task while AI is down', priority: 'high' });
  const tasks = await listRecords(page, 'tasks');
  expect(tasks).toHaveLength(taskCountBefore + 1);
  expect(tasks.filter((row) => row.title === 'Manual task while AI is down')).toHaveLength(1);
});
