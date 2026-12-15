# Executive Assistant | Coding agent handoff

**Target** [jpeckenpaugh/executive-assistant](https://github.com/jpeckenpaugh/executive-assistant) · [Browser demo](https://ea.livive.net/) · [AI Atlas evaluation](https://getaiatlas.com/projects/jpeckenpaugh/executive-assistant)

## Goal

Make Executive Assistant useful to someone who opens the demo without an API key, and make its behavior independently verifiable from a fresh checkout. Use one focused development sprint and one subsequent Atlas rescan to measure the effect on project merit, AI Agents and the overall profile.

Keep the single-user, local-first design. Preserve existing data, import/export compatibility, cloud providers and both run modes. Keep the application usable when AI and INDEX are unavailable. Leave authentication, calendar sync, background services and unrelated rewrites outside this sprint.

## Before editing

1. Record the default branch HEAD, working tree status, Atlas-scored SHA and date, rubric breakdown, confidence, limitations, test indicators and profile scores. Record any difference between HEAD and the scored revision. Save this evidence in the PR or experiment log without credentials or private data.
2. The supplied baseline is **55.1 project merit**, low confidence, **53 of 78** Agent Systems, **73.0 AI Agents** and **78.7 overall**. Verify the current values. Atlas saw two test files, judged imports runnable, found no CI test execution and had no passing run to inspect. These are scan observations, not proof of passing tests.
3. Inventory both test files and identify their actual runners, dependencies, assertions and side effects. Run them before changes against disposable data. Record failures and any manual demo scripts separately. Check the live site and repository About settings before editing. Livive lists the demo URL above. Live reachability was not independently confirmed for this handoff.

## Architecture to preserve

| Surface | Entry points | What to verify |
|---|---|---|
| Public demo | `poc-browser/index.html`, `poc-browser/js/app.js`, `poc-browser/js/ai/` | Static browser app, sql.js worker, OPFS persistence, command previews, bulk generation and provider settings |
| Local application | `backend/main.py`, `backend/db.py`, `backend/templates/base.html` | FastAPI, SQLAlchemy, Jinja2, SQLite and startup seeding |
| Deployment | `.github/workflows/deploy.yml` | Pages copies selected files from `poc-browser/` into `_site/`. New files outside those paths must be explicitly packaged. |

The two applications use separate databases. The hosted demo does not call the local FastAPI server. Build the new assistant behavior in the browser app first. Avoid implementing a server-only feature and advertising it in the public demo.

## P0 · Make verification real

- Add CI on pull requests and pushes to the default branch. Execute the existing automated tests and the new suites. Fail on test failures and empty discovery. Give verification jobs read-only repository permissions. Keep Pages write permissions in deployment only.
- Gate Pages deployment on successful verification of the **same commit**, including manual deployments. One practical option is a reusable verification workflow called by the deploy workflow and a PR workflow. A separately triggered test workflow alone does not gate deployment.
- Use Python 3.12 and a locked browser test toolchain. Run assertions against the actual packaged Pages artifact served over loopback in Chromium. Use a fresh browser profile and a temporary database per test. Configure the database path before importing the app or constructing its engine. Never create, reset or overwrite a developer’s real `assistant.db`.
- No provider key, paid inference or live external API should be required in CI. Use deterministic provider responses for integration tests and a separate optional real-model smoke test. Keep test counts, failures, sanitized traces and run links visible in GitHub Actions.

### Minimum regression coverage

| Scenario | Required assertion |
|---|---|
| First launch, create task, reload | Seed records appear once. User task survives a fresh page load. |
| Reset sample data | User-created tasks and contacts survive. Sample records do not multiply. |
| Recurrence and conflicting meetings | Completion advances the next occurrence once. An overlap warns without silently rescheduling. |
| Reminder on a related record | It appears on the correct detail page. Snooze and acknowledge update the right record. |
| Invalid form or HTTP 422 | Explain the field error, preserve the user’s input and commit no partial record. |
| Browser export and import | Round-trip valid data. Reject corrupt or incompatible files without replacing the active workspace. |
| AI command preview | Cancel writes nothing. Confirm writes exactly once. Invalid output, timeout and retries cannot duplicate records. |
| INDEX or provider unavailable | The dashboard, navigation and manual editing remain functional. |

Exercise shared rules on both implementations where applicable. The root README specifically identifies reminder visibility and 422 handling as unverified. Close those issues with tests or leave an explicit reproducible issue.

## P0 · Make setup reproducible

- The five direct Python dependencies already use exact versions in `requirements/requirements.txt`. Preserve that fact. Add a reproducible transitive lock for runtime and test dependencies using one documented tool. Install from the lock in CI, the container and local setup. Add a drift check and document regeneration. Commit the corresponding browser tooling lock if introducing a Node runner.
- Add a deploy/Dockerfile and a simple Compose example for the FastAPI app. Run as a non-root user, bind the published port to loopback, use a writable persistent data volume and disable reload in the container. Prove that creating a record, restarting and reopening preserves it.
- Add a checked-in example configuration with working nonsecret defaults for the database path, provider mode, model, timeout and scheduling options. Wire it to the runtime. Explain which settings are browser-only and which are server-only. Ignore local overrides, credentials, database files and browser exports.
- Check the existing shell scripts from a clean clone. Document exact setup, test, build and teardown commands. Keep the existing non-Docker path working.

## P0 · Fix discovery and add INDEX

**Suggested GitHub About description**

> Local-first personal assistant for tasks, meetings and follow-ups. Try the browser workspace with SQLite in WebAssembly or run the FastAPI app locally.

Set the repository homepage to [ea.livive.net](https://ea.livive.net/) after verifying the production URL. Suggested topics include `personal-assistant`, `local-first`, `fastapi`, `sqlite`, `webassembly` and `opfs`. Add AI-specific topics only for shipped features. GitHub About settings are separate from README edits. If repository administration is unavailable, include the exact pending changes in the handoff.

1. Lead the root README with the demo link, a one-sentence value proposition and a clickable real screenshot. Verify the existing Livive poster path `demos/latest/gallery/01-daily-briefing-cockpit.png` before linking it. Use a static preview and link the longer recording separately. Verify the license link and reconcile outdated status claims.
2. Explain the two run modes early. Link `poc-browser/README.md` and the architecture docs. Explain browser storage, backup, reset behavior, supported browsers, local time and when content leaves the device. Distinguish local data storage from cloud inference.
3. Add the real interactive INDEX to the public demo. The shared loader is [idx.js](https://idx.getops.net/idx.js). Check the deployed sibling integration in [Lodolite Studio](https://github.com/jpeckenpaugh/lodolite-studio/blob/main/index.html) for the current version convention. Reuse the shared implementation. Do not fork it or change other repositories.
4. **Protect the workspace.** The browser app currently persists AI configuration under `ea_ai_config` in localStorage. A remote script running in the main page shares access to that origin. Prefer a separate-origin or sandboxed launcher with no workspace access, using only the minimum permissions needed. Check whether the existing widget supports this. If it cannot run safely, use an isolated public welcome page with INDEX and a clear launch link to the workspace. Document the choice. Keep remote scripts out of the private local FastAPI app by default.
5. Verify INDEX opens the correct directory, works with keyboard and touch, and does not cover Save, command preview or mobile navigation. Test blocked script requests and narrow viewports. Never forward records, prompts, API keys or database exports to INDEX. Do not include a hardcoded API key in Pages assets.

## P1 · Add one substantive assistant capability

### Explainable daily planning

Build a **Plan my day** action using existing tasks, commitments and reminders. It must produce a useful result offline without an LLM. Keep it deterministic and separate from UI rendering.

- Accept an explicit clock, local timezone, working hours, existing commitments and open tasks. Use an explicit duration estimate or a documented configurable default. Mark assumed durations in the preview.
- Merge overlapping busy intervals. Rank open tasks by overdue status, deadline and priority, with a stable final tie-breaker. Fit tasks into free intervals. Explain each placement and list unscheduled tasks with reasons. Never manufacture deadlines or silently move existing commitments.
- Show a proposed plan with reasons such as “due today” or “first available 30-minute gap.” Allow review and cancellation. Revalidate conflicts before applying. Make repeated confirmation safe and retain original records.
- Test with fixed dates, equal priorities, overdue tasks, overlapping meetings, a full day, missing durations and a daylight-saving transition. Include a regression fixture that would fail with a naive priority-only sort.

**Worked acceptance example** — Fix the working window at 09:00–11:00 and block 09:30–10:15. An overdue 30-minute follow-up fits at 09:00. A 45-minute task due today fits at 10:15. A further 60-minute task remains unscheduled with an explanation. Cancelling leaves the database unchanged.

### Optional local inference, with a real end-to-end test

Inspect `poc-browser/js/ai/config.js`, `cloud-client.js`, `command-agent.js` and `generator.js`. Existing OpenAI-compatible custom endpoints are a starting point. Verify whether a keyless local request actually works.

- Add an explicit local provider mode for a documented, tested Ollama model or another compatible local runtime. Support model selection, timeout, cancellation, connection diagnostics and schema validation. Reuse the existing preview and confirmation path. Do not send cloud credentials to the local endpoint or silently fall back to a remote provider.
- Document a supported localhost launch using `python3 poc-browser/serve.py --port 8012`. Check origin restrictions and local-network behavior. Do not expose the model server publicly or recommend permissive cross-origin settings. Do not claim the hosted HTTPS demo can reach every visitor’s local runtime.
- Use session-only credentials by default and provide a clear path to remove previously persisted keys. Keep secrets out of logs, screenshots, source control and exported test fixtures. Verify what information is actually transmitted before making privacy claims.
- Distinguish a deterministic planner, a mocked provider and a real model run throughout the UI and documentation. Record the runtime, model version and sanitized output for one real command. If hardware prevents that run, mark local inference unverified.

## P1 · Provide evidence a reviewer can reproduce

Create a small versioned synthetic evaluation set with expected structured outcomes. Include at least 20 cases across task creation, meetings, reminders, ambiguity, missing fields, invalid dates, conflicting requests and duplicate submissions. Provide one command to reproduce the offline results.

Report intent accuracy, required-field accuracy, correct clarification or rejection, unintended writes and planning conflicts with explicit counts and denominators. Compare scheduling with a simple priority-only baseline on identical inputs. Separate deterministic test results from measured model quality. Never use a scripted response to claim model accuracy. Keep failed cases and record the commit, settings and evaluation date.

Write a five-minute tutorial using fictional records. Walk a new visitor through creating a follow-up, scheduling around a meeting, reviewing the plan, cancelling or applying it, and exporting a backup. Add a separate optional local-model walkthrough with expected results and troubleshooting.

## Delivery and experiment protocol

1. Use focused commits and one reviewable PR. Preserve unrelated changes. Prioritize a working test gate, reproducible setup, demo discoverability and safe INDEX integration before expanding scope. Include the planner and local inference outcomes in the final report.
2. Supply a before/after evidence table covering every Atlas criticism. Link code, tests, the successful Actions run, deployment, screenshot and measured evaluation artifacts. Mark anything incomplete plainly. Check public demo behavior after authorized deployment.
3. Keep improvements confined to this repository. Do not fabricate evaluation evidence, copy another project for score credit, add unused scaffolding or change public visibility settings for this experiment.
4. After merge and successful CI, record the final SHA. Use one authorized rescan after all changes land. If the agent only has repository access, hand the SHA and baseline to Jarad for the Atlas step. Do not spend planning credits. Confirm Atlas scored the new SHA before interpreting results.
5. Compare project merit, all seven rubric dimensions, judge confidence, the four test indicators, reproducibility checks, AI Agents and overall Atlas score. Record any other changed repositories, rubric revisions or scan coverage changes. A profile-wide rescan can introduce confounding changes. Report observed deltas separately from any attribution.

**Definition of done** — A new contributor can launch the documented app, run the same tests as CI, reproduce the planning example and see exactly which AI features need a model. A visitor can find and use the live demo. Report score changes as experiment results. No score threshold is a release gate.
