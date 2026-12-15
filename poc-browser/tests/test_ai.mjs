// Global browser environment mocks for Node.js execution
globalThis.Worker = class Worker {
  constructor() {}
  postMessage() {}
  addEventListener() {}
};

class StorageMock {
  constructor() {
    this.store = new Map();
  }
  getItem(key) {
    return this.store.has(key) ? this.store.get(key) : null;
  }
  setItem(key, value) {
    this.store.set(key, String(value));
  }
  removeItem(key) {
    this.store.delete(key);
  }
  clear() {
    this.store.clear();
  }
}

globalThis.localStorage = new StorageMock();
globalThis.sessionStorage = new StorageMock();

import assert from 'node:assert';

const {
  getAiConfig,
  saveAiConfig,
  validateAiConfig,
  clearPersistedSecrets,
  removeStoredKey,
  resolveEndpoint,
  normalizeEndpoint,
  DEFAULT_OLLAMA_ENDPOINT,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_TIMEOUT_MS
} = await import('../js/ai/config.js');
const { completeJson, checkConnection } = await import('../js/ai/cloud-client.js');
const { generateBulkItems, validateGeneratedResponse } = await import('../js/ai/generator.js');
const {
  processCommand,
  validateCommandResponse,
  showCommandPreviewModal,
  clearDuplicateProposalCache,
  resetProcessCommandCache
} = await import('../js/ai/command-agent.js');
const { db } = await import('../js/db/client.js');
const { renderAiSettings } = await import('../js/ai/settings.js');

let passedTests = 0;
let totalTests = 0;

function test(name, fn) {
  totalTests++;
  try {
    fn();
    passedTests++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    throw err;
  }
}

async function asyncTest(name, fn) {
  totalTests++;
  try {
    await fn();
    passedTests++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    throw err;
  }
}

function resetStorage() {
  localStorage.clear();
  sessionStorage.clear();
}

console.log('Starting AI Integration Verification Suite...\n');

// ==========================================
// 1. config.js Tests
// ==========================================
console.log('--- 1. Testing config.js ---');

test('getAiConfig returns default fallback when empty or corrupted', () => {
  resetStorage();
  const defaultConfig = getAiConfig();
  assert.deepStrictEqual(defaultConfig, {
    provider: 'gemini',
    apiKey: '',
    customEndpoint: '',
    model: '',
    timeoutMs: DEFAULT_TIMEOUT_MS
  });

  localStorage.setItem('ea_ai_config', 'invalid json {{{');
  const fallbackConfig = getAiConfig();
  assert.deepStrictEqual(fallbackConfig, {
    provider: 'gemini',
    apiKey: '',
    customEndpoint: '',
    model: '',
    timeoutMs: DEFAULT_TIMEOUT_MS
  });
});

test('saveAiConfig saves and retrieves configuration correctly with session-only key', () => {
  resetStorage();
  const saved = saveAiConfig({
    provider: 'openai',
    apiKey: 'sk-test-key',
    customEndpoint: 'https://custom.openai.com/v1'
  });

  assert.deepStrictEqual(saved, {
    provider: 'openai',
    apiKey: 'sk-test-key',
    customEndpoint: 'https://custom.openai.com/v1',
    model: '',
    timeoutMs: DEFAULT_TIMEOUT_MS
  });

  const retrieved = getAiConfig();
  assert.deepStrictEqual(retrieved, saved);

  // API key is in sessionStorage, never in localStorage.
  const persisted = JSON.parse(localStorage.getItem('ea_ai_config'));
  assert.strictEqual(Object.prototype.hasOwnProperty.call(persisted, 'apiKey'), false);
  assert.strictEqual(JSON.stringify(persisted).includes('sk-test-key'), false);
  assert.strictEqual(sessionStorage.getItem('ea_ai_session_key'), 'sk-test-key');

  // Partial update
  const updated = saveAiConfig({ apiKey: 'sk-updated-key' });
  assert.strictEqual(updated.provider, 'openai');
  assert.strictEqual(updated.apiKey, 'sk-updated-key');
  assert.strictEqual(updated.customEndpoint, 'https://custom.openai.com/v1');
  assert.strictEqual(sessionStorage.getItem('ea_ai_session_key'), 'sk-updated-key');
});

test('legacy localStorage apiKey is never returned, stripped, and clearPersistedSecrets removes secrets', () => {
  resetStorage();
  localStorage.setItem('ea_ai_config', JSON.stringify({
    provider: 'openai',
    apiKey: 'legacy-leaked-key',
    customEndpoint: 'https://custom.openai.com/v1'
  }));

  const config = getAiConfig();
  assert.strictEqual(config.apiKey, '');
  assert.strictEqual(config.provider, 'openai');
  const persisted = JSON.parse(localStorage.getItem('ea_ai_config'));
  assert.strictEqual(Object.prototype.hasOwnProperty.call(persisted, 'apiKey'), false);
  assert.strictEqual(localStorage.getItem('ea_ai_config').includes('legacy-leaked-key'), false);
  assert.strictEqual(sessionStorage.getItem('ea_ai_session_key'), null);

  // Session key removal plus a legacy key reappearing in localStorage.
  saveAiConfig({ apiKey: 'session-secret' });
  localStorage.setItem('ea_ai_config', JSON.stringify({
    provider: 'openai',
    apiKey: 'legacy-again',
    customEndpoint: 'https://custom.openai.com/v1'
  }));
  assert.strictEqual(clearPersistedSecrets(), true);
  assert.strictEqual(sessionStorage.getItem('ea_ai_session_key'), null);
  assert.strictEqual(localStorage.getItem('ea_ai_config').includes('legacy-again'), false);
  assert.strictEqual(removeStoredKey(), false);
});

