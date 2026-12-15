import assert from 'node:assert';
import {
  planDay,
  planFingerprint,
  parseLocalDate,
  parseLocalStamp,
  addLocalDays,
  localDaysBetween,
  localStampFromMinutes,
  localStampToEpochMinutes,
  DEFAULT_WORKING_HOURS,
  DEFAULT_DURATION_MINUTES
} from '../js/planner.js';

let passedTests = 0;
let totalTests = 0;

function test(name, fn) {
  totalTests++;
  try {
    fn();
    passedTests++;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}`);
    console.error(error);
    throw error;
  }
}

const clone = (value) => JSON.parse(JSON.stringify(value));
const approxDeepEqual = (actual, expected) => assert.deepStrictEqual(actual, expected);

test('worked acceptance example: 09:00–11:00 with 09:30–10:15 block', () => {
  const input = {
    now: '2026-05-04T08:00:00',
    date: '2026-05-04',
    workingHours: { start: '09:00', end: '11:00' },
    commitments: [
      { id: 1, title: 'Planning block', status: 'scheduled', starts_at: '2026-05-04T09:30:00', duration_minutes: 45 }
    ],
    tasks: [
      { id: 1, title: 'Overdue follow-up', status: 'open', priority: 'medium', due_at: '2026-05-03T09:00:00', duration_minutes: 30 },
      { id: 2, title: 'Due today task', status: 'open', priority: 'high', due_at: '2026-05-04T17:00:00', duration_minutes: 45 },
      { id: 3, title: 'Further 60-minute task', status: 'open', priority: 'low', due_at: null, duration_minutes: 60 }
    ]
  };
  const plan = planDay(input);
  assert.strictEqual(plan.placements.length, 2);
  assert.strictEqual(plan.placements[0].taskId, 1);
  assert.strictEqual(plan.placements[0].startsAt, '2026-05-04T09:00:00');
  assert.strictEqual(plan.placements[0].endsAt, '2026-05-04T09:30:00');
  assert.ok(plan.placements[0].reasons.some((reason) => reason.includes('overdue')));
  assert.ok(plan.placements[0].reasons.some((reason) => reason.includes('first available 30-minute gap')));
  assert.strictEqual(plan.placements[1].taskId, 2);
  assert.strictEqual(plan.placements[1].startsAt, '2026-05-04T10:15:00');
  assert.strictEqual(plan.placements[1].endsAt, '2026-05-04T11:00:00');
  assert.ok(plan.placements[1].reasons.some((reason) => reason.includes('due today')));
  assert.ok(plan.placements[1].reasons.some((reason) => reason.includes('first available 45-minute gap')));
  assert.strictEqual(plan.unscheduled.length, 1);
  assert.strictEqual(plan.unscheduled[0].taskId, 3);
  assert.ok(plan.unscheduled[0].reason.includes('working day is full'), plan.unscheduled[0].reason);
  assert.strictEqual(plan.busy.length, 1);
  assert.strictEqual(plan.busy[0].startsAt, '2026-05-04T09:30:00');
  assert.strictEqual(plan.busy[0].endsAt, '2026-05-04T10:15:00');
});

test('worked example inputs are not mutated (cancelling leaves caller data unchanged)', () => {
  const input = {
    now: '2026-05-04T08:00:00',
    workingHours: { start: '09:00', end: '11:00' },
    commitments: [{ id: 1, title: 'Block', status: 'scheduled', starts_at: '2026-05-04T09:30:00', duration_minutes: 45 }],
    tasks: [{ id: 1, title: 'Task', status: 'open', priority: 'high', due_at: '2026-05-03T09:00:00', duration_minutes: 30 }]
  };
  const before = clone(input);
  planDay(input);
  approxDeepEqual(input, before);
});

test('regression: deadline-aware ranking beats naive priority-only sort', () => {
  const window = { now: '2026-05-04T08:00:00', date: '2026-05-04', workingHours: { start: '09:00', end: '10:00' } };
  const tasks = [
    { id: 1, title: 'Overdue low-priority follow-up', status: 'open', priority: 'low', due_at: '2026-05-03T09:00:00', duration_minutes: 30 },
    { id: 2, title: 'High-priority due tomorrow', status: 'open', priority: 'high', due_at: '2026-05-05T09:00:00', duration_minutes: 30 },
    { id: 3, title: 'Medium-priority due today', status: 'open', priority: 'medium', due_at: '2026-05-04T17:00:00', duration_minutes: 30 }
  ];
  const plan = planDay({ ...window, tasks });
  assert.deepStrictEqual(plan.placements.map((item) => item.taskId), [1, 3]);
  assert.deepStrictEqual(plan.unscheduled.map((item) => item.taskId), [2]);
  assert.strictEqual(plan.placements[0].startsAt, '2026-05-04T09:00:00');
  assert.strictEqual(plan.placements[1].startsAt, '2026-05-04T09:30:00');
  assert.ok(plan.unscheduled[0].reason.includes('working day is full'));

  // Naive baseline: sort only by priority (stable input order for ties), then first-fit.
  const rank = { high: 3, medium: 2, low: 1 };
  const naiveOrder = [...tasks].sort((a, b) => rank[b.priority] - rank[a.priority]);
  const naiveGaps = [{ start: 540, end: 600 }];
  const naivePlaced = [];
  const naiveUnscheduled = [];
  for (const task of naiveOrder) {
    const duration = task.duration_minutes;
    const gap = naiveGaps.find((item) => item.end - item.start >= duration);
    if (gap) {
      naivePlaced.push(task.id);
      gap.start += duration;
    } else naiveUnscheduled.push(task.id);
  }
  assert.deepStrictEqual(naivePlaced, [2, 3]);
  assert.deepStrictEqual(naiveUnscheduled, [1]);
  assert.notDeepStrictEqual(plan.placements.map((item) => item.taskId), naivePlaced);
  assert.notDeepStrictEqual(plan.unscheduled.map((item) => item.taskId), naiveUnscheduled);
});

test('ranking: overdue, deadline, priority, stable id tie-breaker', () => {
  const base = { now: '2026-05-04T08:00:00', date: '2026-05-04', workingHours: { start: '09:00', end: '12:00' } };
  const plan = planDay({
    ...base,
    tasks: [
      { id: 8, title: 'No due low', status: 'open', priority: 'low', due_at: null, duration_minutes: 20 },
      { id: 10, title: 'Same due low id10', status: 'open', priority: 'low', due_at: '2026-05-04T17:00:00', duration_minutes: 20 },
      { id: 2, title: 'Same due low id2', status: 'open', priority: 'low', due_at: '2026-05-04T17:00:00', duration_minutes: 20 },
      { id: 5, title: 'Same due high id5', status: 'open', priority: 'high', due_at: '2026-05-04T17:00:00', duration_minutes: 20 },
      { id: 4, title: 'Tomorrow high', status: 'open', priority: 'high', due_at: '2026-05-05T09:00:00', duration_minutes: 20 },
      { id: 3, title: 'Overdue low', status: 'open', priority: 'low', due_at: '2026-05-01T09:00:00', duration_minutes: 20 },
      { id: 1, title: 'Completed ignored', status: 'completed', priority: 'high', due_at: '2026-05-01T09:00:00', duration_minutes: 20 }
    ]
  });
  assert.deepStrictEqual(plan.placements.map((item) => item.taskId), [3, 5, 2, 10, 4, 8]);
  assert.strictEqual(plan.stats.openTasks, 6);
});

test('equal priorities use deadline then id and are deterministic across shuffled input', () => {
  const tasks = [
    { id: 9, title: 'Late same priority', status: 'open', priority: 'medium', due_at: '2026-05-05T09:00:00', duration_minutes: 30 },
    { id: 4, title: 'Today B', status: 'open', priority: 'medium', due_at: '2026-05-04T17:00:00', duration_minutes: 30 },
    { id: 2, title: 'Today A', status: 'open', priority: 'medium', due_at: '2026-05-04T17:00:00', duration_minutes: 30 }
  ];
  const base = { now: '2026-05-04T08:00:00', date: '2026-05-04', workingHours: { start: '09:00', end: '11:00' } };
  const forward = planDay({ ...base, tasks });
  const reversed = planDay({ ...base, tasks: [...tasks].reverse() });
  assert.deepStrictEqual(forward.placements.map((item) => item.taskId), [2, 4, 9]);
  assert.strictEqual(forward.fingerprint, reversed.fingerprint);
  assert.deepStrictEqual(forward.placements, reversed.placements);
  assert.strictEqual(planFingerprint(forward), forward.fingerprint);
});

test('overlapping and adjacent commitments merge into one busy interval', () => {
  const plan = planDay({
    now: '2026-05-04T08:00:00',
    date: '2026-05-04',
    workingHours: { start: '09:00', end: '12:00' },
    commitments: [
      { id: 1, title: 'A', status: 'scheduled', starts_at: '2026-05-04T09:30:00', duration_minutes: 45 },
      { id: 2, title: 'B overlap', status: 'scheduled', starts_at: '2026-05-04T10:00:00', duration_minutes: 30 },
      { id: 3, title: 'C adjacent', status: 'scheduled', starts_at: '2026-05-04T10:30:00', duration_minutes: 30 },
      { id: 4, title: 'Cancelled', status: 'cancelled', starts_at: '2026-05-04T09:00:00', duration_minutes: 30 },
      { id: 5, title: 'Completed', status: 'completed', starts_at: '2026-05-04T09:00:00', duration_minutes: 30 },
      { id: 6, title: 'Undated duration', status: 'scheduled', starts_at: '2026-05-04T09:00:00', duration_minutes: null }
    ],
    tasks: [
      { id: 1, title: 'First', status: 'open', priority: 'high', due_at: null, duration_minutes: 30 },
      { id: 2, title: 'Second', status: 'open', priority: 'low', due_at: null, duration_minutes: 30 }
    ]
  });
  assert.strictEqual(plan.busy.length, 1);
  assert.strictEqual(plan.busy[0].startsAt, '2026-05-04T09:30:00');
  assert.strictEqual(plan.busy[0].endsAt, '2026-05-04T11:00:00');
  assert.strictEqual(plan.busy[0].minutes, 90);
  assert.deepStrictEqual(plan.busy[0].commitments.map((item) => item.commitmentId), [1, 2, 3]);
  assert.deepStrictEqual(plan.placements.map((item) => item.startsAt), ['2026-05-04T09:00:00', '2026-05-04T11:00:00']);
  assert.ok(plan.warnings.some((warning) => warning.includes('Undated duration')));
});

test('missing and invalid durations use the documented configurable default and are marked assumed', () => {
  const plan = planDay({
    now: '2026-05-04T08:00:00',
    date: '2026-05-04',
    defaultDurationMinutes: 25,
    tasks: [
      { id: 1, title: 'No estimate', status: 'open', priority: 'high', due_at: null },
      { id: 2, title: 'Explicit estimate', status: 'open', priority: 'medium', due_at: null, duration_minutes: 40 },
      { id: 3, title: 'Bad estimate', status: 'open', priority: 'low', due_at: null, duration_minutes: 0 }
    ]
  });
  assert.strictEqual(plan.defaultDurationMinutes, 25);
  assert.strictEqual(plan.placements.length, 3);
  assert.strictEqual(plan.placements[0].durationMinutes, 25);
  assert.strictEqual(plan.placements[0].durationAssumed, true);
  assert.ok(plan.placements[0].reasons.some((reason) => reason.includes('duration assumed')));
  assert.ok(plan.placements[0].reasons.some((reason) => reason.includes('25-minute gap')));
  assert.strictEqual(plan.placements[1].durationMinutes, 40);
  assert.strictEqual(plan.placements[1].durationAssumed, false);
  assert.strictEqual(plan.placements[2].durationMinutes, 25);
  assert.strictEqual(plan.placements[2].durationAssumed, true);
  assert.ok(plan.warnings.some((warning) => warning.includes('Bad estimate')));
});

test('full day leaves all tasks unscheduled with clear reasons', () => {
  const plan = planDay({
    now: '2026-05-04T08:00:00',
    date: '2026-05-04',
    commitments: [{ id: 1, title: 'All-day offsite', status: 'scheduled', starts_at: '2026-05-04T09:00:00', duration_minutes: 480 }],
    tasks: [
      { id: 1, title: 'Task one', status: 'open', priority: 'high', due_at: '2026-05-04T17:00:00', duration_minutes: 30 },
      { id: 2, title: 'Task two', status: 'open', priority: 'low', due_at: null, duration_minutes: 15 }
    ]
  });
  assert.strictEqual(plan.placements.length, 0);
  assert.strictEqual(plan.unscheduled.length, 2);
  for (const item of plan.unscheduled) assert.ok(item.reason.includes('working day is full'), item.reason);
  assert.strictEqual(plan.stats.freeMinutes, 0);
  assert.strictEqual(plan.fingerprint.startsWith('plan-'), true);
});

test('tasks without deadlines never get fabricated deadlines', () => {
  const plan = planDay({
    now: '2026-05-04T08:00:00',
    date: '2026-05-04',
    tasks: [{ id: 1, title: 'Undated task', status: 'open', priority: 'high', due_at: null, duration_minutes: 30 }]
  });
  assert.strictEqual(plan.placements.length, 1);
  assert.strictEqual(plan.placements[0].dueAt, null);
  assert.ok(plan.placements[0].reasons.includes('no due date'));
  assert.ok(!plan.placements[0].explanation.includes('due today'));
});

test('effective window skips time already past today and reports exhausted days', () => {
  const midDay = planDay({
    now: '2026-05-04T10:30:00',
    date: '2026-05-04',
    tasks: [{ id: 1, title: 'Now or later', status: 'open', priority: 'high', due_at: null, duration_minutes: 30 }]
  });
  assert.strictEqual(midDay.placements[0].startsAt, '2026-05-04T10:30:00');
  assert.strictEqual(midDay.placements[0].endsAt, '2026-05-04T11:00:00');

  const afterHours = planDay({
    now: '2026-05-04T17:00:00',
    date: '2026-05-04',
    tasks: [{ id: 1, title: 'Too late', status: 'open', priority: 'high', due_at: null, duration_minutes: 30 }]
  });
  assert.strictEqual(afterHours.placements.length, 0);
  assert.strictEqual(afterHours.effectiveWindow, null);
  assert.ok(afterHours.unscheduled[0].reason.includes('no working hours remain today'), afterHours.unscheduled[0].reason);

  const pastDate = planDay({
    now: '2026-05-05T08:00:00',
    date: '2026-05-04',
    tasks: [{ id: 1, title: 'Past', status: 'open', priority: 'high', due_at: null, duration_minutes: 30 }]
  });
  assert.strictEqual(pastDate.placements.length, 0);
  assert.ok(pastDate.unscheduled[0].reason.includes('in the past'));
});

test('default working hours are 09:00–17:00 and working hours are configurable', () => {
  assert.strictEqual(DEFAULT_WORKING_HOURS.start, '09:00');
  assert.strictEqual(DEFAULT_WORKING_HOURS.end, '17:00');
  assert.strictEqual(DEFAULT_DURATION_MINUTES, 30);
  const defaults = planDay({
    now: '2026-05-04T08:00:00',
    date: '2026-05-04',
    tasks: [{ id: 1, title: 'Default window', status: 'open', priority: 'high', due_at: null, duration_minutes: 30 }]
  });
  assert.strictEqual(defaults.workingHours.start, '09:00');
  assert.strictEqual(defaults.workingHours.end, '17:00');
  assert.strictEqual(defaults.placements[0].startsAt, '2026-05-04T09:00:00');

  const custom = planDay({
    now: '2026-05-04T08:00:00',
    date: '2026-05-04',
    workingHours: { start: '13:00', end: '15:00' },
    tasks: [{ id: 1, title: 'Afternoon', status: 'open', priority: 'high', due_at: null, duration_minutes: 30 }]
  });
  assert.strictEqual(custom.placements[0].startsAt, '2026-05-04T13:00:00');
  assert.strictEqual(custom.workingHours.start, '13:00');
  assert.strictEqual(custom.workingHours.end, '15:00');
});

test('DST spring-forward local wall-clock planning stays exact', () => {
  // America/New_York springs forward on 2026-03-08 at 02:00 local.
  const plan = planDay({
    now: '2026-03-08T07:30:00',
    date: '2026-03-08',
    workingHours: { start: '09:00', end: '11:00' },
    commitments: [{ id: 1, title: 'Call', status: 'scheduled', starts_at: '2026-03-08T09:30:00', duration_minutes: 45 }],
    tasks: [
      { id: 1, title: 'Overdue', status: 'open', priority: 'high', due_at: '2026-03-07T17:00:00', duration_minutes: 30 },
      { id: 2, title: 'Due today', status: 'open', priority: 'high', due_at: '2026-03-08T17:00:00', duration_minutes: 45 }
    ]
  });
  assert.strictEqual(plan.placements[0].startsAt, '2026-03-08T09:00:00');
  assert.strictEqual(plan.placements[0].endsAt, '2026-03-08T09:30:00');
  assert.strictEqual(plan.placements[1].startsAt, '2026-03-08T10:15:00');
  assert.strictEqual(plan.placements[1].endsAt, '2026-03-08T11:00:00');

  // A commitment crossing midnight before the DST change still maps to the right wall-clock window.
  const overnight = planDay({
    now: '2026-03-08T07:30:00',
    date: '2026-03-08',
    workingHours: { start: '09:00', end: '10:00' },
    commitments: [{ id: 1, title: 'Overnight', status: 'scheduled', starts_at: '2026-03-07T23:30:00', duration_minutes: 600 }]
  });
  assert.strictEqual(overnight.busy[0].startsAt, '2026-03-08T09:00:00');
  assert.strictEqual(overnight.busy[0].endsAt, '2026-03-08T09:30:00');
});

test('explicit Date clock with timeZone handles DST offsets correctly', () => {
  const springBefore = planDay({ now: new Date('2026-03-08T06:30:00Z'), timeZone: 'America/New_York' });
  assert.strictEqual(springBefore.now, '2026-03-08T01:30:00');
  assert.strictEqual(springBefore.date, '2026-03-08');
  const springAfter = planDay({ now: new Date('2026-03-08T12:00:00Z'), timeZone: 'America/New_York' });
  assert.strictEqual(springAfter.now, '2026-03-08T08:00:00');
  assert.strictEqual(springAfter.date, '2026-03-08');
  const fallBefore = planDay({ now: new Date('2026-11-01T05:30:00Z'), timeZone: 'America/New_York' });
  assert.strictEqual(fallBefore.now, '2026-11-01T01:30:00');
  const fallAfter = planDay({ now: new Date('2026-11-01T07:30:00Z'), timeZone: 'America/New_York' });
  assert.strictEqual(fallAfter.now, '2026-11-01T02:30:00');
});

test('civil-date helpers do not depend on host timezone or DST', () => {
  assert.strictEqual(addLocalDays('2026-03-07', 2), '2026-03-09');
  assert.strictEqual(addLocalDays('2026-12-31', 1), '2027-01-01');
  assert.strictEqual(localDaysBetween('2026-03-07', '2026-03-09'), 2);
  assert.strictEqual(localStampFromMinutes('2026-03-08', 540), '2026-03-08T09:00:00');
  assert.strictEqual(parseLocalDate('2026-03-08'), '2026-03-08');
  assert.strictEqual(parseLocalStamp('2026-03-08T09:30').stamp, '2026-03-08T09:30:00');
  assert.strictEqual(localStampToEpochMinutes('2026-03-08T09:00:00') - localStampToEpochMinutes('2026-03-07T09:00:00'), 1440);
});

test('relevant active reminders are surfaced without becoming busy blocks', () => {
  const plan = planDay({
    now: '2026-05-04T08:00:00',
    date: '2026-05-04',
    reminders: [
      { id: 1, title: 'Overdue upcoming', remind_at: '2026-05-03T09:00:00', status: 'upcoming', task_id: 1 },
      { id: 2, title: 'Today snoozed', remind_at: '2026-05-04T10:00:00', status: 'snoozed', commitment_id: 2 },
      { id: 3, title: 'Tomorrow', remind_at: '2026-05-05T09:00:00', status: 'upcoming' },
      { id: 4, title: 'Acknowledged', remind_at: '2026-05-04T09:00:00', status: 'acknowledged' },
      { id: 5, title: 'Dismissed', remind_at: '2026-05-04T09:00:00', status: 'dismissed' }
    ],
    tasks: [{ id: 1, title: 'Task', status: 'open', priority: 'high', due_at: null, duration_minutes: 30 }]
  });
  assert.deepStrictEqual(plan.reminders.map((item) => item.reminderId), [1, 2]);
  assert.strictEqual(plan.reminders[0].overdue, true);
  assert.strictEqual(plan.reminders[1].overdue, false);
  assert.strictEqual(plan.busy.length, 0);
  assert.strictEqual(plan.placements[0].startsAt, '2026-05-04T09:00:00');
});

test('invalid configuration and explicit-clock contract fail loudly', () => {
  assert.throws(() => planDay({ tasks: [] }), /explicit clock/);
  assert.throws(() => planDay({ now: new Date('2026-05-04T12:00:00Z') }), /time zone is required/);
  assert.throws(() => planDay({ now: new Date('2026-05-04T12:00:00Z'), timeZone: 'Not/AZone' }), /Invalid time zone/);
  assert.throws(() => planDay({ now: '2026-05-04T08:00:00', workingHours: { start: '17:00', end: '09:00' } }), /start before/);
  assert.throws(() => planDay({ now: '2026-05-04T08:00:00', date: '2026-02-30' }), /Invalid local date/);
  assert.throws(() => planDay({ now: '2026-05-04T08:00:00', defaultDurationMinutes: 0 }), /Default duration/);
});

test('deterministic output across repeated calls and shuffled commitments', () => {
  const input = {
    now: '2026-05-04T08:00:00',
    date: '2026-05-04',
    commitments: [
      { id: 1, title: 'One', status: 'scheduled', starts_at: '2026-05-04T09:30:00', duration_minutes: 30 },
      { id: 2, title: 'Two', status: 'scheduled', starts_at: '2026-05-04T10:00:00', duration_minutes: 30 }
    ],
    tasks: [
      { id: 1, title: 'A', status: 'open', priority: 'medium', due_at: '2026-05-04T17:00:00', duration_minutes: 30 },
      { id: 2, title: 'B', status: 'open', priority: 'medium', due_at: '2026-05-04T17:00:00', duration_minutes: 30 }
    ]
  };
  const first = planDay(input);
  const second = planDay({ ...input, commitments: [...input.commitments].reverse(), tasks: [...input.tasks].reverse() });
  assert.deepStrictEqual(first.placements.map((p) => [p.taskId, p.startsAt]), second.placements.map((p) => [p.taskId, p.startsAt]));
  assert.strictEqual(first.fingerprint, second.fingerprint);
  assert.deepStrictEqual(planDay(input), first);
});

console.log(`\n==========================================`);
console.log(`Planner Verification Complete: ${passedTests}/${totalTests} tests passed cleanly.`);
console.log(`==========================================\n`);
