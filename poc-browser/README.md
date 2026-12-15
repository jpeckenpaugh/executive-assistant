# Executive Assistant browser workspace POC

This is an isolated static-browser proof of concept. It replaces the FastAPI/
SQLAlchemy runtime with SQLite running in a Web Worker through `sql.js`, and
persists the workspace in the browser's Origin Private File System (OPFS).
The original `backend/` application is unchanged.

## Run

```sh
python3 poc-browser/serve.py --port 8012
```

Open <http://127.0.0.1:8012> in a current Chromium-based browser. No FastAPI
process is needed. `localhost` is an OPFS-compatible secure context. `serve.py`
binds to loopback (`127.0.0.1`) only.

## Boundaries

- The worker serializes reads and writes. A successful mutation is reported
  only after its SQLite snapshot has been written and closed in OPFS.
- First launch creates the current Executive Assistant schema and sample data
  in the browser. The server's `assistant.db` is not read or changed. Reset
  replaces sample records while retaining user-created records.
- Export creates a standard SQLite database. Import validates the expected
  POC schema, revision, SQLite integrity, and foreign keys before replacing
  the active workspace.
- This is a single-browser, single-tab POC. Browser storage can be cleared;
  use Export as a backup. Authentication, sync, notifications, migrations,
  and native SQLite OPFS VFS are outside scope.

## AI providers and local inference

The workspace supports these explicit provider modes (`provider` values):

| Provider id | Label | Default model | Endpoint behavior |
|---|---|---|---|
| `gemini` | Google Gemini 2.5 Flash | `gemini-2.5-flash` | Fixed Google API URL; API key required |
| `openai` | OpenAI GPT-4o | `gpt-4o-mini` | Defaults to `https://api.openai.com/v1/chat/completions`; API key required |
| `opencode` | OpenCode Zen / Custom Proxy | `default` | Custom endpoint or default URL; API key or endpoint required |
| `anthropic` | Anthropic Claude | `claude-3-5-sonnet-20241022` | Defaults to `https://api.anthropic.com/v1/messages`; API key required |
| `ollama` | Local (Ollama) | `llama3.2` | Defaults to `http://127.0.0.1:11434`; keyless |

All providers share the existing preview/confirm workflow (`command-agent.js`)
and bulk-generator preview (`generator.js`). Model JSON output is parsed and
schema-validated (`actions` array with known action types and required data
fields) with retries and the configured timeout.

### Local (Ollama) setup

The local provider is a documented, tested **Ollama-compatible** integration
(`POST /api/chat` with `stream: false` and `format: "json"`, diagnostics via
`GET /api/tags`). Ollama is not installed in the environment where these
changes were authored, so the real local model run is **unverified** here; the
automated tests cover the request/response contract using a deterministic
mock fetch only. To try a real model on a machine with Ollama:

```sh
ollama serve
ollama pull llama3.2
python3 poc-browser/serve.py --port 8012
```

Then open <http://127.0.0.1:8012>, go to **Workspace → AI Assistant Settings**,
choose **Local (Ollama)**, keep endpoint `http://127.0.0.1:11434`, model
`llama3.2`, timeout `30000` ms, click **Test connection**, then **Save AI
Settings**. Test connection reports whether Ollama is reachable and whether
the selected model is installed (including the `ollama pull ...` hint when it
is missing).

Local behavior and cautions:

- No API key is needed for Ollama. `validateAiConfig` accepts the local
  provider without one.
- Requests to a local endpoint omit `Authorization` and every other credential
  header, even if a cloud key is still present in session storage. Cloud
  credentials are never sent to `127.0.0.1`/`localhost`.
- An Ollama failure (connection refused, HTTP error, timeout, invalid JSON)
  surfaces an error and **never silently falls back** to a cloud provider.
- Local Ollama uses plain HTTP on loopback. Endpoint normalization preserves
  `http://localhost:...` / `http://127.0.0.1:...` for `ollama` and also
  accepts scheme-less `localhost:11434` as `http://...`. Cloud endpoints keep
  the existing HTTPS normalization.
- The browser makes a cross-origin request from the workspace origin
  (`http://127.0.0.1:8012`) to Ollama (`http://127.0.0.1:11434`). Ollama's
  allowed-origin policy varies by version; if the browser blocks the request
  or `Test connection` reports a fetch/CORS error, allow only the exact
  workspace origin (for example `OLLAMA_ORIGINS=http://127.0.0.1:8012` in the
  Ollama process environment). Do **not** expose Ollama on a public interface
  or recommend a wildcard `OLLAMA_ORIGINS=*`. Keep Ollama bound to loopback
  (its default `127.0.0.1:11434`).
- A hosted HTTPS demo (for example a Pages URL) cannot be relied on to reach
  every visitor's local runtime: mixed-content, private-network-access and
  CORS policies differ by browser and network, and the local server is not on
  the visitor's machine from the site's point of view. Use the localhost
  launch above for local inference; the hosted demo remains usable for manual
  records and for cloud providers configured by the visitor.

### Credentials and privacy

- **API keys/session secrets are stored in `sessionStorage` only** (key
  `ea_ai_session_key`). They are cleared when the tab/browser session ends and
  are never written to `localStorage`.
- **Non-secret preferences** (`provider`, `model`, `customEndpoint`,
  `timeoutMs`) are stored in `localStorage` under `ea_ai_config`. That record
  no longer contains `apiKey`.
- Older builds persisted `apiKey` inside `localStorage` `ea_ai_config`.
  `getAiConfig()` never returns such a legacy key: on read it strips the field
  from `localStorage` and does not copy it into session storage. The workspace
  settings form has **Remove stored API keys**, backed by exported
  `clearPersistedSecrets()` / `removeStoredKey()`, which removes the
  sessionStorage key and scrubs any legacy `apiKey` from localStorage.