test('validateAiConfig validates configuration correctly across providers', () => {
  // Gemini
  assert.strictEqual(validateAiConfig({ provider: 'gemini', apiKey: '' }), false);
  assert.strictEqual(validateAiConfig({ provider: 'gemini', apiKey: '   ' }), false);
  assert.strictEqual(validateAiConfig({ provider: 'gemini', apiKey: 'key123' }), true);

  // OpenAI
  assert.strictEqual(validateAiConfig({ provider: 'openai', apiKey: '' }), false);
  assert.strictEqual(validateAiConfig({ provider: 'openai', apiKey: 'sk-123' }), true);

  // Anthropic
  assert.strictEqual(validateAiConfig({ provider: 'anthropic', apiKey: '' }), false);
  assert.strictEqual(validateAiConfig({ provider: 'anthropic', apiKey: 'ant-123' }), true);

  // OpenCode (allows apiKey OR customEndpoint)
  assert.strictEqual(validateAiConfig({ provider: 'opencode', apiKey: '', customEndpoint: '' }), false);
  assert.strictEqual(validateAiConfig({ provider: 'opencode', apiKey: 'key123', customEndpoint: '' }), true);
  assert.strictEqual(validateAiConfig({ provider: 'opencode', apiKey: '', customEndpoint: 'http://localhost:8080' }), true);

  // Ollama (keyless local provider)
  assert.strictEqual(validateAiConfig({ provider: 'ollama' }), true);
  assert.strictEqual(validateAiConfig({ provider: 'ollama', apiKey: '', customEndpoint: '' }), true);
  assert.strictEqual(validateAiConfig({ provider: 'ollama', apiKey: '', customEndpoint: 'http://localhost:11434' }), true);
  assert.strictEqual(validateAiConfig({ provider: 'ollama', apiKey: '', customEndpoint: 'localhost:11434' }), true);
  assert.strictEqual(validateAiConfig({ provider: 'ollama', timeoutMs: 5000 }), true);
  assert.strictEqual(validateAiConfig({ provider: 'ollama', timeoutMs: -5 }), false);
});

test('endpoint normalization preserves cloud HTTPS default and allows localhost HTTP for ollama', () => {
  assert.strictEqual(normalizeEndpoint('custom.openai.com/v1', 'openai'), 'https://custom.openai.com/v1');
  assert.strictEqual(normalizeEndpoint('https://custom.openai.com/v1/', 'openai'), 'https://custom.openai.com/v1');
  assert.strictEqual(normalizeEndpoint('http://localhost:8080', 'opencode'), 'http://localhost:8080');
  assert.strictEqual(normalizeEndpoint('localhost:11434', 'ollama'), 'http://localhost:11434');
  assert.strictEqual(normalizeEndpoint('http://127.0.0.1:11434', 'ollama'), 'http://127.0.0.1:11434');
  assert.strictEqual(resolveEndpoint({ provider: 'ollama', customEndpoint: '' }), DEFAULT_OLLAMA_ENDPOINT);

  resetStorage();
  const saved = saveAiConfig({ provider: 'ollama', customEndpoint: 'http://localhost:11434', model: 'llama3.2', timeoutMs: 45000 });
  assert.strictEqual(saved.customEndpoint, 'http://localhost:11434');
  assert.strictEqual(saved.model, 'llama3.2');
  assert.strictEqual(saved.timeoutMs, 45000);
  assert.strictEqual(getAiConfig().provider, 'ollama');
  assert.strictEqual(getAiConfig().apiKey, '');

  // Default ollama model is applied when left blank.
  const defaults = saveAiConfig({ provider: 'ollama', apiKey: '', customEndpoint: '', model: '' });
  assert.strictEqual(defaults.model, DEFAULT_OLLAMA_MODEL);
  assert.strictEqual(defaults.customEndpoint, '');
  assert.strictEqual(resolveEndpoint(defaults), DEFAULT_OLLAMA_ENDPOINT);
});

test('settings renderer includes local provider, session-only key marker and actions', () => {
  const html = renderAiSettings({
    provider: 'ollama',
    apiKey: 'session-secret',
    customEndpoint: 'http://127.0.0.1:11434',
    model: DEFAULT_OLLAMA_MODEL,
    timeoutMs: DEFAULT_TIMEOUT_MS
  });
  assert(html.includes('Local (Ollama)'));
  assert(html.includes('data-form-ai-config'));
  assert(html.includes('name="ai_provider"'));
  assert(html.includes('name="ai_api_key"'));
  assert(html.includes('type="password"'));
  assert(html.includes('session-only'));
  assert(html.includes('name="ai_custom_endpoint"'));
  assert(html.includes('name="ai_model"'));
  assert(html.includes('name="ai_timeout_ms"'));
  assert(html.includes('Test connection'));
  assert(html.includes('Remove stored API keys'));
  assert(html.includes('data-ai-status'));
  assert(html.includes(DEFAULT_OLLAMA_ENDPOINT));
});

