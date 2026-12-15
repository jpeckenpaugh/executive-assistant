# Discovery handoff — baseline record

Recorded 2026-12-15 for the discovery/INDEX sprint. No credentials, private data
or workspace records are included.

## Repository state before edits

- Default branch: `main`
- HEAD: `3f404bfac2312f4431f981466dfd2ec2430bb7b3`
- Working tree: clean apart from untracked `advice.md` (`?? advice.md`); no
  modified tracked files at baseline.
- Atlas-scored revision: the handoff baseline below was supplied in `advice.md`;
  an exact Atlas-scored SHA was not included in the supplied notes. The baseline
  is compared against the current default-branch HEAD above; no difference is
  asserted beyond that.

## Baseline Atlas evaluation (supplied)

| Indicator | Baseline |
|---|---|
| Project merit | 55.1 |
| Judge confidence | Low |
| Agent Systems rank | 53 of 78 |
| AI Agents score | 73.0 |
| Overall Atlas score | 78.7 |

Limitations observed by Atlas: it saw two test files, judged imports runnable,
found no CI test execution and had no passing run to inspect. These are scan
observations, not proof that tests pass or fail.

## Test file inventory (baseline)

- `poc-browser/tests/run.mjs` — Node ESM suite runner; imports
  `poc-browser/tests/test_ai.mjs`, which mocks browser globals (`Worker`,
  `localStorage`) and provider `fetch` responses and asserts AI config,
  cloud-client, generator and command-agent behavior using `node:assert`.
- `poc-browser/scratch/test-generator.js` — standalone Node scratch test with
  mocked `localStorage`/`fetch` for bulk generation.
- `poc-browser/scratch/test-command-agent.js` — standalone Node scratch test
  with mocked `localStorage`/`fetch` for command parsing.

At baseline there were no backend test files under `tests/backend/`.
`poc-browser/scratch/` contains manual/scratch test scripts, not the main CI
suite.

## Live URL verification

Checked on 2026-12-15 with `curl -L`:

- `https://ea.livive.net/` → HTTP 200 (current deployment serves the older
  workspace app directly at the root).
- `https://ea.livive.net/demos/latest/gallery/01-daily-briefing-cockpit.png` →
  HTTP 404 on the live site. The file exists in the repository at
  `demos/latest/gallery/01-daily-briefing-cockpit.png` and is linked relative
  to the repository in README until deployment packaging includes `demos/`.
- `https://ea.livive.net/demos/latest/demo.webm` → HTTP 404 on the live site;
  the repository file `demos/latest/demo.webm` exists and is linked relatively.
- `https://idx.getops.net/idx.js?v=79` → HTTP 200 (`application/javascript`).

The live site is owned by deployment; this sprint's `index.html` is the welcome
page and `workspace.html` is the workspace app, so the production URL updates
only after the updated packaging is deployed by the workflow owner.

## Pending GitHub About settings (admin step)

Repository About settings are separate from README edits and were not changed
here. Suggested exact values:

- **Description:**
  `Local-first personal assistant for tasks, meetings and follow-ups. Try the browser workspace with SQLite in WebAssembly or run the FastAPI app locally.`
- **Homepage:** `https://ea.livive.net/` (after verifying the deployed production
  URL serves the new welcome page and workspace link)
- **Topics:** `personal-assistant`, `local-first`, `fastapi`, `sqlite`,
  `webassembly`, `opfs`. Add AI-specific topics only for shipped features.

## Verification status for this workstream

- `poc-browser/index.html` is the isolated welcome page with the shared INDEX
  loader and a launch link to `poc-browser/workspace.html`.
- `poc-browser/workspace.html` preserves the former workspace app markup/scripts
  and does not include the INDEX script.
- Both pages are verified locally via `python3 poc-browser/serve.py` (HTTP 200
  for `/` and `/workspace.html`). No CI run or production deployment is claimed
  from this subagent.
