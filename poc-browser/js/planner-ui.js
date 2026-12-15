import { db } from './db/client.js';

const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const timeOf = (stamp) => String(stamp || '').slice(11, 16);
const rangeOf = (start, end) => `${timeOf(start)}–${timeOf(end)}`;

function renderPlanHtml(plan) {
  const placements = plan.placements || [];
  const unscheduled = plan.unscheduled || [];
  const busy = plan.busy || [];
  const reminders = plan.reminders || [];
  const warnings = plan.warnings || [];

  const busyHtml = busy.length
    ? `<ul class="plan-list">${busy.map((interval) => `<li><span class="plan-time">${esc(rangeOf(interval.startsAt, interval.endsAt))}</span> <span>${esc((interval.commitments || []).map((item) => item.title).join(', '))}</span></li>`).join('')}</ul>`
    : '<p class="empty-state mb-0">No scheduled commitments block this working window.</p>';

  const placementsHtml = placements.length
    ? `<ol class="plan-list plan-placements">${placements.map((placement) => `
      <li class="plan-entry">
        <div class="plan-entry-head">
          <span class="plan-time">${esc(rangeOf(placement.startsAt, placement.endsAt))}</span>
          <span class="fw-semibold">${esc(placement.taskTitle)}</span>
          <span class="badge badge-soft">${esc(placement.priority)} priority</span>
          ${placement.durationAssumed ? `<span class="badge plan-badge-assumed">Assumed duration: ${esc(placement.durationMinutes)} min</span>` : ''}
        </div>
        <ul class="plan-reasons">${(placement.reasons || []).map((reason) => `<li>${esc(reason)}</li>`).join('')}</ul>
      </li>`).join('')}</ol>`
    : `<p class="empty-state mb-0">${(plan.unscheduled || []).length ? 'No open task fits in the remaining working hours.' : 'No open tasks to schedule.'}</p>`;

  const unscheduledHtml = unscheduled.length
    ? `<ul class="plan-list plan-unscheduled">${unscheduled.map((item) => `
      <li class="plan-entry">
        <div class="plan-entry-head">
          <span class="fw-semibold">${esc(item.taskTitle)}</span>
          <span class="badge badge-soft">${esc(item.priority)} priority</span>
          ${item.durationAssumed ? `<span class="badge plan-badge-assumed">Assumed duration: ${esc(item.durationMinutes)} min</span>` : `<span class="badge badge-soft">${esc(item.durationMinutes)} min</span>`}
        </div>
        <p class="plan-unscheduled-reason mb-0">${esc(item.reason)}</p>
      </li>`).join('')}</ul>`
    : '<p class="empty-state mb-0">Every open task was placed.</p>';

  const remindersHtml = reminders.length
    ? `<section class="plan-section"><h3 class="h6">Relevant reminders</h3><ul class="plan-list">${reminders.map((reminder) => `<li><span class="plan-time">${esc(String(reminder.remindAt).slice(0, 16).replace('T', ' '))}</span> <span>${esc(reminder.title)}</span>${reminder.overdue ? ' <span class="badge plan-badge-assumed">overdue</span>' : ''}</li>`).join('')}</ul></section>`
    : '';

  const warningsHtml = warnings.length
    ? `<div class="alert alert-warning py-2 mt-3 mb-0"><strong>Notes:</strong><ul class="mb-0">${warnings.map((warning) => `<li>${esc(warning)}</li>`).join('')}</ul></div>`
    : '';

  return `
    <p class="plan-meta">Planned for <strong>${esc(plan.date)}</strong> · Clock ${esc(timeOf(plan.now))} · Working hours ${esc(plan.workingHours.start)}–${esc(plan.workingHours.end)} · Default estimate ${esc(plan.defaultDurationMinutes)} min</p>
    <p class="plan-summary">${esc(plan.stats.scheduled)} scheduled · ${esc(plan.stats.unscheduled)} unscheduled. Applying creates focus blocks linked to tasks; existing commitments are never moved.</p>
    <section class="plan-section"><h3 class="h6">Proposed schedule</h3>${placementsHtml}</section>
    <section class="plan-section"><h3 class="h6">Unscheduled tasks</h3>${unscheduledHtml}</section>
    <section class="plan-section"><h3 class="h6">Existing commitments (kept)</h3>${busyHtml}</section>
    ${remindersHtml}
    ${warningsHtml}
  `;
}

