# INDEX integration on the public demo

## Goal

Add the shared INDEX launcher (`https://idx.getops.net/idx.js`) to the public
demo without giving remote script code access to workspace data or credentials.
The shared loader is reused as-is using the current sibling convention
(`<script src="https://idx.getops.net/idx.js?v=79" defer></script>`, matching
`../lodolite-studio/index.html`); it is not forked or copied.

## Why an isolated welcome page

The browser workspace persists user records in OPFS and runs on the same origin
as any page that loads the demo. A remote script executing in the workspace
page shares that origin, including `localStorage`, `sessionStorage`, OPFS and
DOM access. In particular, the browser workspace's AI configuration lives in
browser storage (`ea_ai_config`), which a same-page third-party script could
read or modify.

The existing INDEX widget does not provide a separate-origin or sandboxed
launcher mode that can guarantee no workspace access. Therefore the INDEX
script is loaded only on a separate, static welcome page:

- `poc-browser/index.html` — public welcome page: value proposition, demo
  guidance, the shared INDEX loader, and a clear link to open the workspace.
  It contains no workspace data, no API keys and no workspace application code.
- `poc-browser/workspace/index.html` — the workspace application, preserving the
  existing scripts/styles/links. It does **not** load `idx.js`.

The launch link is a normal navigation to `./workspace/`, not an embedded
frame on the same origin, so the remote script on the welcome page never runs
in the workspace document. The welcome page itself contains only static
public copy and stays fully usable if the INDEX request fails, is blocked by a
privacy extension/network policy, or is unavailable.

## Credential mitigation

Even with the isolated page, credentials are minimized:

- AI provider credentials are session-only (browser `sessionStorage`) by
  default rather than long-lived persistent storage, so they expire when the
  browser session ends.
- Any previously persisted key remains removable from the workspace AI
  settings; session-only storage is a mitigation, not a substitute for not
  putting secrets in a shared origin.
- The welcome page and workspace do not embed provider keys in Pages assets.

No records, prompts, API keys or database exports are forwarded to INDEX. The
shared INDEX script remains responsible for its own launcher UI; it receives no
workspace data from this app.

## Blocked-script fallback and accessibility

The welcome page has no JavaScript dependency of its own: its HTML, inline CSS
and workspace link work with JavaScript disabled or with `idx.js` blocked. If
the loader fails, there is no overlay or error state to dismiss because the UI
does not rely on the widget. Keyboard and touch users can reach the launch link
directly; the page uses semantic headings, links and a single-column/narrow
viewport layout.

## Deployment / packaging note

The Pages workflow (`deploy.yml`) is updated separately in this sprint. It must
copy both `poc-browser/index.html` (welcome page) and
`poc-browser/workspace/index.html` (workspace app) into `_site/`, along with the
existing `css/`, `js/`, `vendor/` and `favicon.ico` assets. `idx.js` must not be
added to `workspace/index.html`, and no secrets should be injected into Pages assets.
Remote scripts stay out of the private local FastAPI app by default; the
FastAPI templates do not include INDEX.
