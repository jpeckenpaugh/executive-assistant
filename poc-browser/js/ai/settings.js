import {
  getAiConfig,
  saveAiConfig,
  clearPersistedSecrets,
  DEFAULT_OLLAMA_ENDPOINT,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_TIMEOUT_MS
} from './config.js';
import { checkConnection } from './cloud-client.js';

const PROVIDERS = [
  ['ollama', 'Local (Ollama)'],
  ['gemini', 'Google Gemini 2.5 Flash'],
  ['openai', 'OpenAI GPT-4o'],
  ['opencode', 'OpenCode Zen / Custom Proxy'],
  ['anthropic', 'Anthropic Claude']
];

function escapeHtml(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function providerLabel(provider) {
  const found = PROVIDERS.find(([id]) => id === provider);
  return found ? found[1] : provider;
}

export function renderAiSettings(config = getAiConfig()) {
  const cfg = {
    provider: 'gemini',
    apiKey: '',
    customEndpoint: '',
    model: '',
    timeoutMs: DEFAULT_TIMEOUT_MS,
    ...config
  };
  const provider = String(cfg.provider || 'gemini').toLowerCase();
  const isLocal = provider === 'ollama';
  const endpointPlaceholder = isLocal ? DEFAULT_OLLAMA_ENDPOINT : 'https://...';
  const modelValue = cfg.model || (isLocal ? DEFAULT_OLLAMA_MODEL : '');
  const modelPlaceholder = isLocal ? DEFAULT_OLLAMA_MODEL : 'Provider default';
  const timeoutValue = Number.isFinite(Number(cfg.timeoutMs)) && Number(cfg.timeoutMs) > 0
    ? Number(cfg.timeoutMs)
    : DEFAULT_TIMEOUT_MS;

  return `
    <div class="ai-settings" data-ai-settings>
      <form class="row g-3" data-form-ai-config autocomplete="off">
        <div class="col-md-6">
          <label class="form-label" for="ai_provider">Provider</label>
          <select class="form-select" id="ai_provider" name="ai_provider">
            ${PROVIDERS.map(([id, label]) => `<option value="${escapeHtml(id)}" ${provider === id ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}
          </select>
        </div>
        <div class="col-md-6">
          <label class="form-label" for="ai_api_key">API Key <span class="badge bg-secondary">session-only</span></label>
          <input class="form-control" id="ai_api_key" name="ai_api_key" type="password" value="${escapeHtml(cfg.apiKey || '')}" autocomplete="off" spellcheck="false" data-session-only="true" placeholder="Stored in sessionStorage only; not needed for local Ollama">
          <div class="form-text">Kept in sessionStorage for this browser tab session only. Never saved to localStorage or sent to local Ollama.</div>
        </div>
        <div class="col-md-6">
          <label class="form-label" for="ai_custom_endpoint">Endpoint URL</label>
          <input class="form-control" id="ai_custom_endpoint" name="ai_custom_endpoint" type="text" inputmode="url" value="${escapeHtml(cfg.customEndpoint || '')}" placeholder="${escapeHtml(endpointPlaceholder)}">
          <div class="form-text">Local Ollama default: <code>${escapeHtml(DEFAULT_OLLAMA_ENDPOINT)}</code>. Cloud endpoints default to HTTPS.</div>
        </div>
        <div class="col-md-6">
          <label class="form-label" for="ai_model">Model</label>
          <input class="form-control" id="ai_model" name="ai_model" type="text" value="${escapeHtml(modelValue)}" placeholder="${escapeHtml(modelPlaceholder)}">
          <div class="form-text">For local Ollama the default model is <code>${escapeHtml(DEFAULT_OLLAMA_MODEL)}</code>.</div>
        </div>
        <div class="col-md-6">
          <label class="form-label" for="ai_timeout_ms">Request timeout (ms)</label>
          <input class="form-control" id="ai_timeout_ms" name="ai_timeout_ms" type="number" min="1000" step="1000" value="${escapeHtml(timeoutValue)}">
          <div class="form-text">Default: ${escapeHtml(DEFAULT_TIMEOUT_MS)} ms.</div>
        </div>
        <div class="col-12 d-flex flex-wrap gap-2">
          <button class="btn btn-primary" type="submit">Save AI Settings</button>
          <button class="btn btn-outline-primary" type="button" data-ai-settings-action="test-connection">Test connection</button>
          <button class="btn btn-outline-danger" type="button" data-ai-settings-action="clear-keys">Remove stored API keys</button>
        </div>
      </form>
      <div class="mt-3 small text-secondary">
        Provider and model preferences are stored in localStorage; API keys are session-only. The local Ollama provider is keyless and does not fall back to a cloud provider.
      </div>
      <div class="alert alert-info d-none mt-3" data-ai-status role="status" aria-live="polite"></div>
    </div>
  `;
}

export function render(config) {
  return renderAiSettings(config);
}

function readFormValues(form) {
  const values = {};
  if (typeof FormData !== 'undefined') {
    for (const [key, value] of new FormData(form).entries()) {
      values[key] = value;
    }
  } else if (form?.elements) {
    for (const el of form.elements) {
      if (el?.name) values[el.name] = el.value;
    }
  }
  return {
    provider: String(values.ai_provider || 'gemini').toLowerCase(),
    apiKey: String(values.ai_api_key ?? ''),
    customEndpoint: String(values.ai_custom_endpoint ?? ''),
    model: String(values.ai_model ?? ''),
    timeoutMs: values.ai_timeout_ms
  };
}

function setStatus(statusEl, message, kind = 'info') {
  if (!statusEl) return;
  if (!message) {
    statusEl.className = 'alert d-none mt-3';
    statusEl.textContent = '';
    statusEl.removeAttribute('data-status-kind');
    return;
  }
  statusEl.className = `alert alert-${kind} mt-3`;
  statusEl.setAttribute('data-status-kind', kind);
  statusEl.textContent = message;
}

function findParts(root) {
  const el = root && typeof root === 'object' && root.nodeType ? root : null;
  if (!el) return { container: null, form: null, status: null };
  const form = el.matches?.('form[data-form-ai-config]')
    ? el
    : (el.querySelector?.('form[data-form-ai-config]') || null);
  const container = el.matches?.('[data-ai-settings]')
    ? el
    : (form?.closest?.('[data-ai-settings]') || el);
  const status = container?.querySelector?.('[data-ai-status]') ||
    form?.parentElement?.querySelector?.('[data-ai-status]') ||
    null;
  return { container, form, status };
}

export function bindAiSettings(root, options = {}) {
  let container = root;
  if (typeof root === 'string' && typeof document !== 'undefined') {
    container = document.querySelector(root);
  }
  if (!container && typeof document !== 'undefined') {
    container = document.querySelector('[data-ai-settings]');
  }
  const parts = findParts(container);
  if (!parts.form) return null;

  const { form, status } = parts;
  let activeTestController = null;

  const onProviderChange = () => {
    const provider = String(form.querySelector('[name="ai_provider"]')?.value || 'gemini').toLowerCase();
    const endpoint = form.querySelector('[name="ai_custom_endpoint"]');
    const model = form.querySelector('[name="ai_model"]');
    if (endpoint) endpoint.placeholder = provider === 'ollama' ? DEFAULT_OLLAMA_ENDPOINT : 'https://...';
    if (model) {
      model.placeholder = provider === 'ollama' ? DEFAULT_OLLAMA_MODEL : 'Provider default';
      if (provider === 'ollama' && !model.value.trim()) {
        model.value = DEFAULT_OLLAMA_MODEL;
      } else if (provider !== 'ollama' && model.value.trim() === DEFAULT_OLLAMA_MODEL) {
        model.value = '';
      }
    }
  };

  const onSubmit = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const values = readFormValues(form);
    const saved = saveAiConfig({
      provider: values.provider,
      apiKey: values.apiKey,
      customEndpoint: values.customEndpoint,
      model: values.model,
      timeoutMs: values.timeoutMs
    });
    setStatus(status, `AI settings saved for ${providerLabel(saved.provider)}.`, 'success');
    if (typeof options.onSaved === 'function') options.onSaved(saved);
  };

  const onTestConnection = async () => {
    const values = readFormValues(form);
    const config = {
      provider: values.provider,
      apiKey: values.apiKey,
      customEndpoint: values.customEndpoint,
      model: values.model,
      timeoutMs: values.timeoutMs
    };
    if (activeTestController) activeTestController.abort();
    activeTestController = new AbortController();
    const testBtn = form.querySelector('[data-ai-settings-action="test-connection"]');
    if (testBtn) testBtn.disabled = true;
    setStatus(status, 'Testing connection...', 'info');
    try {
      const result = await checkConnection(config, { signal: activeTestController.signal });
      if (result.ok && result.modelAvailable !== false) {
        setStatus(status, result.message, 'success');
      } else if (result.ok) {
        setStatus(status, result.message, 'warning');
      } else {
        setStatus(status, result.message || result.error || 'Connection failed.', result.aborted ? 'secondary' : 'danger');
      }
      if (typeof options.onConnectionTested === 'function') options.onConnectionTested(result);
    } finally {
      activeTestController = null;
      if (testBtn) testBtn.disabled = false;
    }
  };

  const onClearKeys = () => {
    const cleared = clearPersistedSecrets();
    const keyInput = form.querySelector('[name="ai_api_key"]');
    if (keyInput) keyInput.value = '';
    setStatus(
      status,
      cleared
        ? 'Removed stored API keys (session key and any legacy localStorage key).'
        : 'No stored API keys were found.',
      'success'
    );
    if (typeof options.onCleared === 'function') options.onCleared();
  };

  const onClick = (event) => {
    const target = event.target?.closest?.('[data-ai-settings-action]');
    if (!target || !form.contains(target)) return;
    const action = target.getAttribute('data-ai-settings-action');
    if (action === 'test-connection') {
      event.preventDefault();
      event.stopPropagation();
      onTestConnection();
    } else if (action === 'clear-keys') {
      event.preventDefault();
      event.stopPropagation();
      onClearKeys();
    }
  };

  const providerSelect = form.querySelector('[name="ai_provider"]');
  form.addEventListener('submit', onSubmit);
  form.addEventListener('click', onClick);
  providerSelect?.addEventListener('change', onProviderChange);

  return function cleanup() {
    if (activeTestController) activeTestController.abort();
    form.removeEventListener('submit', onSubmit);
    form.removeEventListener('click', onClick);
    providerSelect?.removeEventListener('change', onProviderChange);
  };
}

export function initAiSettings(root, options = {}) {
  return bindAiSettings(root, options);
}
