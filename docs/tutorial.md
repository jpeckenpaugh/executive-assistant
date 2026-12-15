# Five-minute tutorial (fictional records)

This walkthrough uses invented records only. It needs no API key, no model, and no network inference — the workspace, the deterministic **Plan my day** planner, and export all work locally in the browser.

## 0. Open the browser workspace (30 seconds)

From the repository root:

```sh
python3 poc-browser/serve.py --port 8012
```

Open <http://127.0.0.1:8012/> in a current Chromium-based browser. That page is an isolated welcome page. Choose **Open the browser workspace →** to open `/workspace.html`.

- The first launch seeds sample records and stores them in this browser's OPFS (SQLite-in-WebAssembly). Nothing is sent to the FastAPI server; the two apps use separate databases.
- The welcome page stays usable if the remote INDEX script is blocked. Never put real records, prompts, or API keys in the welcome page; the workspace is a separate page.
- `localhost`/`127.0.0.1` is a secure context required for OPFS. The `serve.py` script binds to loopback only.

The navigation bar has Dashboard, Tasks, Commitments, Contacts, Notes, Inbox, Reminders, Search, and Workspace. The top command bar is for AI commands and is optional until the last section.

## 1. Create a follow-up task (1 minute)

1. On **Dashboard**, choose **New task** (or **Tasks → New task**).
2. Fill in these fictional values:
   - **Title**: `Follow up with Priya Shah about the pilot contract`
   - **Description**: `Send the redlined pilot agreement and confirm Thursday's review.`
   - **Priority**: `High`
   - **Due date and time**: today at `17:00` (or tomorrow at `09:00`; picking a future time today makes the next steps easiest).
   - Leave **Recurrence** as `None`.
3. Choose **Save task**. You return to the Tasks list and a “Saved” notice appears.

The task form has no duration field. When the planner uses this task it will assume the documented default of **30 minutes** and label that assumption in the preview.

> Sample tasks and commitments also exist on first launch. They will appear in the plan too. If you want a shorter list, complete sample tasks from **Tasks → open a task → Complete task**; your own task is kept, and **Workspace → Reset sample data** never deletes user-created records.

## 2. Schedule around a meeting (1 minute)

1. Open **Commitments → New commitment**.
2. Enter fictional values:
   - **Title**: `Northstar pilot review`
   - **Type**: `Meeting`
   - **Start**: today at `14:00` (choose a time that has not passed yet)
   - **Duration (minutes)**: `60`
   - **Location**: `Video call`
   - **Attendees**: `Priya Shah, Jordan Lee`
3. Choose **Save commitment**.

If this meeting overlaps another *scheduled* commitment, the app saves it but reports an overlap warning — it never silently moves either meeting. The planner will treat 14:00–15:00 as busy time.

## 3. Review **Plan my day** (1 minute)

1. Go to **Dashboard** and choose **Plan my day**.
2. Read the preview modal. It is built offline by the deterministic planner in `poc-browser/js/planner.js`; no AI provider is called.
3. Expected results in the preview:
   - Header shows today's date, your current clock, working hours `09:00–17:00`, and default estimate `30 min`. Planning uses local wall-clock time and never schedules in the past on today's date.
   - **Existing commitments (kept)** lists `Northstar pilot review` as busy `14:00–15:00` (overlapping meetings are merged into one busy block).
   - **Proposed schedule** contains placements with a time range, task title, priority badge, and reasons such as `overdue (was due …)`, `due today (17:00)`, `high priority`, and `first available 30-minute gap`.
   - Your follow-up task shows an **Assumed duration: 30 min** badge and reason `duration assumed (30 min default; no estimate on task)`, and it is placed inside a gap that does not overlap `14:00–15:00`.
   - **Unscheduled tasks** lists anything that does not fit with an explicit reason such as `working day is full: no free time remains in the 09:00–17:00 working window` or `no free 90-minute gap remains (largest remaining gap is 60 minutes)`.
   - Active reminders (upcoming/snoozed) are listed but never block time. Acknowledged/dismissed reminders are not shown.

## 4. Cancel or apply the plan (1 minute)

**To cancel:** choose **Cancel**, the × button, or press Escape. Nothing is written: tasks, commitments, and reminders are unchanged.

**To apply:** choose **Apply plan**.

- The app re-checks the workspace before writing. If a commitment or task changed since the preview, it reports a plan conflict and asks you to review a fresh plan instead of silently moving anything.
- On success, it creates focus-block commitments linked to the scheduled tasks. Existing commitments and tasks are left exactly where they were.
- Repeating **Apply** on the same unchanged preview is safe: the plan fingerprint marks the created blocks, so a repeat returns “already applied” and creates no duplicate focus blocks.
- Open **Commitments** to see the new blocks; each is labeled as a focus block from the planner with the task link and explanation.

## 5. Export a backup (30 seconds)

1. Open **Workspace**.
2. Confirm the status line shows a saved workspace (`State: saved`).
3. Choose **Export database**. The browser downloads a SQLite file named like `executive-assistant-YYYY-MM-DD.db`.

