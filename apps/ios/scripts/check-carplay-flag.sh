#!/usr/bin/env bash
# Stops unless ENABLE_CARPLAY is unset, empty, 0 or 1. project.yml runs this
# before every generate, because XcodeGen also reads "2", "yes" or "true" as on
# and "on" as off.
set -euo pipefail

case "${ENABLE_CARPLAY:-0}" in
  0|1) ;;
  *)
    echo "ERROR: ENABLE_CARPLAY must be 0 or 1 (got '${ENABLE_CARPLAY}')." >&2
    exit 1
    ;;
esac
