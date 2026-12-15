#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="${PROJECT_DIR}/.venv"

# Load local overrides from .env without clobbering variables already exported
# by the caller (for example CI or Docker Compose).
if [[ -f "${PROJECT_DIR}/.env" ]]; then
  while IFS= read -r line || [[ -n "${line}" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    [[ -z "${line}" || "${line}" == \#* ]] && continue
    [[ "${line}" == export\ * ]] && line="${line#export }"
    [[ "${line}" == *=* ]] || continue
    key="${line%%=*}"
    value="${line#*=}"
    value="${value%\"}"; value="${value#\"}"
    value="${value%\'}"; value="${value#\'}"
    [[ "${key}" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    if [[ -z "${!key+x}" ]]; then
      export "${key}=${value}"
    fi
  done < "${PROJECT_DIR}/.env"
fi

if [[ ! -x "${VENV_DIR}/bin/uvicorn" ]]; then
  echo "Virtual environment not found. Run ./install.sh first." >&2
  exit 1
fi

cd "${PROJECT_DIR}"
HOST="${EA_HOST:-127.0.0.1}"
PORT="${EA_PORT:-8000}"
exec "${VENV_DIR}/bin/uvicorn" backend.main:app --host "${HOST}" --port "${PORT}" --reload
