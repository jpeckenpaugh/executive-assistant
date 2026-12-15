# Verification, CI and deployment gating

This document describes what runs in CI, how to reproduce every check locally,
how the minimum regression table in `docs/advice.md` maps to tests, and what is
still pending until the changes are pushed to GitHub.

## Workflow structure

Single workflow file: `.github/workflows/ci-cd.yml`.

| Trigger | Permissions | What runs |
|---|---|---|
| `pull_request` | top-level `contents: read` only | Five independent verification jobs: `lock-drift`, `backend`, `node-unit`, `browser`, `docker`. No deploy jobs run. |
| `push` to `main` | top-level `contents: read`; `pages: write` and `id-token: write` only on the `deploy` job | All five verification jobs, then `build` (packages `_site` and uploads the Pages artifact) and `deploy` (`needs: build`). Deployment is gated on all verification jobs passing for the same commit. |
| `workflow_dispatch` | same as push to `main` | Same full verified build-and-deploy path. |

1. **`lock-drift`** — Python 3.12; runs `./scripts/check_lock.sh`.
2. **`backend`** — Python 3.12; installs `requirements/requirements.lock` with
   `pip install --require-hashes -r requirements/requirements.lock`; runs
   `python -m pytest tests/backend -q --junitxml=backend-test-results.xml` and
   parses the JUnit XML with a guard that fails on zero tests, failures/errors,
   or if every test was skipped. (pytest itself also exits 5 on empty
   discovery.) On failure the pytest log is uploaded as an artifact.
3. **`node-unit`** — Node 22; runs `node tests/ci/run_node_suites.mjs`, a
   wrapper around `poc-browser/tests/run.mjs` that exits non-zero on runner
   failure and verifies both the AI suite (`Verification Complete: N/N`) and
   planner suite (`Planner Verification Complete: N/N`) summaries are present,
   have N > 0, and N passed equals N total.
4. **`browser`** — Node 22; `npm ci --prefix tests/browser` from `tests/browser/package-lock.json` (Playwright
   pinned to `1.66.0`), `tests/browser/node_modules/.bin/playwright install --with-deps chromium`,
   `./scripts/package_pages.sh _site`, then
   `tests/browser/node_modules/.bin/playwright test --config tests/browser/playwright.config.mjs` served
   over loopback at `http://127.0.0.1:4173` by `tests/browser/static-server.mjs`.
   The config packages the artifact again deterministically, so tests always
   exercise the exact packaged `_site`. Traces/screenshots/HTML report are
   uploaded on failure.
5. **`docker`** — builds `deploy/Dockerfile`, creates a unique docker volume, runs the
   container bound to `127.0.0.1:8010:8000`, creates a task through
   `POST /tasks/new` with `curl` (expects 303 and the title in `GET /tasks`),
   stops/removes the container, starts a new container against the same volume,
   verifies the title is still present, checks the process uid is `10001`, and
   cleans up the container and volume in an `EXIT` trap.

6. **`build`** (push/manual only, after all five checks) — packages `_site`
   with `scripts/package_pages.sh` and uploads it with `upload-pages-artifact@v5`.
   Kept in a separate job from deploy so the artifact is finalized before
   `deploy-pages` lists artifacts.
7. **`deploy`** (push/manual only, `needs: build`) — `configure-pages@v6` and
   `deploy-pages@v5`, scoped to `pages: write` and `id-token: write`.

No job uses provider keys, paid inference, or live third-party APIs. CI uses
test-database paths/temp data only.

## Running locally

### Package script

```bash
./scripts/package_pages.sh _site
```

Deterministically recreates the output directory (default `_site`) with
`index.html`, `workspace/index.html`, `favicon.ico`, `css/`, `js/`, `vendor/`, and
`.nojekyll`. It refuses unsafe output paths and missing required assets. Used by
the deploy workflow, CI, and the Playwright web server.

### Backend tests

```bash
.venv/bin/python -m pytest tests/backend -q
```

Observed locally (2026-12-15): **14 passed**, 1 deprecation warning (Starlette
`TestClient`). Each test gets a fresh temporary SQLite database via
`EA_DATABASE_URL`; the developer database is never touched.

### Node unit suites

```bash
node poc-browser/tests/run.mjs
node tests/ci/run_node_suites.mjs   # CI wrapper with count guard
```

Observed locally: **36/36** AI tests and **17/17** planner tests = **53/53**
passed; CI guard reports both suites and 53 total. `poc-browser/scratch/`
contains older manual scratch scripts and is intentionally not part of CI.