- Prompts, and any workspace content the user includes in a command or
  generator prompt, are sent only to the selected provider endpoint. Local
  Ollama requests carry no credentials. There is no telemetry or fallback
  provider.
- The settings form labels the API key field as `session-only`. Keep keys out
  of screenshots, logs, exports, committed fixtures and test output. Tests use
  placeholder keys and mocked `fetch`; no live provider is called.

### Deterministic vs mocked vs real model

- Deterministic local features (workspace CRUD, sample reset, import/export,
  and any deterministic planner implemented separately) do not call an AI
  provider.
- `node poc-browser/tests/test_ai.mjs` uses deterministic mocked `fetch`
  responses to verify payloads, headers, timeout/abort, diagnostics, schema
  validation and privacy behavior. It is **not** a model-quality measurement.
- A real Gemini/OpenAI/OpenCode/Anthropic/Ollama run is a separate optional
  manual smoke test. This repository's automated run does not call a real
  model. For local Ollama, record the runtime, model version (`ollama --version`
  / `ollama list`) and sanitized output when performing that manual test; the
  local run is unverified until then.

### INDEX and workspace isolation

If INDEX is added to the public demo, follow the shared-loader guidance in
`docs/advice.md` rather than injecting a remote script into the workspace page or
the local FastAPI app by default. Prefer a separate-origin/sandboxed welcome or
launch page that has no access to the workspace origin, and never forward
records, prompts, API keys or exports to INDEX. The workspace's AI settings
live in this origin's storage; keep untrusted remote scripts out of pages that
can read the form or session key.

### Workspace settings integration contract (`js/ai/settings.js`)

`app.js` is owned by another workstream, so wire the form there with:

```js
import { renderAiSettings, initAiSettings } from './ai/settings.js';

// inside workspacePage(), where root.innerHTML is assigned:
// replace the old inline AI <form data-form-ai-config> block with:
<section class="page-card mt-4">
  <h2 class="h5 mb-3">AI Assistant Settings</h2>
  ${renderAiSettings(aiConfig)}
</section>

// after root.innerHTML = ...:
let cleanupAiSettings = null;
// (call cleanupAiSettings?.() before re-rendering/replacing the workspace page)
cleanupAiSettings = initAiSettings(root.querySelector('[data-ai-settings]'));
```

API contract:

- `renderAiSettings(config = getAiConfig()) -> string` (alias `render`)
  returns a `[data-ai-settings]` container containing a
  `<form data-form-ai-config>` with fields named `ai_provider`,
  `ai_api_key`, `ai_custom_endpoint`, `ai_model`, `ai_timeout_ms`, a submit
  **Save AI Settings** button, a `[data-ai-settings-action="test-connection"]`
  button, a `[data-ai-settings-action="clear-keys"]` button, and a
  `[data-ai-status]` status element. The API key field is type `password`,
  marked `session-only`, and `data-session-only="true"`.
- `initAiSettings(root, options = {}) -> cleanupFn | null` (alias
  `bindAiSettings`) accepts a DOM element or selector string for the container
  (or form), binds submit (save via `saveAiConfig`), Test connection (via
  `checkConnection`, aborting a previous in-flight test), and Remove stored
  API keys (via `clearPersistedSecrets`). It stops propagation so the old
  document-level `[data-form-ai-config]` handler does not also save partial
  fields; remove that legacy branch from `app.js` when wiring this in.
  Optional callbacks: `onSaved(savedConfig)`, `onConnectionTested(result)`,
  `onCleared()`. The returned function aborts active diagnostics and removes
  listeners.
- `config.js` exports `getAiConfig`, `saveAiConfig`, `validateAiConfig`,
  `clearPersistedSecrets`, `removeStoredKey`, `normalizeEndpoint`,
  `resolveEndpoint`, `effectiveModel`, and defaults
  `DEFAULT_OLLAMA_ENDPOINT` (`http://127.0.0.1:11434`),
  `DEFAULT_OLLAMA_MODEL` (`llama3.2`), `DEFAULT_TIMEOUT_MS` (`30000`),
  `DEFAULT_CONFIG`.
- `cloud-client.js` exports `completeJson({ prompt, systemInstruction, config,
  maxRetries, signal, timeoutMs, validate })` and `checkConnection(config,
  { signal, timeoutMs })`. `checkConnection` returns a structured result
  `{ ok, provider, endpoint, baseUrl, model, models?, modelAvailable?,
  message, ... }` rather than throwing for network/timeout/abort diagnostics.
- `command-agent.js` exports `processCommand(prompt, options)` and
  `validateCommandResponse`; `generator.js` exports `generateBulkItems(type,
  prompt, count, options)` and `validateGeneratedResponse`. `options` accepts
  `config`, `maxRetries`, `signal`, `timeoutMs`.

## Tests

```sh
node poc-browser/tests/test_ai.mjs
```

The AI suite exercises config persistence/privacy, legacy key cleanup, local
Ollama payloads and error behavior, no-fallback guarantees, timeout/abort,
connection diagnostics, schema validation/retries and the settings renderer.

## Implementation notes

The browser UI is intentionally new because the source app is Jinja-rendered,
not an existing SPA. The worker retains the source app's core domain rules:
task recurrence, commitment overlap warnings, guarded contact deletion,
atomic inbox processing, reminder link exclusivity, relationship tables, and
sample reset. The current browser schema revision is
`executive-assistant-browser-poc-v1`.
