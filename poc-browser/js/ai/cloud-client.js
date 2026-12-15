import {
  getAiConfig,
  validateAiConfig,
  normalizeEndpoint,
  resolveEndpoint,
  effectiveModel,
  DEFAULT_OLLAMA_ENDPOINT,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_TIMEOUT_MS
} from './config.js';

function cleanAndParseJson(text) {
  if (typeof text !== 'string') {
    throw new Error('Response text is empty or invalid.');
  }
  let cleaned = text.trim();
  if (!cleaned) {
    throw new Error('Response text is empty or invalid.');
  }
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }
  return JSON.parse(cleaned);
}

function getUrl(customEndpoint, fallback, provider = 'gemini') {
  const normalized = normalizeEndpoint(customEndpoint, provider);
  return normalized || fallback;
}

function resolveTimeoutMs(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.floor(parsed);
}

function makeAbortError() {
  const err = new Error('AI request cancelled.');
  err.name = 'AbortError';
  err.code = 'AI_ABORTED';
  return err;
}

function makeTimeoutError(timeoutMs) {
  const err = new Error(`AI request timed out after ${timeoutMs} ms.`);
  err.name = 'TimeoutError';
  err.code = 'AI_TIMEOUT';
  return err;
}

function isAbortError(err) {
  return err?.name === 'AbortError' || err?.code === 'AI_ABORTED';
}

function isTimeoutError(err) {
  return err?.name === 'TimeoutError' || err?.code === 'AI_TIMEOUT';
}

async function withAbortAndTimeout(task, { signal, timeoutMs }) {
  if (signal?.aborted) {
    throw makeAbortError();
  }

  const controller = new AbortController();
  let timedOut = false;
  let rejectAbort;
  const abortPromise = new Promise((_, reject) => {
    rejectAbort = reject;
  });

  const abortWith = (err) => {
    if (!controller.signal.aborted) {
      try {
        controller.abort(err);
      } catch (e) {
        controller.abort();
      }
    }
    rejectAbort(err);
  };

  const onExternalAbort = () => abortWith(makeAbortError());
  let timer = null;
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      abortWith(makeTimeoutError(timeoutMs));
    }, timeoutMs);
  }
  if (signal) {
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    return await Promise.race([task(controller.signal), abortPromise]);
  } catch (err) {
    if (timedOut) throw makeTimeoutError(timeoutMs);
    if (signal?.aborted) throw makeAbortError();
    if (isAbortError(err) || isTimeoutError(err)) throw err;
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

async function readErrorBody(res) {
  try {
    if (typeof res.text === 'function') {
      return await res.text();
    }
  } catch (e) {
    // Ignore body read failures.
  }
  return '';
}

async function postJson(url, { headers, body, providerLabel, signal, timeoutMs }) {
  return withAbortAndTimeout(async (fetchSignal) => {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: fetchSignal
    });
    if (!res.ok) {
      const errText = await readErrorBody(res);
      throw new Error(`${providerLabel} API error (${res.status}): ${errText || res.statusText || 'request failed'}`);
    }
    return res.json();
  }, { signal, timeoutMs });
}

async function requestOllama({ aiConfig, prompt, systemInstruction, signal, timeoutMs }) {
  const baseUrl = resolveEndpoint({ ...aiConfig, provider: 'ollama' }) || DEFAULT_OLLAMA_ENDPOINT;
  const endpoint = `${baseUrl}/api/chat`;
  const model = effectiveModel('ollama', aiConfig.model) || DEFAULT_OLLAMA_MODEL;

  const payload = {
    model,
    messages: [
      { role: 'system', content: systemInstruction || 'You return valid JSON.' },
      { role: 'user', content: prompt }
    ],
    stream: false,
    format: 'json'
  };

  let data;
  try {
    data = await withAbortAndTimeout(async (fetchSignal) => {
      // Deliberately omit Authorization and any other credential header: local
      // Ollama needs no key and must never receive cloud credentials.
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: fetchSignal
      });
      if (!res.ok) {
        const errText = await readErrorBody(res);
        const err = new Error(`Ollama API error (${res.status}): ${errText || res.statusText || 'request failed'}`);
        err.code = 'OLLAMA_HTTP_ERROR';
        err.status = res.status;
        throw err;
      }
      return res.json();
    }, { signal, timeoutMs });
  } catch (err) {
    if (isAbortError(err) || isTimeoutError(err)) throw err;
    if (err?.code === 'OLLAMA_HTTP_ERROR') throw err;
    if (err instanceof SyntaxError) throw err;
    const detail = err?.message || String(err);
    const wrapped = new Error(
      `Could not reach local Ollama at ${baseUrl}. Ensure Ollama is running (\`ollama serve\`) and the model "${model}" is pulled (\`ollama pull ${model}\`). Check browser/CORS access for this origin. Detail: ${detail}`
    );
    wrapped.code = 'OLLAMA_CONNECTION_ERROR';
    wrapped.cause = err;
    throw wrapped;
  }

  const content = data?.message?.content ?? data?.response ?? '';
  if (typeof content !== 'string') {
    throw new Error('Response text is empty or invalid.');
  }
  return content;
}