// ==========================================
// 2. cloud-client.js Tests
// ==========================================
console.log('\n--- 2. Testing cloud-client.js ---');

await asyncTest('completeJson throws error when credentials are missing', async () => {
  resetStorage();
  await assert.rejects(
    async () => {
      await completeJson({ prompt: 'test prompt' });
    },
    {
      name: 'Error',
      message: 'Please configure your AI API key in Workspace settings.'
    }
  );
});

await asyncTest('completeJson verifies payload structure & headers for gemini provider', async () => {
  let capturedUrl = '';
  let capturedOptions = {};

  globalThis.fetch = async (url, options) => {
    capturedUrl = url;
    capturedOptions = options;
    return {
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"response": "gemini_ok"}' }] } }]
      })
    };
  };

  const config = { provider: 'gemini', apiKey: 'gemini-secret-key' };
  const res = await completeJson({
    prompt: 'user prompt text',
    systemInstruction: 'sys prompt text',
    config
  });

  assert.deepStrictEqual(res, { response: 'gemini_ok' });
  assert(capturedUrl.includes('generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'));
  assert(capturedUrl.includes('key=gemini-secret-key'));
  assert.strictEqual(capturedOptions.headers['Content-Type'], 'application/json');
  assert(capturedOptions.signal instanceof AbortSignal);

  const body = JSON.parse(capturedOptions.body);
  assert.strictEqual(body.contents[0].parts[0].text, 'sys prompt text\n\nuser prompt text');
  assert.strictEqual(body.generationConfig.responseMimeType, 'application/json');
});

await asyncTest('completeJson verifies payload structure & headers for openai provider', async () => {
  let capturedUrl = '';
  let capturedOptions = {};

  globalThis.fetch = async (url, options) => {
    capturedUrl = url;
    capturedOptions = options;
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"response": "openai_ok"}' } }]
      })
    };
  };

  const config = { provider: 'openai', apiKey: 'openai-secret-key' };
  const res = await completeJson({
    prompt: 'openai user prompt',
    systemInstruction: 'openai sys instruction',
    config
  });

  assert.deepStrictEqual(res, { response: 'openai_ok' });
  assert.strictEqual(capturedUrl, 'https://api.openai.com/v1/chat/completions');
  assert.strictEqual(capturedOptions.headers['Authorization'], 'Bearer openai-secret-key');
  assert.strictEqual(capturedOptions.headers['Content-Type'], 'application/json');

  const body = JSON.parse(capturedOptions.body);
  assert.strictEqual(body.model, 'gpt-4o-mini');
  assert.deepStrictEqual(body.messages, [
    { role: 'system', content: 'openai sys instruction' },
    { role: 'user', content: 'openai user prompt' }
  ]);
  assert.deepStrictEqual(body.response_format, { type: 'json_object' });
});

await asyncTest('completeJson verifies payload structure & headers for opencode provider', async () => {
  let capturedUrl = '';
  let capturedOptions = {};

  globalThis.fetch = async (url, options) => {
    capturedUrl = url;
    capturedOptions = options;
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"response": "opencode_ok"}' } }]
      })
    };
  };

  const config = { provider: 'opencode', apiKey: 'opencode-secret-key', customEndpoint: 'http://localhost:11434/v1/chat/completions' };
  const res = await completeJson({
    prompt: 'opencode prompt',
    config
  });

  assert.deepStrictEqual(res, { response: 'opencode_ok' });
  assert.strictEqual(capturedUrl, 'http://localhost:11434/v1/chat/completions');
  assert.strictEqual(capturedOptions.headers['Authorization'], 'Bearer opencode-secret-key');

  const body = JSON.parse(capturedOptions.body);
  assert.strictEqual(body.model, 'default');
});

await asyncTest('completeJson verifies payload structure & headers for anthropic provider', async () => {
  let capturedUrl = '';
  let capturedOptions = {};

  globalThis.fetch = async (url, options) => {
    capturedUrl = url;
    capturedOptions = options;
    return {
      ok: true,
      json: async () => ({
        content: [{ text: '{"response": "anthropic_ok"}' }]
      })
    };
  };

  const config = { provider: 'anthropic', apiKey: 'anthropic-secret-key' };
  const res = await completeJson({
    prompt: 'anthropic prompt',
    systemInstruction: 'anthropic sys',
    config
  });

  assert.deepStrictEqual(res, { response: 'anthropic_ok' });
  assert.strictEqual(capturedUrl, 'https://api.anthropic.com/v1/messages');
  assert.strictEqual(capturedOptions.headers['x-api-key'], 'anthropic-secret-key');
  assert.strictEqual(capturedOptions.headers['anthropic-version'], '2023-06-01');
  assert.strictEqual(capturedOptions.headers['anthropic-dangerous-direct-browser-access'], 'true');

  const body = JSON.parse(capturedOptions.body);
  assert.strictEqual(body.model, 'claude-3-5-sonnet-20241022');
  assert.strictEqual(body.system, 'anthropic sys');
  assert.deepStrictEqual(body.messages, [{ role: 'user', content: 'anthropic prompt' }]);
});

