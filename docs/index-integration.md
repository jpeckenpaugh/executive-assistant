# INDEX integration on the public demo

## Goal

Load the shared INDEX launcher (`https://idx.getops.net/idx.js`) on both the
public welcome page and the browser workspace `/workspace/`, reusing the shared
loader as-is with the current sibling convention
(`<script src="https://idx.getops.net/idx.js?v=79" defer></script>`, matching
`../lodolite-studio/index.html`). It is not forked or copied.

## Pages

- `poc-browser/index.html` — public welcome page: value proposition, demo
  guidance, the shared INDEX loader, and a clear link to open the workspace.
  It contains no workspace data, no API keys and no workspace application code.
- `poc-browser/workspace/index.html` — the workspace application, serving the
  pretty URL `/workspace/`. It includes the shared INDEX loader as requested so
  the assistant is available while working, and remains fully functional if the
  script is blocked or unavailable.

## Credential and data mitigation

Because the workspace and INDEX share the same origin, INDEX can in principle
access the same browser storage and DOM as the workspace. The app minimizes
that exposure:

- AI provider credentials are session-only (`sessionStorage`) by default rather
  than long-lived persistent storage, so they expire when the browser session
  ends.
- Legacy keys persisted under `ea_ai_config` in `localStorage` are stripped on
  read and can be removed with **Remove stored API keys** in workspace settings.
- The welcome page and workspace assets never embed provider keys, and no
  records, prompts, API keys or database exports are forwarded to INDEX by the
  app. INDEX is a separate shared widget and receives no workspace data from
  this app.
- `idx.js` is loaded with `defer`; if the request fails, is blocked by a privacy
  extension/network policy, or the network is unavailable, the page has no
  overlay/error state and remains usable.
- The private local FastAPI app never includes INDEX; its templates do not load
  remote scripts.

## Deployment / packaging note

The Pages deployment workflow (`.github/workflows/ci-cd.yml`) copies
`poc-browser/index.html` (welcome page) and
`poc-browser/workspace/index.html` (workspace app) into `_site/`, along with the
existing `css/`, `js/`, `vendor/` and `favicon.ico` assets. No secrets should be
injected into Pages assets.
