#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IOS_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${IOS_DIR}/../.." && pwd)"
OUTPUT_FILE="${IOS_DIR}/Sources/TalusPackCore/openapi.json"

if [[ -x "${REPO_ROOT}/talus" ]]; then
  "${REPO_ROOT}/talus" openapi | python3 -m json.tool > "${OUTPUT_FILE}.tmp"
else
  go -C "${REPO_ROOT}" run . openapi | python3 -m json.tool > "${OUTPUT_FILE}.tmp"
fi

mv "${OUTPUT_FILE}.tmp" "${OUTPUT_FILE}"
echo "Synced ${OUTPUT_FILE} from Talus Huma OpenAPI 3.1 contract."

if [[ "${TALUS_USE_SWIFT_OPENAPI_GENERATOR:-0}" == "1" ]] && command -v swift >/dev/null 2>&1; then
  (cd "${IOS_DIR}" && TALUS_USE_SWIFT_OPENAPI_GENERATOR=1 swift build --target TalusPackCore)
fi