await asyncTest('completeJson sends keyless local ollama request with model and no Authorization header', async () => {
  let capturedUrl = '';
  let capturedOptions = {};

  globalThis.fetch = async (url, options) => {
    capturedUrl = url;
    capturedOptions = options;
    return {
      ok: true,
      json: async () => ({
        message: { role: 'assistant', content: '{"actions":[{"type":"task","data":{"title":"Local task"}}]}' }
      })
    };
  };

  const config = {
    provider: 'ollama',
    apiKey: 'cloud-secret-must-not-leak',
    customEndpoint: 'http://localhost:11434',
    model: 'llama3.2',
    timeoutMs: 2000
  };
  const res = await completeJson({
    prompt: 'Create a local task',
    systemInstruction: 'local sys',
    config
  });

  assert.deepStrictEqual(res, { actions: [{ type: 'task', data: { title: 'Local task' } }] });
  assert.strictEqual(capturedUrl, 'http://localhost:11434/api/chat');
  assert.strictEqual(capturedOptions.method, 'POST');
  assert.strictEqual(capturedOptions.headers['Content-Type'], 'application/json');
  assert.strictEqual(capturedOptions.headers['Authorization'], undefined);
  assert.strictEqual(Object.keys(capturedOptions.headers).some(key => /auth|key/i.test(key)), false);
  assert.strictEqual(capturedOptions.body.includes('cloud-secret-must-not-leak'), false);

  const body = JSON.parse(capturedOptions.body);
  assert.strictEqual(body.model, 'llama3.2');
  assert.strictEqual(body.stream, false);
  assert.strictEqual(body.format, 'json');
  assert.deepStrictEqual(body.messages, [
    { role: 'system', content: 'local sys' },
    { role: 'user', content: 'Create a local task' }
  ]);
  assert(capturedOptions.signal instanceof AbortSignal);
});

await asyncTest('completeJson uses default local endpoint and model for ollama without apiKey', async () => {
  let capturedUrl = '';
  let capturedOptions = {};

  globalThis.fetch = async (url, options) => {
    capturedUrl = url;
    capturedOptions = options;
    return {
      ok: true,
      json: async () => ({ message: { content: '{"ok":true}' } })
    };
  };

  const res = await completeJson({
    prompt: 'ping',
    config: { provider: 'ollama' }
  });

  assert.deepStrictEqual(res, { ok: true });
  assert.strictEqual(capturedUrl, `${DEFAULT_OLLAMA_ENDPOINT}/api/chat`);
  const body = JSON.parse(capturedOptions.body);
  assert.strictEqual(body.model, DEFAULT_OLLAMA_MODEL);
  assert.strictEqual(capturedOptions.headers['Authorization'], undefined);
});

await asyncTest('ollama failure does not fall back to a cloud provider', async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    throw new TypeError('Failed to fetch');
  };

  await assert.rejects(
    async () => {
      await completeJson({
        prompt: 'ping',
        config: { provider: 'ollama', apiKey: 'should-not-be-used', timeoutMs: 1000 }
      });
    },
    (err) => {
      assert(err.message.includes('Could not reach local Ollama'));
      assert(err.message.includes(DEFAULT_OLLAMA_ENDPOINT));
      assert.strictEqual(err.code, 'OLLAMA_CONNECTION_ERROR');
      return true;
    }
  );
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, `${DEFAULT_OLLAMA_ENDPOINT}/api/chat`);
  assert.strictEqual(calls.some(call => call.url.includes('googleapis') || call.url.includes('openai')), false);
});

await asyncTest('ollama HTTP error does not fall back to another provider', async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: false,
      status: 404,
      statusText: 'Not Found',
      text: async () => 'model "llama3.2" not found'
    };
  };

  await assert.rejects(
    async () => {
      await completeJson({
        prompt: 'ping',
        config: { provider: 'ollama', model: 'llama3.2', timeoutMs: 1000 }
      });
    },
    (err) => {
      assert(err.message.includes('Ollama API error (404)'));
      assert.strictEqual(err.code, 'OLLAMA_HTTP_ERROR');
      return true;
    }
  );
  assert.strictEqual(calls.length, 1);
  assert(calls[0].url.startsWith(DEFAULT_OLLAMA_ENDPOINT));
});

await asyncTest('completeJson times out local requests', async () => {
  let sawSignal = null;
  globalThis.fetch = async (url, options) => {
    sawSignal = options.signal;
    return new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };

  const started = Date.now();
  await assert.rejects(
    async () => {
      await completeJson({
        prompt: 'slow request',
        config: { provider: 'ollama', timeoutMs: 25 }
      });
    },
    (err) => {
      assert.strictEqual(err.name, 'TimeoutError');
      assert.strictEqual(err.code, 'AI_TIMEOUT');
      assert(err.message.includes('timed out after 25 ms'));
      return true;
    }
  );
  assert(Date.now() - started < 1000);
  assert.strictEqual(sawSignal.aborted, true);
});

