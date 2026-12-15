# Setup and verification

## Prerequisites

- Python 3.12 (required by `install.sh` and the Docker image).
- Docker with Compose v2.24+ for the container path (optional for local use).
- No AI provider key, network inference, or live external API is required to
  run the server or backend tests.

## Local setup (non-Docker)

```bash
cp deploy/.env.example .env          # optional; non-secret local defaults
./install.sh                  # creates .venv and installs requirements/requirements.lock with hashes
./run.sh                      # serves http://127.0.0.1:8000 (development reload enabled)
```

`install.sh` uses `python3.12` if available, otherwise `python3`; set
`PYTHON_BIN=/path/to/python3.12` to override. It verifies hashes with
`pip install --require-hashes -r requirements/requirements.lock`. Run `./run.sh` from any
directory; it resolves paths relative to the repository. Stop it with Ctrl-C.

## Dependency lock

`requirements/requirements.txt` keeps the five exact direct runtime pins. `requirements/requirements-dev.txt`
adds the test pins (`pytest`, `httpx`) and pins the lock tool (`uv`).
`requirements/requirements.lock` is a universal (macOS/Linux) hash-pinned lock covering
runtime and test transitive dependencies.

Regenerate after changing `requirements/requirements.txt` or `requirements/requirements-dev.txt`:

```bash
python3.12 -m venv /tmp/ea-tools
/tmp/ea-tools/bin/pip install uv==0.13.1
/tmp/ea-tools/bin/uv pip compile --universal --generate-hashes --python-version 3.12 \
  --output-file requirements/requirements.lock requirements/requirements-dev.txt
```

Check for drift (suitable for CI; exits non-zero and prints a diff):

```bash
./scripts/check_lock.sh
```

## Tests

```bash
.venv/bin/python -m pytest -q tests/backend
node poc-browser/tests/run.mjs   # Node unit suites (AI + planner)
npm ci --prefix tests/browser
 tests/browser/node_modules/.bin/playwright test --config tests/browser/playwright.config.mjs
```

To verify a clean install in a temporary copy without touching your `.venv`:

```bash
tmp=$(mktemp -d)
rsync -a --exclude .venv --exclude .git --exclude '*.db' ./ "$tmp/ea/"
(cd "$tmp/ea" && ./install.sh && .venv/bin/python -m pytest -q tests/backend)
```

## Docker build and run

```bash
docker compose -f deploy/docker-compose.yml build
docker compose -f deploy/docker-compose.yml up -d
curl -fsS http://127.0.0.1:8000/ >/dev/null && echo up
```

The image uses `python:3.12-slim`, installs `requirements/requirements.lock` with hashes, and
runs Uvicorn as non-root user `app` (uid 10001) without `--reload`. The Compose
port is published only on loopback (`127.0.0.1:8000:8000`), and SQLite data is
stored at `/data/assistant.db` in the named volume `ea_data`
(`EA_DATABASE_URL=sqlite:////data/assistant.db`). `.env` is read if present but
cannot redirect the container database outside the volume.

Teardown:

```bash
docker compose -f deploy/docker-compose.yml down          # stop/remove container, keep data volume
docker compose -f deploy/docker-compose.yml down -v       # also delete the data volume (destructive)
```

### Persistence proof (create → restart → reopen)

With Compose running on port 8000 (if another host process owns port 8000, stop
it first or run the image directly on another loopback port as shown below):

```bash
docker compose -f deploy/docker-compose.yml up -d --build
# wait until the app responds
until curl -fsS http://127.0.0.1:8000/ >/dev/null; do sleep 1; done
curl -s -o /dev/null -w '%{http_code}\n' \
  -d 'name=PersistenceProofContact&email=proof%40example.invalid' \
  http://127.0.0.1:8000/contacts/new
docker compose -f deploy/docker-compose.yml restart app
until curl -fsS http://127.0.0.1:8000/ >/dev/null; do sleep 1; done
curl -fsS http://127.0.0.1:8000/contacts | grep -c PersistenceProofContact
# expected: 1
docker compose -f deploy/docker-compose.yml exec app ls -l /data
docker compose -f deploy/docker-compose.yml down -v
```

Equivalent direct-container proof on an alternate loopback port:

```bash
docker build -f deploy/Dockerfile -t executive-assistant:local .
docker volume create ea-proof
docker run -d --name ea-proof -p 127.0.0.1:8010:8000 \
  -v ea-proof:/data -e EA_DATABASE_URL=sqlite:////data/assistant.db \
  executive-assistant:local
until curl -fsS http://127.0.0.1:8010/ >/dev/null; do sleep 1; done
curl -s -o /dev/null -d 'name=PersistenceProofContact' http://127.0.0.1:8010/contacts/new
docker restart ea-proof
until curl -fsS http://127.0.0.1:8010/ >/dev/null; do sleep 1; done
curl -fsS http://127.0.0.1:8010/contacts | grep -c PersistenceProofContact   # 1
docker rm -f ea-proof && docker volume rm ea-proof
```

## Configuration

See [docs/config.md](config.md) for server-only vs browser-only settings and
`deploy/.env.example`.
