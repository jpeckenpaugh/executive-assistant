# Environment Notes

## Runtime

- Python 3.12 is required (`install.sh` checks this; prefers `python3.12`).
- The application runs from a project-local `.venv` virtual environment.
- `install.sh` creates the virtual environment and installs from
  `requirements/requirements.lock` with `pip install --require-hashes` (runtime + test
  transitive dependencies).
- `requirements/requirements.txt` keeps the five exact direct runtime pins;
  `requirements/requirements-dev.txt` adds test pins and the pinned `uv` lock tool.
- Regenerate the lock with `uv pip compile --universal --generate-hashes
  --python-version 3.12 --output-file requirements/requirements.lock requirements/requirements-dev.txt`
  after installing the pinned tool; `./scripts/check_lock.sh` verifies there is
  no drift.
- `run.sh` loads optional non-secret defaults from `.env` (without overriding
  exported variables), starts Uvicorn at `EA_HOST:EA_PORT` (default
  `127.0.0.1:8000`), and enables reload for local development. See
  `docs/config.md` and `deploy/.env.example`.

## Container runtime

- `deploy/Dockerfile` uses `python:3.12-slim`, installs `requirements/requirements.lock` with hash
  verification, runs as non-root user `app` (uid 10001), and runs Uvicorn
  without `--reload` on port 8000.
- `deploy/docker-compose.yml` publishes `127.0.0.1:8000:8000` (loopback only),
  mounts the named volume `ea_data` at `/data`, and sets
  `EA_DATABASE_URL=sqlite:////data/assistant.db`. `.env` is loaded if present
  via `env_file`, but the database URL is always forced into the volume.
- See `docs/setup.md` for build, run, teardown, and the persistence proof.

## Stack assumptions

- FastAPI and Uvicorn provide the web runtime.
- Jinja2 provides server-rendered HTML templates.
- Bootstrap is loaded from its CDN; an internet connection is therefore useful
  for the browser to render the intended styling.
- SQLAlchemy provides database access to a local SQLite database.
- `python-multipart` supports HTML form submissions.

## Platform and data caveats

- The app is designed for one local user and does not require external
  services, authentication, calendar synchronization, email, or background
  notification workers.
- Dates and times use the host machine's local timezone and are stored as local
  SQLite datetimes. The Architect should preserve this convention when defining
  schemas and queries.
- The backend entry point expected by `run.sh` and the container is
  `backend.main:app`.
- Database files, `.env` overrides, credentials, and browser export/backup files
  are ignored by Git.
- Browser AI provider/model/timeout settings and planner defaults are
  browser-only; the server does not read those `.env` entries.