Keep this file as your backup. **Import database** validates the SQLite schema, integrity, and foreign keys before replacing the active workspace; a corrupt or incompatible file is rejected without replacing your data. **Reset sample data** restores only sample records. Browser storage can be cleared by the browser, so export regularly. Export files are real workspace data — do not commit them.

---

## Optional: local-model walkthrough (Ollama)

This section is optional. It is **separate** from the deterministic planner and the tutorial above. The local Ollama integration is implemented and covered by mocked tests, but the real local model run is **unverified in the environment where this sprint was prepared** (Ollama was not installed there). Do not treat mocked/scripted test responses as model accuracy.

### Prerequisites

- [Ollama](https://ollama.com/) installed and running locally.
- A supported chat model, using the default `llama3.2` in this guide.

```sh
ollama serve
ollama pull llama3.2
# Verify the model is installed:
ollama list
```

If your browser blocks the cross-origin request from the workspace origin (`http://127.0.0.1:8012`) to Ollama (`http://127.0.0.1:11434`), allow **only that exact origin** in the Ollama process environment, then restart `ollama serve`:

```sh
OLLAMA_ORIGINS=http://127.0.0.1:8012 ollama serve
```

Do not use `OLLAMA_ORIGINS=*` and do not bind Ollama to a public interface. Keep it on loopback (`127.0.0.1:11434`).

### Configure and test

1. Launch the local workspace as above: `python3 poc-browser/serve.py --port 8012`, then open <http://127.0.0.1:8012/workspace.html>.
2. Go to **Workspace → AI Assistant Settings**.
3. Set:
   - **Provider**: `Local (Ollama)`
   - **API Key**: leave empty (Ollama is keyless; any cloud key is never sent to the local endpoint)
   - **Endpoint URL**: `http://127.0.0.1:11434`
   - **Model**: `llama3.2`
   - **Request timeout (ms)**: `30000`
4. Choose **Test connection**. Expected when working: a success message that Ollama is connected and `llama3.2` is available. If the model is missing, it reports installed models and suggests `ollama pull llama3.2`.
5. Choose **Save AI Settings**.

### Run one command

1. In the top command bar enter a fictional example:
   `Create a task to follow up with Priya Shah tomorrow at 9am`
2. Choose **Run**. The request goes to `POST http://127.0.0.1:11434/api/chat` with `stream: false`, `format: "json"`, and no `Authorization` header.
3. Expected result: a **Proposed AI Actions** preview modal listing one Task action with a checkbox. Nothing has been written yet.
   - **Cancel** discards the proposal and writes nothing.
   - **Confirm & Execute** writes the selected actions once. If the model returns malformed JSON, a missing required field, or an unknown action type, schema validation rejects it (the client may retry once with a correction instruction) and no preview is offered.
   - If Ollama is unreachable, times out, or returns an HTTP error, an error is shown and the app **does not silently fall back** to any cloud provider.

For a reproducible check of local model behavior, run:

```sh
node evaluation/run.mjs --provider=ollama --model=llama3.2 --endpoint=http://127.0.0.1:11434
```

This runs the deterministic offline evaluation first, then executes the 14 live command cases from `evaluation/cases.json` against the local model and writes `evaluation/results/live-ollama.json` (runtime, model, sanitized actions, per-case pass/fail). If Ollama is unavailable it records connection diagnostics and exits non-zero without claiming any model-quality numbers.

### Troubleshooting local inference

| Symptom | Likely cause / fix |
|---|---|
| `Could not reach local Ollama at http://127.0.0.1:11434` | Ollama is not running (`ollama serve`) or the endpoint is wrong. Confirm `curl http://127.0.0.1:11434/api/tags` on the same machine. |
| Browser fetch/CORS error while `curl` works | Ollama rejected the browser origin. Start Ollama with `OLLAMA_ORIGINS=http://127.0.0.1:8012` (exact origin, no wildcard) and reopen the tab. |
| `model "llama3.2" was not found` | Run `ollama pull llama3.2` or enter an installed model name in **Model**. Check `ollama list`. |
| Request timed out | First model load is slow. Wait for warm-up or raise **Request timeout (ms)** (for example 60000). |
| Model returns invalid JSON/schema | Try a larger/instruction-following model, keep the response preview visible, and check the error message. Do not confirm an invalid response; the app rejects it before preview. |
| Works from `http://127.0.0.1:8012` but not the hosted HTTPS demo | Expected: a hosted HTTPS page cannot reliably reach each visitor's local runtime because of mixed-content, private-network-access, CORS, and network policies. Use the localhost launch for local inference. The hosted demo remains usable offline for records and the deterministic planner, and for cloud providers the visitor configures. |

### Credentials and privacy reminder

- Cloud API keys entered in **AI Assistant Settings** are kept in `sessionStorage` only and are cleared when the tab session ends; **Remove stored API keys** removes them and scrubs any legacy `localStorage` key.
- Prompts (and any workspace content you include) are sent only to the provider endpoint you selected. Local Ollama requests carry no credentials. There is no telemetry or silent fallback provider.
- Never include API keys in screenshots, logs, exports, or committed fixtures.
