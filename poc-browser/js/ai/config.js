const CONFIG_KEY = 'ea_ai_config';
const SESSION_KEY = 'ea_ai_session_key';

export const DEFAULT_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434';
export const DEFAULT_OLLAMA_MODEL = 'llama3.2';
export const DEFAULT_TIMEOUT_MS = 30000;
export const DEFAULT_CONFIG = {
  provider: 'gemini',
  apiKey: '',
  customEndpoint: '',
  model: '',
  timeoutMs: DEFAULT_TIMEOUT_MS
};

// Used only when a browser environment has no sessionStorage (for example
// some unit-test runners). Never persisted to localStorage.
let memorySessionKey = null;

function localStore() {
  try {
    return globalThis.localStorage || null;
  } catch (e) {
    return null;
  }
}

function sessionStore() {
  try {
    return globalThis.sessionStorage || null;
  } catch (e) {
    return null;
  }
}

function readSessionApiKey() {
  const store = sessionStore();
  if (!store) return memorySessionKey || '';
  try {
    return store.getItem(SESSION_KEY) || '';
  } catch (e) {
    return '';
  }
}

function writeSessionApiKey(apiKey) {
  const value = apiKey === undefined || apiKey === null ? '' : String(apiKey);
  const store = sessionStore();
  if (!store) {
    memorySessionKey = value;
    return;
  }
  try {
    if (value) {
      store.setItem(SESSION_KEY, value);
    } else {
      store.removeItem(SESSION_KEY);
    }
  } catch (e) {
    memorySessionKey = value;
  }
  memorySessionKey = null;
}

function normalizeTimeoutMs(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.floor(parsed);
}

