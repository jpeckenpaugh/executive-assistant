import { test, expect } from '@playwright/test';
import { blockExternalAssets, dbCall, gotoWorkspace, listRecords, localDateStamp, saveRecord, waitForHeading } from './helpers.mjs';

test.beforeEach(async ({ page }) => {
  await blockExternalAssets(page);
});

test('planner preview explains reasons, assumed durations and unscheduled tasks; cancel is unchanged; apply once and repeated apply is idempotent', async ({ page, context }) => {
  // The packaged planner accepts an explicit clock/date/working hours. Feed a
  // fixed clock and a 09:00–11:00 window through the supported plan.preview
  // payload so assertions do not depend on the time of day the suite runs.
  const planDate = localDateStamp();
  const planNow = `${planDate}T08:00:00`;
  const workingHours = { start: '09:00', end: '11:00' };
  await context.addInitScript(({ planNow, planDate, workingHours }) => {
    const originalPostMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function patchedPostMessage(message, ...rest) {
      if (message && message.op === 'plan.preview') {
        message = {
          ...message,
          payload: { ...(message.payload || {}), now: planNow, date: planDate, workingHours }
        };
      }
      return originalPostMessage.call(this, message, ...rest);
    };
  }, { planNow, planDate, workingHours });

  await gotoWorkspace(page);
  await saveRecord(page, 'commitments', {
    title: 'Planner busy block',
    kind: 'meeting',
    starts_at: `${planDate}T09:30`,
    duration_minutes: 45,
    location: 'Room P',
    attendees: '',
    notes: 'Existing commitment that must not move'
  });

  const tasksBefore = await listRecords(page, 'tasks');
  const commitmentsBefore = await listRecords(page, 'commitments');
  expect(tasksBefore.filter((row) => row.status === 'open')).toHaveLength(10);

  // Deterministic preview via the same worker op the modal uses.
  const preview = await dbCall(page, 'plan.preview', { now: planNow, date: planDate, workingHours });
  expect(preview.date).toBe(planDate);
  expect(preview.workingHours.start).toBe(workingHours.start);
  expect(preview.workingHours.end).toBe(workingHours.end);
  expect(preview.defaultDurationMinutes).toBe(30);
  expect(preview.placements).toHaveLength(2);
  expect(preview.unscheduled).toHaveLength(8);
  expect(preview.busy).toHaveLength(1);
  expect(preview.busy[0].startsAt).toBe(`${planDate}T09:30:00`);
  expect(preview.busy[0].endsAt).toBe(`${planDate}T10:15:00`);
  expect(preview.busy[0].commitments[0].title).toBe('Planner busy block');
  expect(preview.placements[0].startsAt).toBe(`${planDate}T09:00:00`);
  expect(preview.placements[0].endsAt).toBe(`${planDate}T09:30:00`);
  expect(preview.placements[0].durationAssumed).toBe(true);
  expect(preview.placements[0].reasons.some((reason) => reason.includes('overdue'))).toBe(true);
  expect(preview.placements[0].reasons.some((reason) => reason.includes('first available 30-minute gap'))).toBe(true);
  expect(preview.placements[1].startsAt).toBe(`${planDate}T10:15:00`);
  expect(preview.placements[1].endsAt).toBe(`${planDate}T10:45:00`);
  expect(preview.placements[1].reasons.some((reason) => reason.includes('first available 30-minute gap'))).toBe(true);
  expect(preview.unscheduled[0].reason).toContain('no free 30-minute gap remains');
  expect(preview.unscheduled.every((item) => item.durationAssumed === true)).toBe(true);

  // UI preview renders the explanation, assumed durations, unscheduled list and busy commitments.
  await page.locator('[data-plan-day]').click();
  const modal = page.locator('#plan-day-modal');
  await expect(modal).toBeVisible();
  await expect(modal.locator('.plan-meta')).toContainText('Working hours 09:00–11:00');
  await expect(modal.locator('.plan-meta')).toContainText('Default estimate 30 min');
  await expect(modal.locator('.plan-summary')).toContainText('2 scheduled · 8 unscheduled');
  await expect(modal.locator('.plan-placements .plan-entry')).toHaveCount(2);
  await expect(modal.locator('.plan-unscheduled .plan-entry')).toHaveCount(8);
  await expect(modal.locator('.plan-reasons').first()).toContainText('overdue');
  await expect(modal.locator('.plan-reasons').first()).toContainText('first available 30-minute gap');
  await expect(modal.locator('.plan-placements .plan-entry').first()).toContainText('Assumed duration: 30 min');
  await expect(modal.locator('.plan-unscheduled .plan-entry').first()).toContainText('Assumed duration: 30 min');
  await expect(modal).toContainText('Planner busy block');

  // Cancel leaves the workspace unchanged.
  await modal.locator('[data-plan-cancel]').click();
  await expect(modal).toHaveCount(0);
  let commitments = await listRecords(page, 'commitments');
  expect(commitments).toHaveLength(commitmentsBefore.length);
  expect(commitments.some((row) => row.title.startsWith('Focus:'))).toBe(false);

  // Apply once through the UI.
  await page.locator('[data-plan-day]').click();
  await expect(modal).toBeVisible();
  await expect(modal.locator('.plan-placements .plan-entry')).toHaveCount(2);
  await modal.locator('[data-plan-apply]').click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator('#flash')).toContainText('Applied plan: created 2 focus blocks');

  commitments = await listRecords(page, 'commitments');
  expect(commitments).toHaveLength(commitmentsBefore.length + 2);
  const focusBlocks = commitments.filter((row) => row.title.startsWith('Focus:'));
  expect(focusBlocks).toHaveLength(2);
  expect(commitments.find((row) => row.title === 'Planner busy block').starts_at).toBe(`${planDate}T09:30`);
  const tasksAfter = await listRecords(page, 'tasks');
  expect(tasksAfter).toHaveLength(tasksBefore.length);
  expect(tasksAfter.filter((row) => row.status === 'open')).toHaveLength(10);

  // Applying the exact same preview again is a safe no-op (no duplicate focus blocks).
  const secondApply = await dbCall(page, 'plan.apply', { plan: preview });
  expect(secondApply.status).toBe('already-applied');
  expect(secondApply.created).toHaveLength(0);
  const thirdApply = await dbCall(page, 'plan.apply', { plan: preview });
  expect(thirdApply.status).toBe('already-applied');
  expect(thirdApply.created).toHaveLength(0);
  expect(await listRecords(page, 'commitments')).toHaveLength(commitmentsBefore.length + 2);
  expect((await listRecords(page, 'commitments')).filter((row) => row.title.startsWith('Focus:'))).toHaveLength(2);
});