await asyncTest('completeJson supports external AbortSignal cancellation', async () => {
  const controller = new AbortController();
  globalThis.fetch = async (url, options) => {
    return new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };

  const promise = completeJson({
    prompt: 'cancel me',
    config: { provider: 'ollama', timeoutMs: 5000 },
    signal: controller.signal
  });
  setTimeout(() => controller.abort(), 10);

  await assert.rejects(
    async () => promise,
    (err) => {
      assert.strictEqual(err.name, 'AbortError');
      assert.strictEqual(err.code, 'AI_ABORTED');
      assert.strictEqual(err.message, 'AI request cancelled.');
      return true;
    }
  );

  // Pre-aborted signal should reject before issuing a fetch.
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return { ok: true, json: async () => ({}) };
  };
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    async () => completeJson({
      prompt: 'never',
      config: { provider: 'ollama', timeoutMs: 5000 },
      signal: preAborted.signal
    }),
    (err) => err.name === 'AbortError'
  );
  assert.strictEqual(fetchCalls, 0);
});

await asyncTest('checkConnection diagnoses local Ollama tags endpoint with helpful errors', async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: true,
      json: async () => ({
        models: [{ name: 'llama3.2:latest' }, { name: 'nomic-embed-text' }]
      })
    };
  };

  const ok = await checkConnection({
    provider: 'ollama',
    apiKey: 'must-not-be-sent',
    customEndpoint: 'http://127.0.0.1:11434',
    model: 'llama3.2',
    timeoutMs: 1000
  });
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.modelAvailable, true);
  assert.strictEqual(ok.endpoint, 'http://127.0.0.1:11434/api/tags');
  assert.strictEqual(ok.model, 'llama3.2');
  assert(ok.message.includes('Connected to Ollama at http://127.0.0.1:11434'));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, 'http://127.0.0.1:11434/api/tags');
  assert.strictEqual(calls[0].options.method, 'GET');
  assert.strictEqual(calls[0].options.headers['Authorization'], undefined);
  assert.strictEqual(calls[0].options.headers['Accept'], 'application/json');

  // Reachable server but requested model missing.
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ models: [{ name: 'other-model:latest' }] })
  });
  const missing = await checkConnection({ provider: 'ollama', model: 'llama3.2' });
  assert.strictEqual(missing.ok, true);
  assert.strictEqual(missing.modelAvailable, false);
  assert(missing.message.includes('ollama pull llama3.2'));

  // Unreachable server reports a helpful diagnostic instead of throwing.
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  const down = await checkConnection({ provider: 'ollama', timeoutMs: 1000 });
  assert.strictEqual(down.ok, false);
  assert(down.message.includes('Could not reach local Ollama'));
  assert(down.message.includes('ollama serve'));

  // Unsupported provider diagnostic.
  const unsupported = await checkConnection({ provider: 'gemini', apiKey: 'x' });
  assert.strictEqual(unsupported.ok, false);
  assert.strictEqual(unsupported.error, 'unsupported_provider');
});

await asyncTest('checkConnection respects AbortSignal and timeout', async () => {
  globalThis.fetch = async (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    });
  });

  const timedOut = await checkConnection({ provider: 'ollama', timeoutMs: 20 });
  assert.strictEqual(timedOut.ok, false);
  assert.strictEqual(timedOut.timedOut, true);
  assert(timedOut.message.includes('timed out'));

  const controller = new AbortController();
  const promise = checkConnection({ provider: 'ollama', timeoutMs: 5000 }, { signal: controller.signal });
  setTimeout(() => controller.abort(), 5);
  const aborted = await promise;
  assert.strictEqual(aborted.ok, false);
  assert.strictEqual(aborted.aborted, true);
});

await asyncTest('completeJson correctly strips markdown code fences from response', async () => {
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: '```json\n{\n  "cleaned": true\n}\n```' }] } }]
    })
  });

  const res = await completeJson({
    prompt: 'test prompt',
    config: { provider: 'gemini', apiKey: 'test-key' }
  });

  assert.deepStrictEqual(res, { cleaned: true });
});

await asyncTest('completeJson performs single retry on JSON parse error', async () => {
  let callCount = 0;
  const capturedPrompts = [];

  globalThis.fetch = async (url, options) => {
    callCount++;
    const body = JSON.parse(options.body);
    capturedPrompts.push(body.contents[0].parts[0].text);

    if (callCount === 1) {
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: 'NOT VALID JSON RESPONSE' }] } }]
        })
      };
    }

    return {
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"retried": true}' }] } }]
      })
    };
  };

  const res = await completeJson({
    prompt: 'original prompt',
    config: { provider: 'gemini', apiKey: 'test-key' },
    maxRetries: 1
  });

  assert.strictEqual(callCount, 2);
  assert.deepStrictEqual(res, { retried: true });
  assert.strictEqual(capturedPrompts[0], 'original prompt');
  assert(capturedPrompts[1].includes('original prompt'));
  assert(capturedPrompts[1].includes('Your previous response was not valid JSON. Return ONLY valid JSON.'));
});

await asyncTest('completeJson throws if retry also fails to produce valid JSON', async () => {
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: 'STILL INVALID JSON' }] } }]
    })
  });

  await assert.rejects(
    async () => {
      await completeJson({
        prompt: 'original prompt',
        config: { provider: 'gemini', apiKey: 'test-key' },
        maxRetries: 1
      });
    },
    SyntaxError
  );
});