export function normalizeEndpoint(endpoint, provider = 'gemini') {
  const trimmed = String(endpoint ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  // Local Ollama normally listens on plain HTTP. Never force HTTPS for a
  // localhost runtime; cloud endpoints keep their existing HTTPS default.
  if ((provider || '').toLowerCase() === 'ollama') {
    return `http://${trimmed}`;
  }
  return `https://${trimmed}`;
}

export function resolveEndpoint(config) {
  const provider = (config?.provider || 'gemini').toLowerCase();
  const normalized = normalizeEndpoint(config?.customEndpoint || '', provider);
  if (provider === 'ollama' && !normalized) {
    return DEFAULT_OLLAMA_ENDPOINT;
  }
  return normalized;
}

export function effectiveModel(provider, model) {
  const trimmed = String(model ?? '').trim();
  if (trimmed) return trimmed;
  if ((provider || '').toLowerCase() === 'ollama') return DEFAULT_OLLAMA_MODEL;
  return '';
}

function readPersistedConfig() {
  const store = localStore();
  if (!store) return {};
  let parsed;
  let raw = null;
  try {
    raw = store.getItem(CONFIG_KEY);
    if (!raw) return {};
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    parsed = { ...value };
  } catch (e) {
    if (raw && raw.includes('apiKey')) {
      try { store.removeItem(CONFIG_KEY); } catch (removeErr) { /* ignore */ }
    }
    return {};
  }

  // Credentials must never live in localStorage. If an older build stored the
  // API key there, strip it immediately instead of returning or migrating it
  // into a form that could be read by other page scripts.
  if (Object.prototype.hasOwnProperty.call(parsed, 'apiKey')) {
    delete parsed.apiKey;
    try {
      store.setItem(CONFIG_KEY, JSON.stringify(parsed));
    } catch (e) {
      // Ignore storage write failures; the key is still excluded below.
    }
  }
  return parsed;
}

export function getAiConfig() {
  const persisted = readPersistedConfig();
  const provider = String(persisted.provider || DEFAULT_CONFIG.provider).toLowerCase() || DEFAULT_CONFIG.provider;
  const config = {
    ...DEFAULT_CONFIG,
    ...persisted,
    provider,
    apiKey: readSessionApiKey(),
    customEndpoint: normalizeEndpoint(persisted.customEndpoint, provider),
    model: effectiveModel(provider, persisted.model),
    timeoutMs: normalizeTimeoutMs(persisted.timeoutMs)
  };
  return config;
}

export function saveAiConfig({ provider, apiKey, customEndpoint, model, timeoutMs } = {}) {
  const current = getAiConfig();
  const nextProvider = provider !== undefined
    ? (String(provider).trim().toLowerCase() || DEFAULT_CONFIG.provider)
    : current.provider;

  let nextEndpoint;
  if (customEndpoint !== undefined) {
    nextEndpoint = normalizeEndpoint(customEndpoint, nextProvider);
  } else {
    nextEndpoint = normalizeEndpoint(current.customEndpoint, nextProvider);
  }

  let nextModel;
  if (model !== undefined) {
    nextModel = String(model).trim();
  } else if (nextProvider !== current.provider) {
    nextModel = '';
  } else {
    nextModel = current.model;
  }
  nextModel = effectiveModel(nextProvider, nextModel);

  const nextTimeoutMs = timeoutMs !== undefined
    ? normalizeTimeoutMs(timeoutMs)
    : normalizeTimeoutMs(current.timeoutMs);

  const nextApiKey = apiKey !== undefined ? String(apiKey).trim() : readSessionApiKey();
  writeSessionApiKey(nextApiKey);

  const updated = {
    provider: nextProvider,
    apiKey: nextApiKey,
    customEndpoint: nextEndpoint,
    model: nextModel,
    timeoutMs: nextTimeoutMs
  };

  // Persist only non-secret preferences.
  const persisted = { ...updated };
  delete persisted.apiKey;
  try {
    localStore()?.setItem(CONFIG_KEY, JSON.stringify(persisted));
  } catch (e) {
    // Storage failures should not crash the settings form.
  }
  return updated;
}

/**
 * Remove session credentials and scrub any legacy localStorage API key.
 * Returns true when at least one stored secret was removed.
 */
export function clearPersistedSecrets() {
  let cleared = false;
  const store = localStore();
  if (store) {
    try {
      const raw = store.getItem(CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && Object.prototype.hasOwnProperty.call(parsed, 'apiKey')) {
          delete parsed.apiKey;
          store.setItem(CONFIG_KEY, JSON.stringify(parsed));
          cleared = true;
        }
      }
    } catch (e) {
      // If a corrupt legacy blob mentions apiKey, remove it outright.
      try {
        const raw = store.getItem(CONFIG_KEY);
        if (raw && raw.includes('apiKey')) {
          store.removeItem(CONFIG_KEY);
          cleared = true;
        }
      } catch (removeErr) { /* ignore */ }
    }
  }

  const sStore = sessionStore();
  if (sStore) {
    try {
      if (sStore.getItem(SESSION_KEY) !== null) {
        sStore.removeItem(SESSION_KEY);
        cleared = true;
      }
    } catch (e) {
      // Ignore.
    }
  } else if (memorySessionKey) {
    cleared = true;
  }
  memorySessionKey = null;
  return cleared;
}

export function removeStoredKey() {
  return clearPersistedSecrets();
}

export function validateAiConfig(config) {
  const cfg = config || getAiConfig();
  const apiKey = String(cfg.apiKey || '').trim();
  const provider = String(cfg.provider || 'gemini').toLowerCase();
  const customEndpoint = String(cfg.customEndpoint || '').trim();

  if (provider === 'ollama') {
    // A keyless local runtime is valid. Endpoints without a scheme are
    // normalized to plain HTTP for loopback runs.
    if (customEndpoint && !/^https?:\/\//i.test(normalizeEndpoint(customEndpoint, 'ollama'))) {
      return false;
    }
    const timeout = cfg.timeoutMs;
    if (timeout !== undefined && timeout !== '' && (!Number.isFinite(Number(timeout)) || Number(timeout) <= 0)) {
      return false;
    }
    return true;
  }
  if (provider === 'opencode') {
    return Boolean(apiKey || customEndpoint);
  }
  return Boolean(apiKey);
}
