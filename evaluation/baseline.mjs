/*
 * Simple priority-only scheduling baseline used ONLY by evaluation/run.mjs.
 * It intentionally ignores overdue status and deadlines and ranks tasks by
 * priority then input order. Busy-time merging and free-window semantics are
 * kept equivalent to the planner so the comparison isolates task ranking.
 * This file is not imported by the browser application.
 */
import {
  parseLocalDate,
  parseLocalStamp,
  localDaysBetween,
  localStampFromMinutes
} from '../poc-browser/js/planner.js';

const PRIORITY_RANK = { low: 1, medium: 2, high: 3 };
const DEFAULT_WORKING_HOURS = { start: '09:00', end: '17:00' };
const DEFAULT_DURATION_MINUTES = 30;

function toMinutes(clock) {
  const [h, m] = String(clock).split(':').map(Number);
  return h * 60 + m;
}

function stampToMinutesOnDate(stamp, planDate) {
  const parsed = parseLocalStamp(stamp);
  return localDaysBetween(planDate, parsed.date) * 1440 + parsed.minutesOfDay;
}

function merge(intervals) {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const out = [];
  for (const item of sorted) {
    const last = out[out.length - 1];
    if (last && item.start <= last.end) last.end = Math.max(last.end, item.end);
    else out.push({ ...item });
  }
  return out;
}

/**
 * Priority-only baseline. Returns { placements, unscheduled } with the same
 * shape of ids/times as planDay so both can be compared on identical inputs.
 */
export function priorityOnlyBaseline(input = {}) {
  const now = parseLocalStamp(input.now);
  const date = input.date ? parseLocalDate(input.date) : now.date;
  const workingHours = {
    start: input.workingHours?.start || DEFAULT_WORKING_HOURS.start,
    end: input.workingHours?.end || DEFAULT_WORKING_HOURS.end
  };
  const startMin = toMinutes(workingHours.start);
  const endMin = toMinutes(workingHours.end);
  const defaultDuration = Number(input.defaultDurationMinutes) > 0
    ? Math.trunc(Number(input.defaultDurationMinutes))
    : DEFAULT_DURATION_MINUTES;

  let windowStart = startMin;
  let empty = false;
  if (date < now.date) {
    empty = true;
  } else if (date === now.date) {
    windowStart = Math.max(startMin, now.minutesOfDay);
    if (windowStart >= endMin) empty = true;
  }
  if (!empty && windowStart >= endMin) empty = true;

  const busy = [];
  for (const commitment of input.commitments || []) {
    if (commitment.status && commitment.status !== 'scheduled') continue;
    let start;
    try {
      start = stampToMinutesOnDate(commitment.starts_at, date);
    } catch {
      continue;
    }
    const duration = Number(commitment.duration_minutes);
    if (!Number.isInteger(duration) || duration <= 0) continue;
    const end = start + duration;
    if (end <= startMin || start >= endMin) continue;
    busy.push({ start: Math.max(start, startMin), end: Math.min(end, endMin) });
  }
  const mergedBusy = merge(busy);

  const free = [];
  if (!empty) {
    let cursor = windowStart;
    for (const interval of mergedBusy) {
      if (interval.end <= windowStart) continue;
      if (interval.start >= endMin) break;
      const start = Math.max(interval.start, windowStart);
      const end = Math.min(interval.end, endMin);
      if (start > cursor) free.push({ start: cursor, end: start });
      if (end > cursor) cursor = end;
    }
    if (cursor < endMin) free.push({ start: cursor, end: endMin });
  }

  const tasks = (input.tasks || [])
    .filter((task) => !task.status || task.status === 'open')
    .filter((task) => task.id !== undefined && task.id !== null)
    .map((task, index) => {
      const raw = task.duration_minutes ?? task.estimated_minutes ?? task.durationMinutes ?? task.estimate_minutes;
      const number = Number(raw);
      const duration = raw === undefined || raw === null || raw === ''
        ? defaultDuration
        : (!Number.isInteger(number) || number <= 0 ? defaultDuration : number);
      return {
        id: task.id,
        priority: task.priority && PRIORITY_RANK[task.priority] ? task.priority : 'medium',
        duration,
        index
      };
    });

  // The baseline only ranks by priority; ties keep input order.
  tasks.sort((a, b) => (PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority]) || (a.index - b.index));

  const remaining = free.map((gap) => ({ ...gap }));
  const placements = [];
  const unscheduled = [];
  for (const task of tasks) {
    let chosen = -1;
    if (!empty) {
      chosen = remaining.findIndex((gap) => gap.end - gap.start >= task.duration);
    }
    if (chosen === -1) {
      unscheduled.push({ taskId: task.id });
      continue;
    }
    const gap = remaining[chosen];
    const start = gap.start;
    const end = start + task.duration;
    if (end === gap.end) remaining.splice(chosen, 1);
    else remaining[chosen] = { start: end, end: gap.end };
    placements.push({
      taskId: task.id,
      startsAt: localStampFromMinutes(date, start),
      endsAt: localStampFromMinutes(date, end)
    });
  }
  return { placements, unscheduled };
}
