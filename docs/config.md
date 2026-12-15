# Configuration

Executive Assistant has two independent run modes with separate configuration
surfaces: the local FastAPI server and the static browser app
(`poc-browser/`). They do not share a database or read each other's settings.

Copy `deploy/.env.example` to `.env` for local server overrides. `.env` is git ignored;
never commit credentials, API keys, databases, or browser exports.

## Server-only settings

These are read by the local FastAPI app, `run.sh`, or Docker Compose.

| Variable | Default | Used by | Purpose |
|---|---|---|---|
| `EA_DATABASE_URL` | `sqlite:///<repo>/assistant.db` | `backend/db.py` | SQLAlchemy SQLite URL. Relative paths resolve from the process working directory (`run.sh` changes to the project root). Compose overrides this to `sqlite:////data/assistant.db` on the persistent volume. |
| `EA_HOST` | `127.0.0.1` | `run.sh` | Uvicorn bind address for local development. Keep loopback unless you intend to expose the single-user app. |
| `EA_PORT` | `8000` | `run.sh` | Uvicorn port for local development. |

`run.sh` loads `.env` if present and does not override variables already
exported by the caller. Docker Compose loads `.env` via `env_file` (`required:
false`) but always sets `EA_DATABASE_URL` to the container data volume.

## Browser-only settings

The browser workspace does not read `.env` or server environment variables.
Its settings are stored in the browser (`localStorage` for non-secret
preferences, `sessionStorage` for API keys) and the planner defaults live in
`poc-browser/js/planner.js`. The entries in `deploy/.env.example` are documented
reference defaults, not runtime wiring.

| Setting | Default | Where configured | Purpose |
|---|---|---|---|
| AI provider mode | `gemini` | Browser AI settings (`ea_ai_config` in `localStorage`) | `ollama`, `gemini`, `openai`, `opencode`, or `anthropic`. `ollama` is keyless and does not fall back to a cloud provider. |
| AI model | provider default (`llama3.2` for Ollama) | Browser AI settings | Model name override. |
| AI request timeout | `30000` ms | Browser AI settings | Timeout for AI provider requests. |
| API key | empty | Browser session only (`sessionStorage`) | Never persisted to `localStorage`, `.env`, or the server. |
| Planner working hours | `09:00`–`17:00` | `poc-browser/js/planner.js` defaults | Working window used by **Plan my day**. |
| Default task duration | `30` minutes | `poc-browser/js/planner.js` defaults | Duration assumed for tasks without an estimate; marked as assumed in the preview. |

## Secrets and ignored files

`.gitignore` excludes `.env` and `.env.*` local overrides (while keeping
`deploy/.env.example`), credential/key files, SQLite database files and sidecars, and
browser export/backup files. Provider API keys belong in the browser session
only; do not add them to `.env`.
