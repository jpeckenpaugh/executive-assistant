# Executive Assistant

**Local-first personal assistant for tasks, meetings and follow-ups.** Try the
browser workspace with SQLite in WebAssembly or run the FastAPI app locally.

**Live demo:** [https://ea.livive.net/](https://ea.livive.net/)

[![Executive Assistant daily briefing cockpit](demos/latest/gallery/01-daily-briefing-cockpit.png)](https://ea.livive.net/)

[Watch the demo recording](demos/latest/demo.webm) · [More screenshots](demos/latest/gallery/)

## Two ways to run it

| | Hosted browser demo | Local FastAPI app |
|---|---|---|
| Entry point | [ea.livive.net](https://ea.livive.net/) → welcome page → **Open the browser workspace** (`/workspace/`) | `bash install.sh` then `bash run.sh` |
| Backend | Static HTML/JS, SQLite compiled to WebAssembly in a Web Worker, workspace persisted in the browser's Origin Private File System (OPFS) | FastAPI, SQLAlchemy, Jinja2, SQLite (`assistant.db`) |
| Best for | Trying the workspace with no install, no account and no API key | Running a private local server on your machine |
| Docs | [poc-browser/README.md](poc-browser/README.md) | [docs/architecture.md](docs/architecture.md) |

### Hosted browser demo

Open the live demo welcome page and choose **Open the browser workspace**. On
first launch the workspace creates its schema and sample records in your
browser; no FastAPI process is involved. Your records stay in this browser's
OPFS storage and are not uploaded by the app. The **Workspace** page can export
a standard SQLite database, import a validated backup, and reset sample records
while keeping your own. Clearing browser storage clears the workspace, so export
backups.

Use a current Chromium-based browser (Chrome, Edge, or another Chromium build)
with WebAssembly, Web Workers and OPFS support. Dates and reminders use your
device's local timezone. This hosted demo is separate from the local FastAPI
database; they do not share data.

Storing records locally is distinct from cloud inference. Manual editing,
search, inbox processing and backups work entirely offline. If you configure an
AI provider (Gemini, OpenAI, a custom OpenAI-compatible endpoint, or Anthropic),
the prompt and relevant record context you submit are sent to that provider
from your browser; API keys are kept in session-only storage by default.
Nothing is sent to an AI provider unless you trigger an AI action, and no
provider key is required for the demo. The shared INDEX launcher loads on both
the welcome page and `/workspace/` and stays optional; the app renders and works
normally if it is blocked. See
[docs/index-integration.md](docs/index-integration.md) for the INDEX integration
and credential/data mitigations.

### Local FastAPI app

Requirements: Python 3.12 or a compatible newer Python 3 release.

```bash
bash install.sh
bash run.sh
```

Open `http://localhost:8000`. `install.sh` creates a project-local `.venv` and
installs the hash-pinned runtime and test dependencies from
`requirements/requirements.lock` (regenerate/drift-check with `docs/setup.md`). `run.sh`
starts `backend.main:app` with Uvicorn reload enabled for development and loads
optional local overrides from `.env` (see [docs/config.md](docs/config.md)).

A Docker path is also available: `docker compose -f deploy/docker-compose.yml up -d --build` serves the app
on loopback with a persistent `/data` volume; see [docs/setup.md](docs/setup.md)
for build, persistence proof, lock drift, and teardown commands. For the data
model and route contracts see
[docs/architecture.md](docs/architecture.md); for browser workspace boundaries
see [poc-browser/README.md](poc-browser/README.md). Try the
[five-minute tutorial](docs/tutorial.md) with fictional records, or read the
[evaluation methodology and results](docs/evaluation.md).

## Features

- Daily dashboard with priorities, overdue work, upcoming commitments,
  reminders and quick actions.
- Tasks with low/medium/high priority, due dates, postponement, completion and
  daily/weekly/monthly recurrence.
- Meetings and other commitments with cancellation, completion, advisory
  overlap warnings, and preparation/follow-up notes.
- Contacts and relationship tracking, plus unified case-insensitive search with
  record-type filtering.
- Quick-capture inbox with atomic processing into tasks, notes or reminders, or
  non-destructive dismissal.
- In-app reminders with acknowledge, snooze and dismiss actions, surfaced on the
  related task or commitment detail pages.
- Resettable sample data that preserves user-created records.
- Browser workspace backup (SQLite export/import) and optional AI-assisted
  command preview, bulk generation and provider settings — including a keyless
  local Ollama mode (session-only keys, no silent cloud fallback).
- Deterministic offline **Plan my day** action that ranks open tasks, fits them
  around existing commitments within working hours, explains every placement
  and assumed duration, and applies focus blocks idempotently after review.

## Tests and verification

| Suite | Command | What it covers |
|---|---|---|
| Backend (pytest, Python 3.12) | `.venv/bin/python -m pytest tests/backend -q` | FastAPI routes and shared rules with isolated temp databases: seeding, sample reset, recurrence, overlap warnings, reminder detail visibility, 422 handling, contact guards, atomic inbox processing |
| Node unit suites | `node poc-browser/tests/run.mjs` | AI provider/config/schema/security behavior with deterministic mocked responses, plus the pure planner (worked example, priority regression, DST, missing durations, full day) |
| Browser (Playwright, Chromium) | `npm ci --prefix tests/browser && tests/browser/node_modules/.bin/playwright test --config tests/browser/playwright.config.mjs` | Packaged `_site` artifact served on loopback: first launch/reload, reset, recurrence/overlap, reminders, export/import, AI preview cancel/confirm/double-confirm, provider failure, planner UI, INDEX-blocked welcome page, mobile viewport |
| Offline evaluation | `node evaluation/run.mjs` (add `--strict` to fail on gaps) | 46-case synthetic set with explicit metrics, persistent/priority-only baseline comparison and unmeasured live-model metrics kept separate |

The single workflow `.github/workflows/ci-cd.yml` runs lock drift, backend
pytest, Node unit suites, packaged-artifact Playwright tests and a Docker
persistence smoke test on pull requests and pushes to `main`. On pushes to
`main` and manual dispatches it then packages and deploys Pages only after all
verification jobs pass; Pages write permission is scoped to the deploy job only. Browser tests use
deterministic route mocks and never require a provider key, paid inference or
live external APIs. See [docs/verification.md](docs/verification.md) for the
regression coverage mapping and local results, and
[docs/evidence.md](docs/evidence.md) for the before/after evidence table and
plainly marked pending items (live Actions run link, deployed demo recheck,
real Ollama run, Atlas rescan). Check GitHub Actions for the latest CI run.

## Index / mapping

- [docs/index-integration.md](docs/index-integration.md) — shared INDEX loader
  on the welcome and workspace pages and how workspace data/keys are protected.
- [docs/discovery-handoff.md](docs/discovery-handoff.md) — baseline metrics and
  pending GitHub About/homepage/topic settings.
- [docs/evidence.md](docs/evidence.md) — before/after table covering every
  Atlas criticism and pending experiment steps.

## Project structure

```text
poc-browser/               static browser demo (welcome page + workspace app)
backend/                   FastAPI app, models, services, routers, templates
tests/backend/             backend regression tests (pytest)
poc-browser/tests/         browser-side Node tests (planner + AI layer)
tests/browser/             Playwright browser tests against packaged _site
evaluation/                versioned synthetic evaluation set and offline runner
docs/                      architecture, setup, config, verification, tutorial,
                           evaluation, evidence, discovery/index notes
demos/                     screenshots and demo recording
requirements/requirements.txt           exact direct Python pins
requirements/requirements-dev.txt       test pins and lock tool pin
requirements/requirements.lock          hash-pinned universal runtime + test lock
deploy/Dockerfile / compose       non-root container on loopback with persistent volume
install.sh / run.sh        environment and startup scripts
```

## License

MIT. See [LICENSE](LICENSE).
