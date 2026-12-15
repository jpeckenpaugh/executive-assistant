#!/usr/bin/env bash
# Verify requirements/requirements.lock is in sync with requirements/requirements.txt + requirements/requirements-dev.txt.
# Uses uv's universal resolver so the lock is platform independent (the same
# lock works on macOS and Linux, including platform-conditional deps such as
# greenlet). Exits non-zero and prints a diff when the lock has drifted.
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -z "${PYTHON_BIN:-}" ]]; then
  if command -v python3.12 >/dev/null 2>&1; then
    PYTHON_BIN=python3.12
  else
    PYTHON_BIN=python3
  fi
fi
if ! command -v "${PYTHON_BIN}" >/dev/null 2>&1; then
  echo "Python executable not found: ${PYTHON_BIN}" >&2
  exit 1
fi

UV_VERSION="$(sed -n 's/^uv==\([^[:space:]]*\).*/\1/p' "${PROJECT_DIR}/requirements/requirements-dev.txt" | head -n 1)"
if [[ -z "${UV_VERSION}" ]]; then
  echo "Could not find uv pin in requirements/requirements-dev.txt" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

"${PYTHON_BIN}" -m venv "${TMP_DIR}/venv"
"${TMP_DIR}/venv/bin/python" -m pip install --quiet --disable-pip-version-check "uv==${UV_VERSION}"

cp "${PROJECT_DIR}/requirements/requirements.txt" "${PROJECT_DIR}/requirements/requirements-dev.txt" "${TMP_DIR}/"
(
  cd "${TMP_DIR}"
  "${TMP_DIR}/venv/bin/uv" pip compile --quiet --universal --generate-hashes --python-version 3.12 \
    --output-file requirements.lock requirements-dev.txt
)

if ! diff -u "${PROJECT_DIR}/requirements/requirements.lock" "${TMP_DIR}/requirements.lock"; then
  echo >&2
  echo "requirements/requirements.lock has drifted from requirements/requirements-dev.txt." >&2
  echo "Regenerate with:" >&2
  echo "  python3.12 -m venv /tmp/ea-tools && /tmp/ea-tools/bin/pip install uv==${UV_VERSION}" >&2
  echo "  /tmp/ea-tools/bin/uv pip compile --universal --generate-hashes --python-version 3.12 --output-file requirements/requirements.lock requirements/requirements-dev.txt" >&2
  exit 1
fi

echo "requirements/requirements.lock is up to date."