await asyncTest('completeJson retries schema validation failures and returns valid output', async () => {
  let callCount = 0;
  const prompts = [];
  globalThis.fetch = async (url, options) => {
    callCount++;
    const body = JSON.parse(options.body);
    prompts.push(body.messages[1].content);
    if (callCount === 1) {
      return {
        ok: true,
        json: async () => ({ message: { content: JSON.stringify({ actions: [{ type: 'task', data: {} }] }) } })
      };
    }
    return {
      ok: true,
      json: async () => ({ message: { content: JSON.stringify({ actions: [{ type: 'task', data: { title: 'Retried task' } }] }) } })
    };
  };

  const res = await completeJson({
    prompt: 'Create task',
    config: { provider: 'ollama', timeoutMs: 1000 },
    maxRetries: 1,
    validate: validateCommandResponse
  });
  assert.strictEqual(callCount, 2);
  assert.strictEqual(res.actions[0].data.title, 'Retried task');
  assert(prompts[1].includes('did not match the required JSON schema'));
  assert(prompts[1].includes('missing required field "title"'));
});

await asyncTest('schema validation rejects malformed provider output', async () => {
  const malformedCases = [
    [{ actions: 'not-an-array' }, /expected an object with an "actions" array/],
    [{ actions: [{ type: 'bogus', data: {} }] }, /Invalid AI action type/],
    [{ actions: [{ type: 'task', data: 'nope' }] }, /expected an object/],
    [{ actions: [{ type: 'reminder', data: { title: 'No time' } }] }, /missing required field "remind_at"/],
    [{ actions: [{ type: 'task', data: { title: '' } }] }, /missing required field "title"/]
  ];
  for (const [payload, pattern] of malformedCases) {
    assert.throws(() => validateCommandResponse(payload), pattern);
  }
  assert.throws(() => validateGeneratedResponse({ items: 'nope' }), /expected an object with an "items" array/);
  assert.throws(() => validateGeneratedResponse({ items: [null] }), /expected an object/);

  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ message: { content: JSON.stringify({ actions: [{ type: 'unknown', data: {} }] }) } })
  });
  await assert.rejects(
    async () => processCommand('Do something', {
      config: { provider: 'ollama', timeoutMs: 1000 },
      maxRetries: 0
    }),
    /Invalid AI action type/
  );
});

test('validateCommandResponse rejects invalid calendar datetimes and non-string date fields', () => {
  const invalidCases = [
    [{ type: 'task', data: { title: 'Task', due_at: '2026-02-30T09:00' } }, 'due_at'],
    [{ type: 'commitment', data: { title: 'Meeting', starts_at: 'not-a-date' } }, 'starts_at'],
    [{ type: 'reminder', data: { title: 'Reminder', remind_at: '2026-13-01T25:00' } }, 'remind_at'],
    [{ type: 'task', data: { title: 'Task', due_at: '2026-04-31T10:00' } }, 'due_at'],
    [{ type: 'task', data: { title: 'Task', due_at: '2026-01-01T24:00' } }, 'due_at'],
    [{ type: 'task', data: { title: 'Task', due_at: '2026-01-01T12:60' } }, 'due_at'],
    [{ type: 'task', data: { title: 'Task', recurrence_until: '2026-02-30T09:00' } }, 'recurrence_until'],
    [{ type: 'task', data: { title: 'Task', due_at: '2026-01-01' } }, 'due_at'],
    [{ type: 'task', data: { title: 'Task', due_at: 12345 } }, 'due_at'],
    [{ type: 'task', data: { title: 'Task', due_at: null } }, 'due_at'],
    [{ type: 'commitment', data: { title: 'Meeting', starts_at: 20260230 } }, 'starts_at']
  ];

  for (const [action, field] of invalidCases) {
    assert.throws(
      () => validateCommandResponse({ actions: [action] }),
      (err) => {
        assert.strictEqual(err.code, 'INVALID_AI_SCHEMA');
        assert(/invalid/i.test(err.message));
        assert(err.message.includes(field));
        return true;
      }
    );
  }

  // Valid dates, including leap day and optional seconds, must still pass.
  assert.doesNotThrow(() => validateCommandResponse({
    actions: [
      { type: 'task', data: { title: 'Leap day', due_at: '2028-02-29T09:00' } },
      { type: 'task', data: { title: 'With seconds', due_at: '2028-02-29T09:00:30', recurrence_until: '2028-03-01T09:00' } },
      { type: 'task', data: { title: 'Empty optional', due_at: '' } },
      { type: 'commitment', data: { title: 'Meeting', starts_at: '2026-12-31T23:59' } },
      { type: 'reminder', data: { title: 'Reminder', remind_at: '2026-01-01T00:00' } }
    ]
  }));
});

// ==========================================
// 3. generator.js Tests
// ==========================================
console.log('\n--- 3. Testing generator.js ---');
resetStorage();
saveAiConfig({ provider: 'gemini', apiKey: 'test-api-key' });