export function showPlannerModal(options = {}) {
  const previousModal = document.getElementById('plan-day-modal');
  if (previousModal) previousModal.remove();
  const restoreFocus = document.activeElement && typeof document.activeElement.focus === 'function' ? document.activeElement : null;

  const modal = document.createElement('div');
  modal.id = 'plan-day-modal';
  modal.className = 'plan-modal';
  modal.innerHTML = `
    <div class="plan-dialog" role="dialog" aria-modal="true" aria-labelledby="plan-modal-title" tabindex="-1">
      <div class="plan-modal-header">
        <div>
          <p class="eyebrow mb-1">Offline deterministic planner</p>
          <h2 class="h5 mb-0" id="plan-modal-title">Plan my day</h2>
        </div>
        <button type="button" class="btn-close" data-plan-close aria-label="Close plan preview"></button>
      </div>
      <div class="plan-modal-body" id="plan-modal-body">
        <p class="empty-state">Building plan from local tasks and commitments…</p>
      </div>
      <div class="plan-modal-status" id="plan-modal-status" role="status" aria-live="polite"></div>
      <div class="plan-modal-footer">
        <button type="button" class="btn btn-outline-secondary" data-plan-cancel>Cancel</button>
        <button type="button" class="btn btn-primary" data-plan-apply disabled>Apply plan</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  document.body.classList.add('plan-modal-open');

  const dialog = modal.querySelector('.plan-dialog');
  const bodyEl = modal.querySelector('#plan-modal-body');
  const statusEl = modal.querySelector('#plan-modal-status');
  const applyBtn = modal.querySelector('[data-plan-apply]');
  const cancelBtn = modal.querySelector('[data-plan-cancel]');
  let plan = null;
  let busy = false;
  let closed = false;

  let resolveClosed;
  const closedPromise = new Promise((resolve) => { resolveClosed = resolve; });

  function setStatus(message, kind = 'info') {
    statusEl.className = `plan-modal-status${message ? ` alert alert-${kind} py-2 mx-3 mt-2 mb-0` : ''}`;
    statusEl.textContent = message || '';
  }

  function close(result) {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeydown);
    document.body.classList.remove('plan-modal-open');
    modal.remove();
    if (restoreFocus && document.contains(restoreFocus)) restoreFocus.focus();
    resolveClosed(result);
  }

  function onKeydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!busy) close({ status: 'cancelled' });
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...dialog.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  modal.addEventListener('click', (event) => {
    if (event.target === modal && !busy) close({ status: 'cancelled' });
  });
  modal.querySelectorAll('[data-plan-close], [data-plan-cancel]').forEach((button) => {
    button.addEventListener('click', () => { if (!busy) close({ status: 'cancelled' }); });
  });
  document.addEventListener('keydown', onKeydown);
  dialog.focus();

  applyBtn.addEventListener('click', async () => {
    if (!plan || busy || !(plan.placements || []).length) return;
    busy = true;
    applyBtn.disabled = true;
    cancelBtn.disabled = true;
    modal.querySelectorAll('[data-plan-close]').forEach((button) => { button.disabled = true; });
    setStatus('Revalidating conflicts and applying plan…', 'info');
    try {
      const result = await db.call('plan.apply', { plan });
      if (closed) return;
      const message = result.message || 'Plan applied';
      close({ status: result.status, result });
      if (typeof options.onApplied === 'function') options.onApplied(message, result);
    } catch (error) {
      if (closed) return;
      busy = false;
      applyBtn.disabled = false;
      cancelBtn.disabled = false;
      modal.querySelectorAll('[data-plan-close]').forEach((button) => { button.disabled = false; });
      setStatus(`Could not apply plan: ${error.message}`, 'danger');
    }
  });

  const loadPlan = (async () => {
    try {
      plan = await db.call('plan.preview');
      if (closed) return;
      bodyEl.innerHTML = renderPlanHtml(plan);
      applyBtn.disabled = !(plan.placements || []).length;
      if (!(plan.placements || []).length) setStatus('Nothing to apply. Existing commitments and tasks are unchanged.', 'info');
    } catch (error) {
      if (closed) return;
      bodyEl.innerHTML = `<div class="alert alert-danger mb-0">Could not build a plan: ${esc(error.message)}</div>`;
      applyBtn.disabled = true;
    }
  })();

  return closedPromise.finally(() => loadPlan.catch(() => {}));
}
