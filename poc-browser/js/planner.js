/*
 * Explainable daily planner — pure, deterministic ES module.
 * No DOM, worker, storage or network imports.
 *
 * Clock and calendar model:
 * - Records in the browser workspace store naive local wall-clock stamps
 *   ("YYYY-MM-DDTHH:mm[:ss]"), with no UTC offset. Planning is therefore done
 *   in local wall-clock minutes relative to the planned date using civil-date
 *   arithmetic (Date.UTC only for calendar day counts), never by parsing local
 *   wall-clock strings with the host timezone. Wall-clock placements stay
 *   stable across DST transitions. If `now` is a Date, an explicit IANA
 *   `timeZone` is required and Intl is used to read its wall-clock fields.
 */

export const DEFAULT_WORKING_HOURS = Object.freeze({ start: '09:00', end: '17:00' });
export const DEFAULT_DURATION_MINUTES = 30;
export const PLANNER_VERSION = 1;
const PRIORITY_RANK = Object.freeze({ low: 1, medium: 2, high: 3 });
const MINUTES_PER_DAY = 1440;
const STAMP_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_RE = /^(\d{1,2}):(\d{2})$/;

const pad2 = (value) => String(value).padStart(2, '0');

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year, month) {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

function validateDateParts(year, month, day, label) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day) || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new Error(`Invalid ${label}: expected a valid calendar date`);
  }
}

function formatDateParts(year, month, day) {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

/** Parse and validate a "YYYY-MM-DD" local date, returning the canonical string. */
export function parseLocalDate(value) {
  const match = DATE_RE.exec(String(value ?? '').trim());
  if (!match) throw new Error(`Invalid local date: ${value}`);
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  validateDateParts(year, month, day, 'local date');
  return formatDateParts(year, month, day);
}

/** Parse a naive local wall-clock timestamp into date/time parts plus a canonical stamp. */
export function parseLocalStamp(value) {
  const match = STAMP_RE.exec(String(value ?? '').trim());
  if (!match) throw new Error(`Invalid local date/time: ${value}`);
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const hour = Number(match[4]), minute = Number(match[5]), second = Number(match[6] || 0);
  validateDateParts(year, month, day, 'local date/time');
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) throw new Error(`Invalid local date/time: ${value}`);
  const date = formatDateParts(year, month, day);
  return {
    date, year, month, day, hour, minute, second,
    minutesOfDay: hour * 60 + minute,
    stamp: `${date}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}`
  };
}