await asyncTest('generateBulkItems matches schema definitions for all supported types', async () => {
  const supportedTypes = ['tasks', 'commitments', 'contacts', 'notes', 'reminders', 'inbox_items'];
  const capturedSchemas = [];

  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    const text = body.contents[0].parts[0].text;
    capturedSchemas.push(text);
    return {
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ items: [{ sample: 1 }] }) }] } }]
      })
    };
  };

  for (const type of supportedTypes) {
    const items = await generateBulkItems(type, 'Generate sample', 1);
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].sample, 1);
  }

  assert.strictEqual(capturedSchemas.length, 6);
  assert(capturedSchemas[0].includes("priority ('low'|'medium'|'high')"));
  assert(capturedSchemas[1].includes("kind ('meeting'|'other')"));
  assert(capturedSchemas[2].includes('relationship_context'));
  assert(capturedSchemas[3].includes("kind ('general'|'preparation'|'follow_up')"));
  assert(capturedSchemas[4].includes('remind_at'));
  assert(capturedSchemas[5].includes('inbox_items'));
});

await asyncTest('generateBulkItems throws error for unsupported entity types', async () => {
  await assert.rejects(
    async () => {
      await generateBulkItems('unsupported_type', 'prompt', 5);
    },
    {
      name: 'Error',
      message: 'Unsupported entity type: unsupported_type'
    }
  );
});

await asyncTest('generateBulkItems parses candidate items successfully', async () => {
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              items: [
                { title: 'Task 1', priority: 'high' },
                { title: 'Task 2', priority: 'medium' }
              ]
            })
          }]
        }
      }]
    })
  });

  const items = await generateBulkItems('tasks', 'Generate 2 tasks', 2);
  assert.strictEqual(items.length, 2);
  assert.strictEqual(items[0].title, 'Task 1');
  assert.strictEqual(items[1].title, 'Task 2');
});

await asyncTest('generateBulkItems throws error when items array is missing in response', async () => {
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ invalid_key: [] }) }] } }]
    })
  });

  await assert.rejects(
    async () => {
      await generateBulkItems('tasks', 'Generate tasks', 2);
    },
    {
      name: 'Error',
      message: 'Invalid response from AI: expected an object with an "items" array.'
    }
  );
});

// ==========================================
// 4. command-agent.js Tests
// ==========================================
console.log('\n--- 4. Testing command-agent.js ---');
resetStorage();
saveAiConfig({ provider: 'gemini', apiKey: 'test-api-key' });

await asyncTest('processCommand injects date context into system instruction', async () => {
  let capturedSystemText = '';

  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    capturedSystemText = body.contents[0].parts[0].text;
    return {
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                actions: [{ type: 'task', data: { title: 'Test Task' } }]
              })
            }]
          }
        }]
      })
    };
  };

  const actions = await processCommand('Schedule task tomorrow at 9am');
  assert.strictEqual(actions.length, 1);
  assert.strictEqual(actions[0].type, 'task');
  assert.strictEqual(actions[0].data.title, 'Test Task');

  assert(capturedSystemText.includes('The current local time is:'));
  assert(capturedSystemText.includes('Convert all relative dates and times'));
});

await asyncTest('processCommand works with keyless local ollama config', async () => {
  resetStorage();
  saveAiConfig({ provider: 'ollama', apiKey: '', customEndpoint: 'http://localhost:11434', model: 'llama3.2', timeoutMs: 1500 });
  let capturedUrl = '';
  let capturedHeaders = {};
  globalThis.fetch = async (url, options) => {
    capturedUrl = url;
    capturedHeaders = options.headers;
    return {
      ok: true,
      json: async () => ({
        message: {
          role: 'assistant',
          content: JSON.stringify({
            actions: [{ type: 'task', data: { title: 'Local command task' } }]
          })
        }
      })
    };
  };

  const actions = await processCommand('Create local task');
  assert.strictEqual(capturedUrl, 'http://localhost:11434/api/chat');
  assert.strictEqual(capturedHeaders['Authorization'], undefined);
  assert.strictEqual(actions.length, 1);
  assert.strictEqual(actions[0].data.title, 'Local command task');

  resetStorage();
  saveAiConfig({ provider: 'gemini', apiKey: 'test-api-key' });
});

await asyncTest('processCommand throws error on empty command prompt', async () => {
  await assert.rejects(
    async () => {
      await processCommand('   ');
    },
    {
      name: 'Error',
      message: 'Command prompt cannot be empty.'
    }
  );
});

await asyncTest('processCommand parses actions array from AI response', async () => {
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              actions: [
                { type: 'commitment', data: { title: 'Meeting', starts_at: '2026-09-10T10:00' } },
                { type: 'reminder', data: { title: 'Reminder', remind_at: '2026-09-10T09:00' } }
              ]
            })
          }]
        }
      }]
    })
  });

  const actions = await processCommand('Schedule meeting and reminder');
  assert.strictEqual(actions.length, 2);
  assert.strictEqual(actions[0].type, 'commitment');
  assert.strictEqual(actions[1].type, 'reminder');
});

await asyncTest('processCommand throws error when actions array is missing in response', async () => {
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ result: 'ok' }) }] } }]
    })
  });

  await assert.rejects(
    async () => {
      await processCommand('Do something');
    },
    {
      name: 'Error',
      message: 'Invalid response from AI: expected an object with an "actions" array.'
    }
  );
});