### Browser Playwright suite

```bash
npm ci --prefix tests/browser
tests/browser/node_modules/.bin/playwright install --with-deps chromium   # first time on a new machine
tests/browser/node_modules/.bin/playwright test --config tests/browser/playwright.config.mjs
```

Playwright is pinned to `1.66.0` in `tests/browser/package.json` and `tests/browser/package-lock.json`
(matches Chromium revision 1259). The config's `webServer` runs
`scripts/package_pages.sh _site` and serves `_site` via
`tests/browser/static-server.mjs` on `127.0.0.1:4173`; stop any process already
using that port or set `EA_TEST_PORT`. Each Playwright test gets a fresh
`BrowserContext` (isolated OPFS, localStorage and sessionStorage) and its own
temp output files under `test-results/`. Tests block `cdn.jsdelivr.net`,
`idx.getops.net`, and font CDNs; the Gemini endpoint is mocked with
deterministic `route.fulfill` responses. No live provider or key is used.

Observed locally (2026-12-15, using cached `chromium-1259` from Playwright
1.66.0): **18 tests discovered, 18 passed, exit code 0** in both the default
and `CI=true` runs. All tests run against the packaged `_site` artifact. The
previously failing export/import round-trip passes after fixing
`workspace.import` to run outside the SQL transaction (see "Resolved gaps"
below); no `test.fail` annotations remain.

### Docker

```bash
docker build -f deploy/Dockerfile -t executive-assistant:check .
docker volume create ea-check-data
docker run -d --name ea-check --rm -p 127.0.0.1:8010:8000 \
  -v ea-check-data:/data executive-assistant:check
curl -fsS http://127.0.0.1:8010/ >/dev/null
curl -sS -o /dev/null -w '%{http_code}\n' -X POST \
  http://127.0.0.1:8010/tasks/new \
  --data-urlencode 'title=Docker persistence check' \
  --data-urlencode 'priority=high'
docker exec ea-check id -u             # 10001 (non-root)
docker stop ea-check
docker run -d --name ea-check --rm -p 127.0.0.1:8010:8000 \
  -v ea-check-data:/data executive-assistant:check
curl -fsS http://127.0.0.1:8010/tasks | grep -F 'Docker persistence check'
docker rm -f ea-check && docker volume rm ea-check-data
```

Observed locally: image build succeeded, create returned **303**, the task was
present before and after container restart (same named volume), container uid
was **10001**. `docker compose -f deploy/docker-compose.yml up` remains documented in `docs/setup.md`.

## Minimum regression coverage mapping