function dateEpochDay(date) {
  const [year, month, day] = date.split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

function dateFromEpochDay(epochDay) {
  const date = new Date(epochDay * 86400000);
  return formatDateParts(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** Add calendar days using civil-date math (unaffected by DST). */
export function addLocalDays(date, days) {
  const canonical = parseLocalDate(date);
  return dateFromEpochDay(dateEpochDay(canonical) + Math.trunc(Number(days)));
}

/** Whole calendar days between two local dates (b - a). */
export function localDaysBetween(a, b) {
  return dateEpochDay(parseLocalDate(b)) - dateEpochDay(parseLocalDate(a));
}

/** Convert local wall-clock minutes from a date's midnight to a canonical stamp. */
export function localStampFromMinutes(date, minutesOfDay) {
  const canonical = parseLocalDate(date);
  const total = Math.trunc(Number(minutesOfDay));
  if (!Number.isFinite(total)) throw new Error('Invalid minutes of day');
  const dayOffset = Math.floor(total / MINUTES_PER_DAY);
  const remainder = total - dayOffset * MINUTES_PER_DAY;
  const hour = Math.floor(remainder / 60), minute = remainder % 60;
  return `${dateFromEpochDay(dateEpochDay(canonical) + dayOffset)}T${pad2(hour)}:${pad2(minute)}:00`;
}

/** Wall-clock epoch minutes for a naive local stamp, safe across DST transitions. */
export function localStampToEpochMinutes(value) {
  const parsed = parseLocalStamp(value);
  return dateEpochDay(parsed.date) * MINUTES_PER_DAY + parsed.minutesOfDay;
}

function localStampToMinutesOnDate(value, planDate) {
  const parsed = parseLocalStamp(value);
  return localDaysBetween(planDate, parsed.date) * MINUTES_PER_DAY + parsed.minutesOfDay;
}

function formatClock(minutes) {
  const hour = Math.floor(minutes / 60), minute = minutes % 60;
  return `${pad2(hour)}:${pad2(minute)}`;
}

function parseClock(value, label) {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0 || value > MINUTES_PER_DAY) throw new Error(`Invalid ${label} working-hours value`);
    return value;
  }
  const match = CLOCK_RE.exec(String(value ?? '').trim());
  if (!match) throw new Error(`Invalid ${label} working-hours time: ${value}`);
  const hour = Number(match[1]), minute = Number(match[2]);
  if (hour < 0 || hour > 24 || minute < 0 || minute > 59 || (hour === 24 && minute !== 0)) throw new Error(`Invalid ${label} working-hours time: ${value}`);
  return hour * 60 + minute;
}

function normalizeWorkingHours(workingHours) {
  const input = workingHours && typeof workingHours === 'object' ? workingHours : {};
  const startRaw = input.start ?? input.startMinutes ?? DEFAULT_WORKING_HOURS.start;
  const endRaw = input.end ?? input.endMinutes ?? DEFAULT_WORKING_HOURS.end;
  const startMinutes = parseClock(startRaw, 'start'), endMinutes = parseClock(endRaw, 'end');
  if (startMinutes >= endMinutes) throw new Error('Working hours must start before they end');
  return { start: formatClock(startMinutes), end: formatClock(endMinutes), startMinutes, endMinutes };
}

function normalizeDefaultDuration(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_DURATION_MINUTES;
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw new Error('Default duration must be a positive whole number of minutes');
  return number;
}

function zonedParts(date, timeZone) {
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
  } catch {
    throw new Error(`Invalid time zone: ${timeZone}`);
  }
  const parts = {};
  for (const part of formatter.formatToParts(date)) if (part.type !== 'literal') parts[part.type] = part.value;
  const hour = Number(parts.hour) === 24 ? 0 : Number(parts.hour);
  return parseLocalStamp(`${parts.year}-${parts.month}-${parts.day}T${pad2(hour)}:${parts.minute}:${parts.second}`);
}

function normalizeNow(now, timeZone) {
  if (now === undefined || now === null || now === '') throw new Error('An explicit clock ("now") is required');
  if (now instanceof Date || typeof now === 'number') {
    const date = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(date.getTime())) throw new Error('Invalid clock value');
    if (!timeZone) throw new Error('A time zone is required when "now" is a Date or timestamp');
    return { ...zonedParts(date, timeZone), timeZone };
  }
  const parsed = parseLocalStamp(now);
  return { ...parsed, timeZone: timeZone || null };
}

function taskDuration(task, defaultDurationMinutes) {
  const raw = task.duration_minutes ?? task.estimated_minutes ?? task.durationMinutes ?? task.estimate_minutes;
  if (raw === undefined || raw === null || raw === '') return { minutes: defaultDurationMinutes, assumed: true, invalid: false };
  const number = Number(raw);
  if (!Number.isInteger(number) || number <= 0) return { minutes: defaultDurationMinutes, assumed: true, invalid: true };
  return { minutes: number, assumed: false, invalid: false };
}

function mergeIntervals(intervals) {
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.start <= last.end) {
      if (interval.end > last.end) last.end = interval.end;
      last.members.push(...interval.members);
    } else {
      merged.push({ start: interval.start, end: interval.end, members: [...interval.members] });
    }
  }
  return merged;
}

function compareIds(a, b) {
  const aNumber = Number(a), bNumber = Number(b);
  if (Number.isFinite(aNumber) && Number.isFinite(bNumber)) return aNumber - bNumber;
  const as = String(a), bs = String(b);
  return as < bs ? -1 : as > bs ? 1 : 0;
}