await asyncTest('processCommand suppresses duplicate proposals within TTL and supports cache clearing', async () => {
  resetStorage();
  clearDuplicateProposalCache();
  const config = { provider: 'ollama', timeoutMs: 2000 };
  let fetchCalls = 0;
  let queue = [];
  globalThis.fetch = async () => {
    fetchCalls++;
    const actions = queue.shift() || [];
    return {
      ok: true,
      json: async () => ({ message: { content: JSON.stringify({ actions }) } })
    };
  };

  const actionA = { type: 'task', data: { title: 'Email Sam Okafor' } };
  const actionB = { type: 'task', data: { title: 'Send recap' } };
  const actionC = { type: 'reminder', data: { title: 'Follow up', remind_at: '2026-12-16T09:00' } };

  // Same prompt twice back-to-back: both fetches happen, second proposals empty.
  queue = [[actionA], [actionA]];
  const first = await processCommand('Create task to email Sam', { config, maxRetries: 0 });
  const second = await processCommand('  create   TASK to email Sam ', { config, maxRetries: 0 });
  assert.strictEqual(fetchCalls, 2);
  assert.strictEqual(first.length, 1);
  assert.deepStrictEqual(second, []);

  // Explicit clear allows the same proposal again.
  clearDuplicateProposalCache();
  queue = [[actionA]];
  const afterClear = await processCommand('Create task to email Sam', { config, maxRetries: 0 });
  assert.strictEqual(afterClear.length, 1);
  assert.strictEqual(fetchCalls, 3);

  // TTL expiration allows the same proposal again.
  resetProcessCommandCache();
  queue = [[actionA], [actionA]];
  const ttlFirst = await processCommand('TTL prompt', { config, maxRetries: 0, duplicateWindowMs: 25 });
  await new Promise(resolve => setTimeout(resolve, 40));
  const ttlSecond = await processCommand('TTL prompt', { config, maxRetries: 0, duplicateWindowMs: 25 });
  assert.strictEqual(ttlFirst.length, 1);
  assert.strictEqual(ttlSecond.length, 1);

  // Partial duplicate filtering keeps only new actions.
  clearDuplicateProposalCache();
  queue = [[actionA, actionB], [actionA, actionC]];
  const partialFirst = await processCommand('Partial prompt', { config, maxRetries: 0 });
  const partialSecond = await processCommand('Partial prompt', { config, maxRetries: 0 });
  assert.strictEqual(partialFirst.length, 2);
  assert.strictEqual(partialSecond.length, 1);
  assert.strictEqual(partialSecond[0].data.title, 'Follow up');

  // A different prompt with identical actions is not treated as a duplicate.
  clearDuplicateProposalCache();
  queue = [[actionA], [actionA]];
  const otherOne = await processCommand('Prompt one', { config, maxRetries: 0 });
  const otherTwo = await processCommand('Prompt two', { config, maxRetries: 0 });
  assert.strictEqual(otherOne.length, 1);
  assert.strictEqual(otherTwo.length, 1);
});

await asyncTest('showCommandPreviewModal confirm guard prevents rapid double writes', async () => {
  const saveCalls = [];
  const prevCall = db.call;
  const prevDocument = globalThis.document;
  let clickHandler = null;
  let completeCount = 0;
  let modalRemoved = false;

  db.call = async (op, payload) => {
    if (op === 'records.save') saveCalls.push(payload);
    return {};
  };

  const checkbox = { dataset: { index: '0' }, addEventListener() {} };
  const confirmBtn = {
    disabled: false,
    addEventListener(type, fn) {
      if (type === 'click') clickHandler = fn;
    }
  };
  const statusEl = {
    className: '',
    textContent: '',
    classList: { remove() {} }
  };
  const listEl = {
    querySelectorAll(selector) {
      if (selector.includes(':checked')) return [checkbox];
      return [checkbox];
    }
  };
  const modalEl = {
    id: '',
    className: '',
    style: {},
    innerHTML: '',
    setAttribute() {},
    remove() { modalRemoved = true; },
    querySelector(selector) {
      if (selector === '#ai-command-confirm-btn') return confirmBtn;
      if (selector === '#ai-command-modal-status') return statusEl;
      if (selector === '#ai-command-actions-list') return listEl;
      return null;
    },
    querySelectorAll() { return []; }
  };
  globalThis.document = {
    getElementById() { return null; },
    createElement() { return modalEl; },
    body: { appendChild() {} }
  };

  try {
    showCommandPreviewModal([{ type: 'task', data: { title: 'Write once' } }], () => { completeCount++; });
    assert.strictEqual(typeof clickHandler, 'function');
    const first = clickHandler();
    const second = clickHandler();
    await Promise.all([first, second]);
    assert.strictEqual(saveCalls.length, 1);
    assert.strictEqual(completeCount, 1);
    assert.strictEqual(confirmBtn.disabled, true);
    assert.strictEqual(modalRemoved, true);
  } finally {
    db.call = prevCall;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});

console.log(`\n==========================================`);
console.log(`Verification Complete: ${passedTests}/${totalTests} tests passed cleanly.`);
console.log(`==========================================\n`);