| Advice scenario | Test file / name | Layer | Notes |
|---|---|---|---|
| First launch, create task, reload | `tests/browser/first-launch.spec.mjs` — "first launch seeds once and a created task survives a fresh page load" | Browser (Playwright) | Asserts exact seed counts once, creates a task through the UI, reloads the page in the same context, asserts the task survives and seed counts did not change. |
| Reset sample data | `tests/browser/reset-samples.spec.mjs` — "reset sample data preserves user task and contact and never multiplies samples"; backend `tests/backend/test_backend.py::test_reset_samples_preserves_user_records_without_duplicating` | Browser + backend | Browser runs reset twice via Workspace UI, verifies user task/contact survive once and all sample counts are identical. |
| Recurrence and conflicting meetings | `tests/browser/commitments-recurrence.spec.mjs` — "commitment overlap warns without silently moving the existing meeting" and "completing a recurring task advances the next occurrence once and repeat completion is a no-op"; backend `test_overlapping_commitment_warns_without_moving_existing` and `test_task_recurrence_completion_advances_next_occurrence_once` | Browser + backend | Browser checks overlap warning notice + unchanged original + conflict saved with requested time; recurrence via UI Complete creates one next occurrence and repeat completion via worker creates no more. |
| Reminder on a related record | Backend `test_linked_reminder_visible_on_detail_pages_and_actions_update_right_record`; browser `tests/browser/reminders.spec.mjs` — "linked browser reminders keep their related record and snooze/ack update only the target reminder" | Backend + browser | The browser app has no task/commitment detail page that lists related reminders, so detail-page visibility is asserted on the FastAPI server. Browser covers creating reminders linked to a task/commitment through the UI, editor round-trip of the relation, snooze/ack updating only the target reminder, and empty snooze rejection. |
| Invalid form or HTTP 422 | Backend `test_invalid_task_form_returns_422_preserves_input_and_commits_nothing`, `test_invalid_commitment_form_returns_422...`, `test_invalid_contact_note_reminder_and_inbox_forms`, `test_invalid_inbox_process_is_atomic_and_edit_error_preserves_input`, `test_invalid_update_rolls_back_and_preserves_existing_record`, `test_invalid_task_commitment_and_note_updates_return_422_without_changes`; browser `tests/browser/forms-import-export.spec.mjs` — "browser form validation preserves input and commits no partial record" | Backend + browser | HTTP 422 is server-only; pytest asserts field error, preserved input and no partial write/rollback. Browser asserts native `required` validation blocks submit and worker validation error (invalid priority) preserves input and commits nothing. |
| Browser export and import | `tests/browser/forms-import-export.spec.mjs` — "export downloads a valid SQLite workspace backup", "reject corrupt or incompatible files without replacing the active workspace", "export and import round-trip valid data" (all pass) | Browser | Export checks filename, SQLite header, non-trivial size, read-only counts. Reject test imports non-SQLite bytes and a valid SQLite file with unsupported `schema_revision`, asserting error notice and unchanged active workspace counts/records. Valid import round-trip verifies counts and records after import and reload. |
| AI command preview | `tests/browser/ai-command.spec.mjs` — 5 tests: cancel writes nothing + confirm writes exactly once with same-tick double click; invalid output retries once without duplicates; invalid schema after retries fails without writes; timeout reports error and writes nothing; manual editing works when provider returns 503. Also `poc-browser/tests/test_ai.mjs` (36 unit tests) | Browser + Node unit | Gemini endpoint is mocked deterministically via `page.route`; keys are fake session-only test values; no live network/provider calls. |
| Planner | `tests/browser/planner.spec.mjs` — "planner preview explains reasons, assumed durations and unscheduled tasks; cancel is unchanged; apply once and repeated apply is idempotent"; `poc-browser/tests/test_planner.mjs` (17 tests including worked example, priority-only regression, overlap merges, full day, DST) | Browser + Node unit | Browser test feeds explicit clock/date/09:00–11:00 working hours through the planner's supported `plan.preview` payload (wrapping the worker `postMessage` only to inject those explicit options) so it is deterministic at any local time; asserts 2 placements, 8 unscheduled, reasons, assumed-duration badges, busy block, cancel unchanged, UI apply creates 2 blocks once, and repeated `plan.apply` is `already-applied` with no duplicates. Seed dates are relative to now, so assertions use the computed local plan date rather than hardcoded dates. |
| INDEX or provider unavailable | `tests/browser/offline-mobile.spec.mjs` — "welcome page stays usable with blocked idx.js and launches the workspace", "workspace remains usable without AI configuration and when INDEX is blocked", "welcome page and workspace actions remain visible at a narrow mobile viewport"; plus `tests/browser/ai-command.spec.mjs` provider 503 test | Browser | Blocks `idx.getops.net` and Bootstrap CDN; asserts welcome CTA/link works, workspace dashboard/navigation/manual task creation work with no key and AI error notice writes nothing, and 390px viewport keeps nav, dashboard actions, planner modal buttons and Save visible. |

## Known issues / gaps

1. **Resolved — browser workspace import.** `workspace.import` now validates
   the candidate database, swaps it in outside the SQL transaction, and persists
   it atomically to OPFS; corrupt/incompatible files still leave the active
   workspace untouched. The round-trip Playwright test passes.
2. **Reminder detail-page visibility is backend-only.** The browser workspace
   has list/edit routes but no task/commitment detail page showing related
   reminders; server pytest covers that requirement. Browser coverage focuses on
   relation persistence and correct snooze/ack targeting.
3. **HTTP 422 is backend-only.** The static browser app validates in DOM/worker
   and has no HTTP status; browser tests cover the equivalent preserved-input /
   no-partial-write behavior.
4. **Bootstrap CSS CDN is blocked in browser tests.** Tests intentionally abort
   `cdn.jsdelivr.net`; the app uses custom modals and native markup, so tests
   must not depend on Bootstrap styling. Mobile assertions check visibility and
   horizontal bounds on the narrow viewport without the CDN.
5. **Live GitHub Actions runs and deployed demo verification are pending.**
   These workflows were validated locally (YAML authored, commands run locally),
   but no workflow has been pushed/executed on GitHub from this workspace, so
   there is no Actions run link and the live Pages deployment / INDEX on
   `ea.livive.net` has not been re-verified. Deploy is gated by `needs: verify`
   and will only publish after all five verification jobs pass on the pushed
   commit.