function computeFingerprint({ date, workingHours, defaultDurationMinutes, placements = [], unscheduled = [] }) {
  const normalizedHours = normalizeWorkingHours(workingHours);
  const source = JSON.stringify({
    v: PLANNER_VERSION,
    date,
    workingHours: [normalizedHours.start, normalizedHours.end],
    defaultDurationMinutes,
    placements: placements.map((placement) => [placement.taskId, placement.durationMinutes, placement.startsAt, placement.endsAt]),
    unscheduled: unscheduled.map((item) => item.taskId)
  });
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index++) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `plan-${hash.toString(16).padStart(8, '0')}`;
}

/** Deterministic plan fingerprint used to correlate preview, apply and idempotency markers. */
export function planFingerprint(plan) {
  if (!plan || typeof plan !== 'object') throw new Error('A plan is required');
  return computeFingerprint({
    date: parseLocalDate(plan.date),
    workingHours: plan.workingHours,
    defaultDurationMinutes: plan.defaultDurationMinutes,
    placements: (plan.placements || []).map((placement) => ({
      taskId: placement.taskId,
      durationMinutes: placement.durationMinutes,
      startsAt: placement.startsAt,
      endsAt: placement.endsAt
    })),
    unscheduled: plan.unscheduled || []
  });
}

/**
 * Build a deterministic, explainable daily plan.
 *
 * @param {object} input
 * @param {string|Date|number} input.now Explicit clock (naive local stamp, or Date/number with timeZone).
 * @param {string} [input.date] Local "YYYY-MM-DD" planning date; defaults to now's local date.
 * @param {string} [input.timeZone] IANA timezone, required only when now is a Date/number.
 * @param {{start?:string,end?:string}} [input.workingHours] Defaults to 09:00–17:00.
 * @param {number} [input.defaultDurationMinutes] Default task estimate when missing (default 30).
 * @param {Array} [input.commitments] Existing commitments; only scheduled ones block time.
 * @param {Array} [input.tasks] Tasks; only open ones (or tasks without a status) are planned.
 * @param {Array} [input.reminders] Active reminders relevant to the plan date.
 */