async function requestProviderText({ provider, aiConfig, prompt, systemInstruction, signal, timeoutMs }) {
  if (provider === 'ollama') {
    return requestOllama({ aiConfig, prompt, systemInstruction, signal, timeoutMs });
  }

  if (provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(aiConfig.model || 'gemini-2.5-flash')}:generateContent?key=${aiConfig.apiKey}`;
    const fullPrompt = systemInstruction ? `${systemInstruction}\n\n${prompt}` : prompt;
    const data = await postJson(url, {
      headers: { 'Content-Type': 'application/json' },
      body: {
        contents: [{ parts: [{ text: fullPrompt }] }],
        generationConfig: { responseMimeType: 'application/json' }
      },
      providerLabel: 'Gemini',
      signal,
      timeoutMs
    });
    return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  if (provider === 'openai') {
    const url = getUrl(aiConfig.customEndpoint, 'https://api.openai.com/v1/chat/completions', provider);
    const data = await postJson(url, {
      headers: {
        'Authorization': 'Bearer ' + aiConfig.apiKey,
        'Content-Type': 'application/json'
      },
      body: {
        model: aiConfig.model || 'gpt-4o-mini',
        messages: [
          { role: 'system', content: systemInstruction || 'You return valid JSON.' },
          { role: 'user', content: prompt }
        ],
        response_format: { type: 'json_object' }
      },
      providerLabel: 'OpenAI',
      signal,
      timeoutMs
    });
    return data.choices?.[0]?.message?.content || '';
  }

  if (provider === 'opencode') {
    const url = getUrl(aiConfig.customEndpoint, 'https://api.openai.com/v1/chat/completions', provider);
    const headers = { 'Content-Type': 'application/json' };
    if (aiConfig.apiKey) headers['Authorization'] = 'Bearer ' + aiConfig.apiKey;
    const data = await postJson(url, {
      headers,
      body: {
        model: aiConfig.model || 'default',
        messages: [
          { role: 'system', content: systemInstruction || 'You return valid JSON.' },
          { role: 'user', content: prompt }
        ],
        response_format: { type: 'json_object' }
      },
      providerLabel: 'OpenCode',
      signal,
      timeoutMs
    });
    return data.choices?.[0]?.message?.content || '';
  }

  if (provider === 'anthropic') {
    const url = getUrl(aiConfig.customEndpoint, 'https://api.anthropic.com/v1/messages', provider);
    const data = await postJson(url, {
      headers: {
        'x-api-key': aiConfig.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
        'Content-Type': 'application/json'
      },
      body: {
        model: aiConfig.model || 'claude-3-5-sonnet-20241022',
        max_tokens: 1000,
        system: systemInstruction || 'You return valid JSON.',
        messages: [{ role: 'user', content: prompt }]
      },
      providerLabel: 'Anthropic',
      signal,
      timeoutMs
    });
    return data.content?.[0]?.text || '';
  }

  throw new Error(`Unsupported AI provider: ${provider}`);
}

export async function completeJson({ prompt, systemInstruction, config, maxRetries = 1, signal, timeoutMs, validate } = {}) {
  const aiConfig = config || getAiConfig();
  if (!validateAiConfig(aiConfig)) {
    throw new Error('Please configure your AI API key in Workspace settings.');
  }

  const provider = (aiConfig.provider || 'gemini').toLowerCase();
  const effectiveTimeoutMs = resolveTimeoutMs(timeoutMs !== undefined ? timeoutMs : aiConfig.timeoutMs);
  let attempts = 0;
  let currentPrompt = prompt;

  while (attempts <= maxRetries) {
    try {
      const rawText = await requestProviderText({
        provider,
        aiConfig,
        prompt: currentPrompt,
        systemInstruction,
        signal,
        timeoutMs: effectiveTimeoutMs
      });
      const parsed = cleanAndParseJson(rawText);
      if (typeof validate === 'function') {
        validate(parsed);
      }
      return parsed;
    } catch (err) {
      if (isAbortError(err) || isTimeoutError(err)) {
        throw err;
      }
      const isJsonParseError = err instanceof SyntaxError || err?.message?.includes('JSON') || err?.message?.includes('Response text is empty');
      const isSchemaError = err?.code === 'INVALID_AI_SCHEMA';
      if ((isJsonParseError || isSchemaError) && attempts < maxRetries) {
        attempts++;
        if (isSchemaError) {
          currentPrompt = `${prompt}\n\nYour previous response did not match the required JSON schema: ${err.message} Return ONLY valid JSON matching the schema.`;
        } else {
          currentPrompt = `${prompt}\n\nYour previous response was not valid JSON. Return ONLY valid JSON.`;
        }
        continue;
      }
      throw err;
    }
  }
}

export async function checkConnection(config, { signal, timeoutMs } = {}) {
  const aiConfig = config || getAiConfig();
  const provider = String(aiConfig.provider || 'gemini').toLowerCase();

  if (provider !== 'ollama') {
    return {
      ok: false,
      provider,
      error: 'unsupported_provider',
      message: 'Connection testing is currently available for the Local (Ollama) provider only.'
    };
  }

  const baseUrl = resolveEndpoint({ ...aiConfig, provider: 'ollama' }) || DEFAULT_OLLAMA_ENDPOINT;
  const endpoint = `${baseUrl}/api/tags`;
  const model = effectiveModel('ollama', aiConfig.model) || DEFAULT_OLLAMA_MODEL;
  const effectiveTimeoutMs = resolveTimeoutMs(timeoutMs !== undefined ? timeoutMs : aiConfig.timeoutMs);

  try {
    const data = await withAbortAndTimeout(async (fetchSignal) => {
      const res = await fetch(endpoint, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: fetchSignal
      });
      if (!res.ok) {
        const errText = await readErrorBody(res);
        const err = new Error(errText || res.statusText || 'request failed');
        err.code = 'OLLAMA_HTTP_ERROR';
        err.status = res.status;
        throw err;
      }
      return res.json();
    }, { signal, timeoutMs: effectiveTimeoutMs });

    if (!data || typeof data !== 'object' || !Array.isArray(data.models)) {
      return {
        ok: false,
        provider: 'ollama',
        endpoint,
        baseUrl,
        model,
        error: 'invalid_response',
        message: `Ollama responded at ${baseUrl}, but /api/tags did not return a models list.`
      };
    }

    const models = data.models
      .map(item => (typeof item === 'string' ? item : (item?.name || item?.model || '')))
      .filter(Boolean);
    const modelAvailable = models.some(name => name === model || name.split(':')[0] === model);
    let message;
    if (modelAvailable) {
      message = `Connected to Ollama at ${baseUrl}. Model "${model}" is available.`;
    } else if (models.length === 0) {
      message = `Connected to Ollama at ${baseUrl}, but no models are installed. Run: ollama pull ${model}`;
    } else {
      message = `Connected to Ollama at ${baseUrl}, but model "${model}" was not found. Installed: ${models.join(', ')}. Run: ollama pull ${model}`;
    }
    return {
      ok: true,
      provider: 'ollama',
      endpoint,
      baseUrl,
      model,
      models,
      modelAvailable,
      message
    };
  } catch (err) {
    if (isAbortError(err)) {
      return {
        ok: false,
        aborted: true,
        provider: 'ollama',
        endpoint,
        baseUrl,
        model,
        error: err.message,
        message: 'Connection test cancelled.'
      };
    }
    if (isTimeoutError(err)) {
      return {
        ok: false,
        timedOut: true,
        provider: 'ollama',
        endpoint,
        baseUrl,
        model,
        error: err.message,
        message: `Connection test timed out after ${effectiveTimeoutMs} ms. Ensure Ollama is running at ${baseUrl}.`
      };
    }
    if (err?.code === 'OLLAMA_HTTP_ERROR') {
      return {
        ok: false,
        provider: 'ollama',
        endpoint,
        baseUrl,
        model,
        status: err.status,
        error: err.message,
        message: `Ollama at ${baseUrl} responded with HTTP ${err.status}: ${err.message}`
      };
    }
    return {
      ok: false,
      provider: 'ollama',
      endpoint,
      baseUrl,
      model,
      error: err?.message || String(err),
      message: `Could not reach local Ollama at ${baseUrl}. Start it with \`ollama serve\`, pull "${model}" with \`ollama pull ${model}\`, and confirm the runtime allows this browser origin. Detail: ${err?.message || err}`
    };
  }
}
