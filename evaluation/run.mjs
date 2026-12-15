/*
 * Offline, deterministic evaluation runner for the Executive Assistant.
 *
 *   node evaluation/run.mjs                 # offline only (no keys, no network)
 *   node evaluation/run.mjs --strict        # exit 1 if any deterministic case fails
 *   node evaluation/run.mjs --provider=ollama [--model=llama3.2] [--endpoint=http://127.0.0.1:11434]
 *
 * Offline mode measures deterministic behavior only:
 * - planner cases (poc-browser/js/planner.js planDay) and the priority-only baseline
 * - schema validation of candidate provider output (validateCommandResponse)
 * - mocked-provider plumbing for processCommand (validation/retry/duplicate handling)
 *
 * Natural-language intent accuracy, clarification quality and required-field
 * extraction from a real model are NOT inferable from mocked responses. Those
 * command cases are reported as "unmeasured" offline. The optional --provider
 * live mode runs them against a real local Ollama runtime and writes
 * evaluation/results/live-<provider>.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { planDay, planFingerprint } from '../poc-browser/js/planner.js';
import { priorityOnlyBaseline } from './baseline.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const RESULTS_DIR = path.join(HERE, 'results');

// Browser globals needed to import the browser AI modules in Node.
globalThis.Worker = class Worker {
  constructor() {}
  postMessage() {}
  addEventListener() {}
};
class StorageMock {
  constructor() { this.store = new Map(); }
  getItem(key) { return this.store.has(key) ? this.store.get(key) : null; }
  setItem(key, value) { this.store.set(key, String(value)); }
  removeItem(key) { this.store.delete(key); }
  clear() { this.store.clear(); }
}
globalThis.localStorage = new StorageMock();
globalThis.sessionStorage = new StorageMock();
const realFetch = globalThis.fetch;

const { validateCommandResponse, processCommand } = await import('../poc-browser/js/ai/command-agent.js');
const { checkConnection } = await import('../poc-browser/js/ai/cloud-client.js');

const args = new Map();
for (const arg of process.argv.slice(2)) {
  if (arg === '--strict') args.set('strict', 'true');
  else if (arg.startsWith('--') && arg.includes('=')) {
    const index = arg.indexOf('=');
    args.set(arg.slice(2, index), arg.slice(index + 1));
  }
}
const providerArg = args.get('provider') || (args.has('provider') ? 'ollama' : null);
if (providerArg && providerArg !== 'ollama') {
  console.error(`Unsupported live provider "${providerArg}". Offline supports no provider; live example: --provider=ollama`);
  process.exit(2);
}

const dataset = JSON.parse(fs.readFileSync(path.join(HERE, 'cases.json'), 'utf8'));
const clone = (value) => JSON.parse(JSON.stringify(value));
const formatClockDate = (value) => String(value || '');

function compareFields(actual, expected, keys, label, errors) {
  for (const key of keys) {
    if (expected[key] !== undefined || Object.prototype.hasOwnProperty.call(expected, key)) {
      if (actual?.[key] !== expected[key]) {
        errors.push(`${label}.${key}: expected ${JSON.stringify(expected[key])}, got ${JSON.stringify(actual?.[key])}`);
      }
    }
  }
}

function verifyPlannerCase(caseDef) {
  const errors = [];
  const input = caseDef.input.planner;
  const expected = caseDef.expected.planner || {};
  const plan = planDay(clone(input));
  const actual = {
    placements: plan.placements.map((p) => ({
      taskId: p.taskId, startsAt: p.startsAt, endsAt: p.endsAt,
      durationMinutes: p.durationMinutes, durationAssumed: p.durationAssumed,
      dueAt: p.dueAt, reasons: p.reasons
    })),
    unscheduled: plan.unscheduled.map((u) => ({
      taskId: u.taskId, durationMinutes: u.durationMinutes,
      durationAssumed: u.durationAssumed, reason: u.reason
    })),
    busy: plan.busy.map((b) => ({ startsAt: b.startsAt, endsAt: b.endsAt, minutes: b.minutes })),
    reminders: plan.reminders.map((r) => ({ reminderId: r.reminderId, overdue: r.overdue })),
    warnings: plan.warnings,
    stats: plan.stats,
    fingerprint: plan.fingerprint,
    defaultDurationMinutes: plan.defaultDurationMinutes
  };

  if (expected.placements) {
    if (plan.placements.length !== expected.placements.length) {
      errors.push(`placements length: expected ${expected.placements.length}, got ${plan.placements.length}`);
    } else {
      expected.placements.forEach((want, index) => {
        const got = plan.placements[index];
        compareFields(got, want, ['taskId', 'startsAt', 'endsAt', 'durationMinutes', 'durationAssumed', 'dueAt'], `placements[${index}]`, errors);
      });
    }
  }
  if (expected.unscheduled) {
    if (plan.unscheduled.length !== expected.unscheduled.length) {
      errors.push(`unscheduled length: expected ${expected.unscheduled.length}, got ${plan.unscheduled.length}`);
    } else {
      expected.unscheduled.forEach((want, index) => {
        const got = plan.unscheduled[index];
        compareFields(got, want, ['taskId'], `unscheduled[${index}]`, errors);
        if (want.reasonIncludes && !String(got.reason || '').includes(want.reasonIncludes)) {
          errors.push(`unscheduled[${index}].reason expected to include ${JSON.stringify(want.reasonIncludes)}, got ${JSON.stringify(got.reason)}`);
        }
      });
    }
  }
  if (expected.busy) {
    if (plan.busy.length !== expected.busy.length) {
      errors.push(`busy length: expected ${expected.busy.length}, got ${plan.busy.length}`);
    } else {
      expected.busy.forEach((want, index) => compareFields(plan.busy[index], want, ['startsAt', 'endsAt', 'minutes'], `busy[${index}]`, errors));
    }
  }
  if (expected.warnings) {
    if (JSON.stringify(plan.warnings) !== JSON.stringify(expected.warnings)) {
      errors.push(`warnings: expected ${JSON.stringify(expected.warnings)}, got ${JSON.stringify(plan.warnings)}`);
    }
  }
  for (const needle of expected.warningsInclude || []) {
    if (!plan.warnings.some((warning) => warning.includes(needle))) errors.push(`warnings expected to include ${JSON.stringify(needle)}`);
  }
  if (expected.reminders) {
    if (plan.reminders.length !== expected.reminders.length) {
      errors.push(`reminders length: expected ${expected.reminders.length}, got ${plan.reminders.length}`);
    } else {
      expected.reminders.forEach((want, index) => compareFields(plan.reminders[index], want, ['reminderId', 'overdue'], `reminders[${index}]`, errors));
    }
  }
  if (expected.stats) {
    for (const [key, want] of Object.entries(expected.stats)) {
      if (plan.stats[key] !== want) errors.push(`stats.${key}: expected ${want}, got ${plan.stats[key]}`);
    }
  }
  if (expected.defaultDurationMinutes !== undefined && plan.defaultDurationMinutes !== expected.defaultDurationMinutes) {
    errors.push(`defaultDurationMinutes: expected ${expected.defaultDurationMinutes}, got ${plan.defaultDurationMinutes}`);
  }
  for (const rule of expected.placementReasonsInclude || []) {
    const placement = plan.placements.find((p) => p.taskId === rule.taskId);
    if (!placement || !placement.reasons.some((reason) => reason.includes(rule.includes))) {
      errors.push(`task ${rule.taskId} reasons expected to include ${JSON.stringify(rule.includes)}`);
    }
  }
  for (const rule of expected.placementReasonsExclude || []) {
    const placement = plan.placements.find((p) => p.taskId === rule.taskId);
    if (placement && placement.reasons.some((reason) => reason.includes(rule.excludes))) {
      errors.push(`task ${rule.taskId} reasons expected NOT to include ${JSON.stringify(rule.excludes)}`);
    }
  }
  if (expected.shuffleStable) {
    const shuffled = clone(input);
    shuffled.tasks = [...(shuffled.tasks || [])].reverse();
    shuffled.commitments = [...(shuffled.commitments || [])].reverse();
    const other = planDay(shuffled);
    if (other.fingerprint !== plan.fingerprint) errors.push('fingerprint changed when input order was reversed');
    if (JSON.stringify(other.placements) !== JSON.stringify(plan.placements)) errors.push('placements changed when input order was reversed');
  }
  if (expected.duplicateStable) {
    const again = planDay(clone(input));
    if (again.fingerprint !== plan.fingerprint || JSON.stringify(again) !== JSON.stringify(plan)) {
      errors.push('repeated planDay call was not identical');
    }
    const shuffled = clone(input);
    shuffled.tasks = [...(shuffled.tasks || [])].reverse();
    shuffled.commitments = [...(shuffled.commitments || [])].reverse();
    const other = planDay(shuffled);
    if (other.fingerprint !== plan.fingerprint) errors.push('fingerprint changed across repeated/shuffled preview');
    if (planFingerprint(plan) !== plan.fingerprint) errors.push('planFingerprint(plan) did not match plan.fingerprint');
  }
  if (expected.stalePlanConflict) {
    const changed = planDay(clone(caseDef.input.changedPlanner));
    if (changed.fingerprint === plan.fingerprint) errors.push('fingerprint did not change after workspace changed');
    if (changed.placements[0]?.startsAt !== expected.changedStartsAt) {
      errors.push(`stale-plan recomputation expected start ${expected.changedStartsAt}, got ${changed.placements[0]?.startsAt}`);
    }
  }

  return {
    status: errors.length ? 'fail' : 'pass',
    errors,
    actual
  };
}

function schedulingMatches(placements, unscheduled, expected) {
  const expectedPlacements = expected.placements || [];
  const expectedUnscheduled = expected.unscheduled || [];
  const actualMap = new Map(placements.map((p) => [p.taskId, `${p.startsAt}|${p.endsAt}`]));
  for (const want of expectedPlacements) {
    if (actualMap.get(want.taskId) !== `${want.startsAt}|${want.endsAt}`) return false;
  }
  if (actualMap.size !== new Map(expectedPlacements.map((p) => [p.taskId, `${p.startsAt}|${p.endsAt}`])).size) return false;
  const actualUnscheduled = unscheduled.map((u) => u.taskId).sort((a, b) => String(a).localeCompare(String(b)));
  const wantUnscheduled = expectedUnscheduled.map((u) => u.taskId).sort((a, b) => String(a).localeCompare(String(b)));
  return JSON.stringify(actualUnscheduled) === JSON.stringify(wantUnscheduled);
}

function verifySchemaCase(caseDef) {
  const expected = caseDef.expected.schema;
  let accepted = false;
  let errorMessage = null;
  let errorCode = null;
  try {
    validateCommandResponse(clone(caseDef.input.providerResponse));
    accepted = true;
  } catch (err) {
    errorMessage = err.message;
    errorCode = err.code || null;
  }
  const errors = [];
  if (expected.outcome === 'accept' && !accepted) errors.push(`expected accept, got rejection: ${errorMessage}`);
  if (expected.outcome === 'reject') {
    if (accepted) errors.push('expected rejection, but validateCommandResponse accepted the output');
    else {
      if (expected.errorIncludes && !errorMessage.includes(expected.errorIncludes)) {
        errors.push(`rejection message expected to include ${JSON.stringify(expected.errorIncludes)}, got ${JSON.stringify(errorMessage)}`);
      }
      if (expected.missingField && !errorMessage.includes(`missing required field "${expected.missingField}"`)) {
        errors.push(`rejection did not identify missing field ${expected.missingField}`);
      }
    }
  }
  return {
    status: errors.length ? 'fail' : 'pass',
    errors,
    actual: { accepted, errorMessage, errorCode, missingField: expected.missingField || null }
  };
}

async function verifyMockPipelineCase(caseDef) {
  const expected = caseDef.expected.mockPipeline;
  const responses = clone(caseDef.input.mockFetchResponses || []);
  let fetchCalls = 0;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    fetchCalls++;
    const body = options?.body ? JSON.parse(options.body) : null;
    requests.push({ url, headers: options?.headers || {}, body });
    const next = responses.shift();
    if (!next) throw new Error('Offline mock pipeline made an unexpected fetch call');
    return { ok: true, status: 200, json: async () => clone(next) };
  };
  const config = { provider: 'ollama', apiKey: '', customEndpoint: 'http://127.0.0.1:11434', model: 'mock-model', timeoutMs: 1000 };
  const errors = [];
  let outcome = null;
  let actions = null;
  let errorMessage = null;
  const maxRetries = expected.retried ? 1 : 0;
  try {
    if (caseDef.id === 'M04-duplicate-command-submission') {
      const first = await processCommand(caseDef.input.prompt, { config, maxRetries: 0 });
      const second = await processCommand(caseDef.input.prompt, { config, maxRetries: 0 });
      actions = first;
      const duplicateSuppressed = JSON.stringify(first) !== JSON.stringify(second);
      outcome = duplicateSuppressed ? 'deduped' : 'duplicate-proposals';
      if (expected.duplicateSuppressed && !duplicateSuppressed) {
        errors.push('submitting the same command twice returned identical proposals with no duplicate detection');
      }
      if (fetchCalls !== 2) errors.push(`expected 2 mocked fetch calls, got ${fetchCalls}`);
      return {
        status: errors.length ? 'fail' : 'pass',
        errors,
        actual: { outcome, duplicateSuppressed, fetchCalls, actions: first }
      };
    }
    actions = await processCommand(caseDef.input.prompt, { config, maxRetries });
    outcome = 'accept';
  } catch (err) {
    outcome = 'reject';
    errorMessage = err.message;
  }

  if (expected.outcome === 'accept' && outcome !== 'accept') {
    errors.push(`expected accept, got rejection: ${errorMessage}`);
  }
  if (expected.outcome === 'reject') {
    if (outcome !== 'reject') errors.push('expected rejection, got accepted output');
    else if (expected.errorIncludes && !errorMessage.includes(expected.errorIncludes)) {
      errors.push(`error expected to include ${JSON.stringify(expected.errorIncludes)}, got ${JSON.stringify(errorMessage)}`);
    }
  }
  if (expected.actionTypes && outcome === 'accept') {
    const actualTypes = (actions || []).map((a) => String(a.type).toLowerCase()).sort();
    const wantTypes = [...expected.actionTypes].sort();
    if (JSON.stringify(actualTypes) !== JSON.stringify(wantTypes)) {
      errors.push(`action types expected ${JSON.stringify(wantTypes)}, got ${JSON.stringify(actualTypes)}`);
    }
  }
  if (expected.actionCount !== undefined && (actions || []).length !== expected.actionCount) {
    errors.push(`action count expected ${expected.actionCount}, got ${(actions || []).length}`);
  }
  if (expected.fetchCalls !== undefined && fetchCalls !== expected.fetchCalls) {
    errors.push(`fetch calls expected ${expected.fetchCalls}, got ${fetchCalls}`);
  }
  if (expected.retryPromptIncludes) {
    const retryContent = requests[1]?.body?.messages?.at(-1)?.content || '';
    if (!retryContent.includes(expected.retryPromptIncludes)) {
      errors.push(`retry prompt did not include ${JSON.stringify(expected.retryPromptIncludes)}`);
    }
  }
  if (expected.unintendedWrites !== undefined) {
    if (outcome !== 'reject' && expected.unintendedWrites === 0 && caseDef.category === 'missing_fields') {
      errors.push('expected zero writes from rejected malformed output');
    }
  }
  return {
    status: errors.length ? 'fail' : 'pass',
    errors,
    actual: { outcome, errorMessage, fetchCalls, actionTypes: (actions || []).map((a) => a.type), actions }
  };
}

function gitInfo() {
  const run = (cmd) => {
    try {
      return execSync(`git ${cmd}`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return null;
    }
  };
  const head = run('rev-parse --short HEAD');
  const fullHead = run('rev-parse HEAD');
  const branch = run('rev-parse --abbrev-ref HEAD');
  const statusRaw = run('status --porcelain') || '';
  const changedPaths = statusRaw ? statusRaw.split('\n').filter(Boolean).map((line) => line.slice(3)) : [];
  return {
    head,
    fullHead,
    branch,
    dirty: changedPaths.length > 0,
    changedPathCount: changedPaths.length,
    changedPaths: changedPaths.slice(0, 80)
  };
}

function buildMetrics(results, dataset) {
  const byLayer = (layer) => results.filter((r) => r.layer === layer);
  const planner = byLayer('planner');
  const schema = byLayer('schema');
  const mock = byLayer('mock_pipeline');
  const command = byLayer('command');
  const plannerFailIds = planner.filter((r) => r.status !== 'pass').map((r) => r.id);
  const schemaFailIds = schema.filter((r) => r.status !== 'pass').map((r) => r.id);
  const mockFailIds = mock.filter((r) => r.status !== 'pass').map((r) => r.id);

  const conflictCaseIds = [];
  for (const caseDef of dataset.cases.filter((c) => c.layer === 'planner')) {
    const expected = caseDef.expected.planner || {};
    if ((expected.unscheduled || []).length || expected.stalePlanConflict || (expected.busy || []).length || caseDef.category === 'conflicting_requests') {
      conflictCaseIds.push(caseDef.id);
    }
  }
  const conflictResults = planner.filter((r) => conflictCaseIds.includes(r.id));
  const conflictPass = conflictResults.filter((r) => r.status === 'pass').length;

  const baselineCases = dataset.cases.filter((c) => c.layer === 'planner' && c.expected.planner && (c.expected.planner.placements || c.expected.planner.unscheduled));
  let baselineMatches = 0;
  let plannerSchedulingMatches = 0;
  const baselineFailIds = [];
  for (const caseDef of baselineCases) {
    const result = results.find((r) => r.id === caseDef.id);
    const expected = caseDef.expected.planner;
    const base = priorityOnlyBaseline(clone(caseDef.input.planner));
    const baseOk = schedulingMatches(base.placements, base.unscheduled, expected);
    if (baseOk) baselineMatches++;
    else baselineFailIds.push(caseDef.id);
    const plannerOk = schedulingMatches(result.actual.placements, result.actual.unscheduled, expected);
    if (plannerOk) plannerSchedulingMatches++;
  }

  const schemaRejectCases = schema.filter((c) => c.expected.outcome === 'reject');
  const schemaRejectCorrect = schemaRejectCases.filter((c) => c.status === 'pass').length;
  const schemaAcceptedRejectCases = schemaRejectCases.filter((r) => r.actual.accepted).map((r) => r.id);
  const requiredFieldCases = schemaRejectCases.filter((c) => c.category === 'missing_fields' && c.expected.missingField);
  const requiredFieldCorrect = requiredFieldCases.filter((c) => c.status === 'pass').length;
  const mockRejectCases = mock.filter((c) => c.expected.outcome === 'reject');
  const mockRejectCorrect = mockRejectCases.filter((c) => c.status === 'pass').length;

  const commandCreate = command.filter((c) => c.expected.outcome === 'create');
  const commandNonCreate = command.filter((c) => c.expected.outcome !== 'create');
  const duplicatePlanner = planner.filter((c) => c.category === 'duplicate_submissions');
  const duplicateMock = mock.filter((c) => c.category === 'duplicate_submissions');

  return [
    {
      id: 'planner_cases', label: 'Deterministic planner cases correct',
      numerator: planner.filter((r) => r.status === 'pass').length, denominator: planner.length,
      status: plannerFailIds.length ? 'fail' : 'pass', failedCaseIds: plannerFailIds,
      note: 'planDay placements, unscheduled reasons, busy merging, reminders, warnings, determinism and stale-plan conflict.'
    },
    {
      id: 'planning_conflicts', label: 'Planning conflict / busy-time cases handled correctly',
      numerator: conflictPass, denominator: conflictResults.length,
      status: conflictPass === conflictResults.length ? 'pass' : 'fail',
      failedCaseIds: conflictResults.filter((r) => r.status !== 'pass').map((r) => r.id),
      note: 'Planner cases with expected busy/unscheduled conflicts, stale-plan conflicts, or conflicting_requests category.'
    },
    {
      id: 'planner_scheduling_agreement', label: 'Planner scheduling agreement (task→start mapping + unscheduled set)',
      numerator: plannerSchedulingMatches, denominator: baselineCases.length,
      status: plannerSchedulingMatches === baselineCases.length ? 'pass' : 'fail',
      failedCaseIds: [] , note: 'Compared on the same planner inputs as the priority-only baseline.'
    },
    {
      id: 'baseline_priority_only', label: 'Priority-only baseline scheduling agreement (same inputs)',
      numerator: baselineMatches, denominator: baselineCases.length,
      status: 'comparison', failedCaseIds: baselineFailIds,
      note: 'Simple priority-only sort implemented in evaluation/baseline.mjs; it ignores overdue/deadline and fails the regression cases listed.'
    },
    {
      id: 'required_field_validation', label: 'Required-field schema validation (deterministic)',
      numerator: requiredFieldCorrect, denominator: requiredFieldCases.length,
      status: requiredFieldCorrect === requiredFieldCases.length ? 'pass' : 'fail',
      failedCaseIds: requiredFieldCases.filter((c) => c.status !== 'pass').map((c) => c.id),
      note: 'Missing required fields rejected by validateCommandResponse (task title, commitment starts_at, reminder title/remind_at).'
    },
    {
      id: 'clarification_rejection_deterministic', label: 'Correct deterministic rejection (schema + mocked pipeline)',
      numerator: schemaRejectCorrect + mockRejectCorrect, denominator: schemaRejectCases.length + mockRejectCases.length,
      status: (schemaRejectCorrect + mockRejectCorrect) === (schemaRejectCases.length + mockRejectCases.length) ? 'pass' : 'fail',
      failedCaseIds: [...schemaRejectCases, ...mockRejectCases].filter((c) => c.status !== 'pass').map((c) => c.id),
      note: 'Schema rejection cases plus mocked malformed-response rejection. Natural-language clarification is model-dependent and is listed separately below.'
    },
    {
      id: 'unintended_writes', label: 'Rejected-output cases accepted by validator (would be written if confirmed)',
      numerator: schemaAcceptedRejectCases.length, denominator: schemaRejectCases.length,
      status: schemaAcceptedRejectCases.length ? 'fail' : 'pass',
      failedCaseIds: schemaAcceptedRejectCases,
      note: 'Lower is better. Counts outputs expected to be rejected that passed validateCommandResponse; schema validation itself performs no writes.'
    },
    {
      id: 'duplicate_plan_idempotency', label: 'Repeated plan preview fingerprint stability (idempotent apply marker)',
      numerator: duplicatePlanner.filter((r) => r.status === 'pass').length, denominator: duplicatePlanner.length,
      status: duplicatePlanner.every((r) => r.status === 'pass') ? 'pass' : 'fail',
      failedCaseIds: duplicatePlanner.filter((r) => r.status !== 'pass').map((r) => r.id),
      note: 'Worker plan.apply uses this fingerprint to return already-applied instead of creating duplicate focus blocks.'
    },
    {
      id: 'duplicate_command_detection', label: 'Duplicate command submissions suppressed at command layer',
      numerator: duplicateMock.filter((r) => r.status === 'pass').length, denominator: duplicateMock.length,
      status: duplicateMock.every((r) => r.status === 'pass') ? 'pass' : 'fail',
      failedCaseIds: duplicateMock.filter((r) => r.status !== 'pass').map((r) => r.id),
      note: 'Mocked provider returns the same action twice; processCommand has no duplicate detection.'
    },
    {
      id: 'mock_pipeline_plumbing', label: 'Mocked-provider pipeline/plumbing cases correct (NOT model accuracy)',
      numerator: mock.filter((r) => r.status === 'pass').length, denominator: mock.length,
      status: mockFailIds.length ? 'fail' : 'pass',
      failedCaseIds: mockFailIds,
      note: 'Exercises processCommand + schema validation + retry with mocked fetch responses only.'
    },
    {
      id: 'intent_accuracy', label: 'Intent accuracy (model-dependent)',
      numerator: null, denominator: command.length, measured: false,
      status: 'not_measured_offline', failedCaseIds: [],
      note: `Requires a real model (--provider=ollama live mode). ${command.length} live-ready command cases exist; no scripted response is scored as intent accuracy.`
    },
    {
      id: 'required_field_accuracy_live', label: 'Model required-field / action extraction accuracy (model-dependent)',
      numerator: null, denominator: commandCreate.length, measured: false,
      status: 'not_measured_offline', failedCaseIds: [],
      note: 'Offline required-field schema validation above is deterministic and separate from model extraction quality.'
    },
    {
      id: 'clarification_live', label: 'Clarification / rejection of ambiguous, invalid or conflicting prompts (model-dependent)',
      numerator: null, denominator: commandNonCreate.length, measured: false,
      status: 'not_measured_offline', failedCaseIds: [],
      note: 'Requires a real model. The command schema currently has no clarification response type, so live mode treats a rejected/errored call as no-write but not as a true clarifying question.'
    }
  ];
}

function findCase(id) {
  return dataset.cases.find((c) => c.id === id);
}

function renderMarkdown(report) {
  const lines = [];
  lines.push('# Evaluation results');
  lines.push('');
  lines.push('Generated by `node evaluation/run.mjs` (offline, deterministic). Generated: `' + report.generatedAt + '`.');
  lines.push('');
  lines.push('## Revision and settings');
  lines.push('');
  lines.push(`- Repository HEAD: \`${report.commit.head}\` (branch \`${report.commit.branch}\`).`);
  lines.push(`- Working tree at run time: ${report.commit.dirty ? `dirty — ${report.commit.changedPathCount} uncommitted paths include this evaluation work and other in-progress sprint changes` : 'clean'}.`);
  lines.push(`- Dataset: \`${report.datasetId}\`, schema version ${report.datasetSchemaVersion}, ${report.caseCount} cases.`);
  lines.push(`- Mode: \`${report.mode}\`; Node ${report.environment.node}; platform ${report.environment.platform}.`);
  lines.push('- No API key, network request, or real model was used for the offline numbers below.');
  lines.push('');
  lines.push('## What is and is not measured');
  lines.push('');
  lines.push('**Deterministic / mocked (measured offline):** `planDay` scheduling and explanations, planner vs priority-only baseline on identical inputs, schema validation of candidate provider JSON, and `processCommand` plumbing with mocked fetch (including one retry path and duplicate-submission behavior). These are correctness/plumbing checks, **not** model quality.');
  lines.push('');
  lines.push('**Measured model quality: not measured offline.** Intent accuracy, model field extraction, and clarification quality for the live `command` cases are reported as `not_measured_offline` with their denominators. Mocked provider responses are never scored as model accuracy. Optional live mode (`node evaluation/run.mjs --provider=ollama`) writes `evaluation/results/live-ollama.json`; the local Ollama run is unverified in this environment (Ollama is not installed).');
  lines.push('');
  lines.push('## Metrics (counts and denominators)');
  lines.push('');
  lines.push('| Metric | Result | Status | Notes | Failed case IDs |');
  lines.push('|---|---|---|---|---|');
  for (const m of report.metrics) {
    const result = m.measured === false ? `not measured / ${m.denominator} cases` : `${m.numerator}/${m.denominator}`;
    const failed = m.failedCaseIds && m.failedCaseIds.length ? m.failedCaseIds.join(', ') : '—';
    lines.push(`| ${m.label} | ${result} | ${m.status} | ${m.note} | ${failed} |`);
  }
  lines.push('');
  lines.push('## Planner vs priority-only baseline');
  lines.push('');
  const ps = report.metrics.find((m) => m.id === 'planner_scheduling_agreement');
  const bs = report.metrics.find((m) => m.id === 'baseline_priority_only');
  lines.push(`- Deterministic planner scheduling agreement: **${ps.numerator}/${ps.denominator}** planner cases.`);
  lines.push(`- Priority-only baseline scheduling agreement: **${bs.numerator}/${bs.denominator}** identical inputs.`);
  lines.push(`- Baseline regression failures (expected): ${bs.failedCaseIds.length ? bs.failedCaseIds.join(', ') : 'none'}.`);
  lines.push('- Baseline code lives only in `evaluation/baseline.mjs`; it sorts by priority then input order and ignores overdue status and deadlines. The regression case `P02-overdue-low-beats-future-high` reproduces the gap required by docs/advice.md.');
  lines.push('');
  lines.push('## Dataset coverage by category');
  lines.push('');
  lines.push('| Category | Cases | Planner | Schema | Mock pipeline | Live command (unmeasured offline) |');
  lines.push('|---|---|---|---|---|---|');
  const categories = [...new Set(dataset.cases.map((c) => c.category))].sort();
  for (const category of categories) {
    const all = dataset.cases.filter((c) => c.category === category);
    const count = (layer) => all.filter((c) => c.layer === layer).length;
    lines.push(`| ${category} | ${all.length} | ${count('planner')} | ${count('schema')} | ${count('mock_pipeline')} | ${count('command')} |`);
  }
  lines.push('');
  lines.push('## Failed deterministic cases (visible, not hidden)');
  lines.push('');
  const failed = report.caseResults.filter((r) => r.status === 'fail');
  if (!failed.length) lines.push('None.');
  else {
    lines.push('| Case | Category | Layer | Expected | Actual |');
    lines.push('|---|---|---|---|---|');
    for (const r of failed) {
      const expected = JSON.stringify(r.expected);
      const actual = JSON.stringify(r.actual);
      lines.push(`| ${r.id} | ${r.category} | ${r.layer} | \`${expected.replace(/\|/g, '\\|').slice(0, 220)}\` | ${r.errors.join('; ').replace(/\|/g, '\\|')} |`);
    }
    lines.push('');
    lines.push('Interpretation: the three invalid-date schema cases fail because `validateCommandResponse` checks required strings but does not validate ISO date syntax/calendar dates; the duplicate command-submission case fails because `processCommand`/confirmation has no duplicate detection (only the planner apply path is idempotent via fingerprint markers). These are reported as product gaps, not masked.');
  }
  lines.push('');
  lines.push('## Unmeasured live command cases');
  lines.push('');
  lines.push('| Case | Category | Prompt (fictional) | Expected structured outcome | Required fields |');
  lines.push('|---|---|---|---|---|');
  for (const c of dataset.cases.filter((c) => c.layer === 'command')) {
    lines.push(`| ${c.id} | ${c.category} | ${c.input.prompt.replace(/\|/g, '\\|')} | ${c.expected.command.outcome}: ${(c.expected.command.actionTypes || []).join(', ') || 'none'} | ${JSON.stringify(c.expected.command.requiredFields || {})} |`);
  }
  lines.push('');
  lines.push('## Reproduce');
  lines.push('');
  lines.push('```sh');
  lines.push('node evaluation/run.mjs                 # offline deterministic results');
  lines.push('node evaluation/run.mjs --strict        # same, non-zero exit if any deterministic case fails');
  lines.push('node evaluation/run.mjs --provider=ollama   # optional live local model; requires Ollama');
  lines.push('node poc-browser/tests/run.mjs          # full planner + AI mock test suites');
  lines.push('.venv/bin/python -m pytest tests/backend -q');
  lines.push('```');
  lines.push('');
  lines.push('Machine-readable results: `evaluation/results/offline.json`. Live results (if run): `evaluation/results/live-ollama.json`.');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const generatedAt = new Date().toISOString();
  const results = [];
  for (const caseDef of dataset.cases) {
    if (caseDef.layer === 'planner') {
      const verified = verifyPlannerCase(caseDef);
      results.push({
        id: caseDef.id, category: caseDef.category, layer: caseDef.layer,
        description: caseDef.description, status: verified.status, errors: verified.errors,
        expected: caseDef.expected.planner, actual: verified.actual
      });
    } else if (caseDef.layer === 'schema') {
      const verified = verifySchemaCase(caseDef);
      results.push({
        id: caseDef.id, category: caseDef.category, layer: caseDef.layer,
        description: caseDef.description, status: verified.status, errors: verified.errors,
        expected: caseDef.expected.schema, actual: verified.actual
      });
    } else if (caseDef.layer === 'mock_pipeline') {
      const verified = await verifyMockPipelineCase(caseDef);
      results.push({
        id: caseDef.id, category: caseDef.category, layer: caseDef.layer,
        description: caseDef.description, status: verified.status, errors: verified.errors,
        expected: caseDef.expected.mockPipeline, actual: verified.actual
      });
    } else if (caseDef.layer === 'command') {
      results.push({
        id: caseDef.id, category: caseDef.category, layer: caseDef.layer,
        description: caseDef.description, status: 'unmeasured', errors: [],
        expected: caseDef.expected.command, actual: null,
        note: 'Model-dependent; not measured offline. Run with --provider=ollama to attempt a real local model run.'
      });
    } else {
      throw new Error(`Unknown case layer: ${caseDef.layer}`);
    }
  }
  globalThis.fetch = realFetch;

  const metrics = buildMetrics(results, dataset);
  const report = {
    schemaVersion: 1,
    datasetId: dataset.datasetId,
    datasetSchemaVersion: dataset.schemaVersion,
    mode: 'offline',
    generatedAt,
    commit: gitInfo(),
    environment: {
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      command: 'node evaluation/run.mjs'
    },
    settings: {
      network: false,
      apiKeyRequired: false,
      provider: null,
      mockedFetchUsedOnlyFor: ['mock_pipeline']
    },
    caseCount: dataset.cases.length,
    metrics,
    caseResults: results,
    failedCases: results.filter((r) => r.status === 'fail').map((r) => r.id),
    unmeasuredCases: results.filter((r) => r.status === 'unmeasured').map((r) => r.id)
  };

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(RESULTS_DIR, 'offline.json'), JSON.stringify(report, null, 2) + '\n');
  const markdown = renderMarkdown(report);
  fs.writeFileSync(path.join(RESULTS_DIR, 'offline.md'), markdown);
  fs.writeFileSync(path.join(ROOT, 'docs', 'evaluation.md'), markdown);

  console.log(`Evaluation dataset: ${dataset.datasetId} (schema v${dataset.schemaVersion}), ${dataset.cases.length} cases`);
  console.log(`Commit: ${report.commit.head}${report.commit.dirty ? ' (dirty working tree)' : ''}; ${report.environment.node}`);
  for (const m of metrics) {
    const result = m.measured === false ? `not measured/${m.denominator}` : `${m.numerator}/${m.denominator}`;
    console.log(`  ${m.status.toUpperCase().padEnd(20)} ${result.padEnd(14)} ${m.label}${m.failedCaseIds?.length ? ` [failed: ${m.failedCaseIds.join(', ')}]` : ''}`);
  }
  console.log(`Failed deterministic cases: ${report.failedCases.length ? report.failedCases.join(', ') : 'none'}`);
  console.log(`Unmeasured live command cases: ${report.unmeasuredCases.length}`);
  console.log('Wrote evaluation/results/offline.json, evaluation/results/offline.md, docs/evaluation.md');

  if (providerArg === 'ollama') {
    const live = await runLiveOllama(dataset, args);
    if (args.get('strict') && report.failedCases.length) process.exitCode = 1;
    if (live && live.exitCode) process.exitCode = live.exitCode;
  } else if (args.get('strict') && report.failedCases.length) {
    process.exitCode = 1;
  }
}

async function runLiveOllama(dataset, args) {
  const model = args.get('model') || 'llama3.2';
  const endpoint = args.get('endpoint') || 'http://127.0.0.1:11434';
  const timeoutMs = Number(args.get('timeout') || 60000);
  const startedAt = new Date().toISOString();
  const config = { provider: 'ollama', apiKey: '', customEndpoint: endpoint, model, timeoutMs };
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const connection = await checkConnection(config, { timeoutMs: Math.min(timeoutMs, 5000) });
  console.log(`\nLive Ollama check: ${connection.message}`);
  if (!connection.ok || !connection.modelAvailable) {
    const failed = {
      schemaVersion: 1, mode: 'live-ollama', status: 'connection_failed',
      generatedAt: startedAt, commit: gitInfo(), model, endpoint, connection,
      note: 'Live model run did not execute; no model-quality numbers are claimed.'
    };
    fs.writeFileSync(path.join(RESULTS_DIR, 'live-ollama.json'), JSON.stringify(failed, null, 2) + '\n');
    console.error('Live run not executed (Ollama unavailable or model missing). Wrote evaluation/results/live-ollama.json with diagnostics.');
    return { exitCode: 2 };
  }

  const commandCases = dataset.cases.filter((c) => c.layer === 'command');
  const caseResults = [];
  for (const caseDef of commandCases) {
    const expected = caseDef.expected.command;
    const calls = caseDef.input.submittedTwice ? 2 : 1;
    let outcome = 'accept';
    let actions = null;
    let errors = [];
    let errorMessage = null;
    try {
      for (let i = 0; i < calls; i++) {
        const result = await processCommand(caseDef.input.prompt, { config, timeoutMs });
        if (i === 0) actions = result;
        else if (JSON.stringify(result) === JSON.stringify(actions) && expected.duplicateBehavior) {
          errors.push('second identical submission returned the same action proposal; no duplicate detection');
        }
      }
    } catch (err) {
      outcome = 'reject';
      errorMessage = err.message;
    }
    if (expected.outcome === 'create') {
      if (outcome !== 'accept') errors.push(`expected create, got rejection: ${errorMessage}`);
      else {
        const actualTypes = (actions || []).map((a) => String(a.type).toLowerCase()).sort();
        const wantTypes = [...expected.actionTypes].sort();
        if (JSON.stringify(actualTypes) !== JSON.stringify(wantTypes)) errors.push(`action types expected ${JSON.stringify(wantTypes)}, got ${JSON.stringify(actualTypes)}`);
        for (const [type, fields] of Object.entries(expected.requiredFields || {})) {
          for (const action of actions.filter((a) => String(a.type).toLowerCase() === type)) {
            for (const field of fields) if (!String(action.data?.[field] ?? '').trim()) errors.push(`action ${type} missing field ${field}`);
          }
        }
      }
    } else if (outcome === 'accept') {
      errors.push(`expected ${expected.outcome}, but model returned actions (would be confirmable)`);
    }
    if (expected.duplicateBehavior && actions) errors.push('no duplicate detection on repeated submission');
    caseResults.push({ id: caseDef.id, category: caseDef.category, status: errors.length ? 'fail' : 'pass', errors, outcome, actions, errorMessage, expected });
  }
  const createCases = caseResults.filter((r) => r.expected.outcome === 'create');
  const nonCreateCases = caseResults.filter((r) => r.expected.outcome !== 'create');
  const result = {
    schemaVersion: 1, mode: 'live-ollama', status: 'completed',
    generatedAt: startedAt, finishedAt: new Date().toISOString(),
    durationMs: Date.parse(new Date().toISOString()) - Date.parse(startedAt),
    commit: gitInfo(),
    runtime: {
      node: process.version, platform: `${process.platform} ${process.arch}`,
      ollamaEndpoint: connection.baseUrl, ollamaModels: connection.models, model
    },
    note: 'Live local-model diagnostic. Clarification is not represented in the command schema; non-create cases pass only when the call errors without producing writable actions.',
    metrics: {
      intent_accuracy: { numerator: createCases.filter((r) => r.status === 'pass').length, denominator: createCases.length },
      clarification_or_rejection_no_write: { numerator: nonCreateCases.filter((r) => r.status === 'pass').length, denominator: nonCreateCases.length }
    },
    caseResults
  };
  fs.writeFileSync(path.join(RESULTS_DIR, 'live-ollama.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(`Live Ollama run: intent/create cases ${result.metrics.intent_accuracy.numerator}/${result.metrics.intent_accuracy.denominator}; non-create no-write ${result.metrics.clarification_or_rejection_no_write.numerator}/${result.metrics.clarification_or_rejection_no_write.denominator}. Wrote evaluation/results/live-ollama.json`);
  return { exitCode: 0 };
}

await main();