export function planDay(input = {}) {
  const now = normalizeNow(input.now, input.timeZone);
  const date = input.date ? parseLocalDate(input.date) : now.date;
  const workingHours = normalizeWorkingHours(input.workingHours);
  const defaultDurationMinutes = normalizeDefaultDuration(input.defaultDurationMinutes);
  const warnings = [];

  const workingStart = workingHours.startMinutes, workingEnd = workingHours.endMinutes;

  // Effective planning window: never schedule in the past on the current day.
  let windowStart = workingStart;
  let windowEmptyReason = null;
  if (date < now.date) {
    windowStart = workingEnd;
    windowEmptyReason = `plan date ${date} is in the past`;
  } else if (date === now.date) {
    windowStart = Math.max(workingStart, now.minutesOfDay);
    if (windowStart >= workingEnd) windowEmptyReason = `no working hours remain today (working hours are ${workingHours.start}–${workingHours.end})`;
  }
  if (!windowEmptyReason && windowStart >= workingEnd) windowEmptyReason = `no working time remains in the ${workingHours.start}–${workingHours.end} working window`;

  // Normalize and merge scheduled busy intervals clipped to the working window.
  const rawCommitments = [...(input.commitments || [])].sort((a, b) => {
    const as = String(a.starts_at || ''), bs = String(b.starts_at || '');
    return as < bs ? -1 : as > bs ? 1 : compareIds(a.id, b.id);
  });
  const busyIntervals = [];
  for (const commitment of rawCommitments) {
    if (commitment.status && commitment.status !== 'scheduled') continue;
    const title = String(commitment.title || 'Untitled commitment');
    let start;
    try {
      start = localStampToMinutesOnDate(commitment.starts_at, date);
    } catch {
      warnings.push(`Commitment "${title}" has an unreadable start time and was not treated as busy time.`);
      continue;
    }
    const rawDuration = commitment.duration_minutes;
    const duration = rawDuration === null || rawDuration === undefined || rawDuration === '' ? NaN : Number(rawDuration);
    if (!Number.isInteger(duration) || duration <= 0) {
      warnings.push(`Commitment "${title}" has no valid duration and was not treated as busy time.`);
      continue;
    }
    const end = start + duration;
    if (end <= workingStart || start >= workingEnd) continue;
    busyIntervals.push({
      start: Math.max(start, workingStart),
      end: Math.min(end, workingEnd),
      members: [{ commitmentId: commitment.id, title }]
    });
  }
  const mergedBusy = mergeIntervals(busyIntervals);
  const busy = mergedBusy.map((interval) => ({
    startsAt: localStampFromMinutes(date, interval.start),
    endsAt: localStampFromMinutes(date, interval.end),
    minutes: interval.end - interval.start,
    commitments: interval.members
  }));

  // Free intervals inside the effective window.
  const freeIntervals = [];
  if (!windowEmptyReason) {
    let cursor = windowStart;
    for (const interval of mergedBusy) {
      if (interval.end <= windowStart) continue;
      if (interval.start >= workingEnd) break;
      const start = Math.max(interval.start, windowStart), end = Math.min(interval.end, workingEnd);
      if (start > cursor) freeIntervals.push({ start: cursor, end: start });
      if (end > cursor) cursor = end;
    }
    if (cursor < workingEnd) freeIntervals.push({ start: cursor, end: workingEnd });
  }

  // Normalize open tasks and rank them: overdue, then deadline, then priority, then id.
  const normalizedTasks = [];
  let orderedIndex = 0;
  for (const task of input.tasks || []) {
    if (task.status && task.status !== 'open') continue;
    const taskId = task.id;
    if (taskId === undefined || taskId === null) {
      warnings.push('A task without an id was skipped.');
      continue;
    }
    const title = String(task.title || 'Untitled task');
    const priority = task.priority && PRIORITY_RANK[task.priority] ? task.priority : 'medium';
    const durationInfo = taskDuration(task, defaultDurationMinutes);
    if (durationInfo.invalid) warnings.push(`Task "${title}" has an invalid duration and uses the default ${defaultDurationMinutes}-minute estimate.`);
    let due = null, dueStamp = null, overdue = false;
    if (task.due_at !== null && task.due_at !== undefined && task.due_at !== '') {
      try {
        due = parseLocalStamp(task.due_at);
        dueStamp = due.stamp;
        overdue = dueStamp < now.stamp;
      } catch {
        warnings.push(`Task "${title}" has an unreadable due date; treated as having no deadline.`);
        due = null;
      }
    }
    normalizedTasks.push({
      taskId, title, priority, priorityRank: PRIORITY_RANK[priority],
      description: task.description || '', dueAt: task.due_at || null, due, dueStamp, overdue,
      durationMinutes: durationInfo.minutes, durationAssumed: durationInfo.assumed,
      inputIndex: orderedIndex++
    });
  }
  normalizedTasks.sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    if (a.dueStamp !== b.dueStamp) {
      if (a.dueStamp === null) return 1;
      if (b.dueStamp === null) return -1;
      return a.dueStamp < b.dueStamp ? -1 : 1;
    }
    if (a.priorityRank !== b.priorityRank) return b.priorityRank - a.priorityRank;
    const idOrder = compareIds(a.taskId, b.taskId);
    return idOrder !== 0 ? idOrder : a.inputIndex - b.inputIndex;
  });

  // Fit ranked tasks first-fit into the earliest available gap.
  const remainingFree = freeIntervals.map((interval) => ({ start: interval.start, end: interval.end }));
  const placements = [];
  const unscheduled = [];
  for (const task of normalizedTasks) {
    const duration = task.durationMinutes;
    let chosen = -1;
    if (!windowEmptyReason) {
      for (let index = 0; index < remainingFree.length; index++) {
        const gap = remainingFree[index];
        if (gap.end - gap.start >= duration) { chosen = index; break; }
      }
    }
    if (chosen === -1) {
      let reason;
      if (windowEmptyReason) reason = windowEmptyReason;
      else if (!remainingFree.length) reason = `working day is full: no free time remains in the ${workingHours.start}–${workingHours.end} working window`;
      else {
        const largest = Math.max(...remainingFree.map((gap) => gap.end - gap.start));
        reason = `no free ${duration}-minute gap remains (largest remaining gap is ${largest} minute${largest === 1 ? '' : 's'})`;
      }
      unscheduled.push({
        taskId: task.taskId, taskTitle: task.title, priority: task.priority, dueAt: task.dueAt,
        durationMinutes: duration, durationAssumed: task.durationAssumed, overdue: task.overdue,
        reason
      });
      continue;
    }
    const gap = remainingFree[chosen];
    const start = gap.start, end = start + duration;
    if (end === gap.end) remainingFree.splice(chosen, 1);
    else remainingFree[chosen] = { start: end, end: gap.end };

    let dueReason;
    if (!task.due) dueReason = 'no due date';
    else {
      const clock = formatClock(task.due.minutesOfDay);
      if (task.overdue) dueReason = `overdue (was due ${task.due.date} ${clock})`;
      else if (task.due.date === date) dueReason = `due today (${clock})`;
      else dueReason = `due ${task.due.date} ${clock}`;
    }
    const reasons = [dueReason, `${task.priority} priority`, `first available ${duration}-minute gap`];
    if (task.durationAssumed) reasons.push(`duration assumed (${duration} min default; no estimate on task)`);
    placements.push({
      taskId: task.taskId, taskTitle: task.title, priority: task.priority, dueAt: task.dueAt,
      startsAt: localStampFromMinutes(date, start), endsAt: localStampFromMinutes(date, end),
      durationMinutes: duration, durationAssumed: task.durationAssumed,
      overdue: task.overdue, reasons, explanation: reasons.join('; ')
    });
  }

  // Relevant active reminders are surfaced, never converted into busy time.
  const reminders = [];
  const rawReminders = [...(input.reminders || [])].sort((a, b) => {
    const as = String(a.remind_at || ''), bs = String(b.remind_at || '');
    return as < bs ? -1 : as > bs ? 1 : compareIds(a.id, b.id);
  });
  const endOfPlanDay = `${date}T23:59:59`;
  for (const reminder of rawReminders) {
    if (reminder.status && !['upcoming', 'snoozed'].includes(reminder.status)) continue;
    let parsed;
    try {
      parsed = parseLocalStamp(reminder.remind_at);
    } catch {
      warnings.push(`Reminder "${reminder.title || reminder.id}" has an unreadable time and was ignored.`);
      continue;
    }
    if (parsed.stamp > endOfPlanDay) continue;
    reminders.push({
      reminderId: reminder.id, title: String(reminder.title || 'Reminder'), remindAt: parsed.stamp,
      status: reminder.status || 'upcoming', taskId: reminder.task_id ?? null, commitmentId: reminder.commitment_id ?? null,
      overdue: parsed.stamp < now.stamp, dueOnPlanDate: parsed.date === date
    });
  }

  const free = freeIntervals.map((interval) => ({
    startsAt: localStampFromMinutes(date, interval.start),
    endsAt: localStampFromMinutes(date, interval.end),
    minutes: interval.end - interval.start
  }));
  const remaining = remainingFree.map((interval) => ({
    startsAt: localStampFromMinutes(date, interval.start),
    endsAt: localStampFromMinutes(date, interval.end),
    minutes: interval.end - interval.start
  }));

  const plan = {
    version: PLANNER_VERSION,
    date,
    now: now.stamp,
    timeZone: now.timeZone,
    workingHours,
    defaultDurationMinutes,
    effectiveWindow: windowEmptyReason ? null : {
      startsAt: localStampFromMinutes(date, windowStart),
      endsAt: localStampFromMinutes(date, workingEnd),
      minutes: workingEnd - windowStart
    },
    busy,
    free,
    remainingFree: remaining,
    placements,
    unscheduled,
    reminders,
    warnings,
    stats: {
      openTasks: normalizedTasks.length,
      scheduled: placements.length,
      unscheduled: unscheduled.length,
      busyMinutes: busy.reduce((total, interval) => total + interval.minutes, 0),
      freeMinutes: freeIntervals.reduce((total, interval) => total + (interval.end - interval.start), 0)
    }
  };
  plan.fingerprint = computeFingerprint({
    date: plan.date,
    workingHours: plan.workingHours,
    defaultDurationMinutes: plan.defaultDurationMinutes,
    placements: plan.placements,
    unscheduled: plan.unscheduled
  });
  return plan;
}
