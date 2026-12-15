#!/usr/bin/env bash
# Deterministically package the static browser app into an output directory.
# Used by the deploy workflow and the Playwright browser tests so both exercise
# the exact same artifact (including workspace/index.html and .nojekyll).
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE_DIR="${PROJECT_DIR}/poc-browser"
OUT_DIR="${1:-_site}"

case "${OUT_DIR}" in
  ""|"/"|"."|"..")
    echo "Refusing to package into unsafe output directory: '${OUT_DIR}'" >&2
    exit 1
    ;;
esac

OUT_ABS="$(cd "$(dirname "${OUT_DIR}")" 2>/dev/null && pwd)/$(basename "${OUT_DIR}")" || {
  mkdir -p "${OUT_DIR}"
  OUT_ABS="$(cd "${OUT_DIR}" && pwd)"
}
if [[ "${OUT_ABS}" == "/" || "${OUT_ABS}" == "${PROJECT_DIR}" || "${OUT_ABS}" == "${SOURCE_DIR}" ]]; then
  echo "Refusing to package into unsafe output directory: ${OUT_ABS}" >&2
  exit 1
fi

for required in index.html workspace/index.html css js vendor; do
  if [[ ! -e "${SOURCE_DIR}/${required}" ]]; then
    echo "Missing required browser app asset: poc-browser/${required}" >&2
    exit 1
  fi
done

# Start from a clean output directory so stale files can never leak into Pages.
rm -rf "${OUT_ABS}"
mkdir -p "${OUT_ABS}"

cp "${SOURCE_DIR}/index.html" "${OUT_ABS}/index.html"
mkdir -p "${OUT_ABS}/workspace"
cp "${SOURCE_DIR}/workspace/index.html" "${OUT_ABS}/workspace/index.html"
if [[ -f "${SOURCE_DIR}/favicon.ico" ]]; then
  cp "${SOURCE_DIR}/favicon.ico" "${OUT_ABS}/favicon.ico"
fi
cp -R "${SOURCE_DIR}/css" "${OUT_ABS}/css"
cp -R "${SOURCE_DIR}/js" "${OUT_ABS}/js"
cp -R "${SOURCE_DIR}/vendor" "${OUT_ABS}/vendor"
: > "${OUT_ABS}/.nojekyll"

# Stable content ordering report for CI logs.
echo "Packaged browser app into ${OUT_ABS}:"
( cd "${OUT_ABS}" && find . -type f | LC_ALL=C sort )
