#!/usr/bin/env bash
set -euo pipefail

# Talus App Store Connect screenshot pipeline, ported from Cirque's
# apps/apple/scripts/app_store_screenshots.sh. Captures each simulator target
# with capture-screenshots.sh, refuses blank maps, then adds device frames and
# captions from screenshots.json. Everything stays under ~/.cache (never /tmp).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=apps/ios/scripts/lib/pillow.sh
. "$SCRIPT_DIR/lib/pillow.sh"

SPEC_PATH="${SPEC_PATH:-$SCRIPT_DIR/screenshots.json}"
CACHE_ROOT="${XDG_CACHE_HOME:-$HOME/.cache}/talus-ios-screenshots"
RAW_DIR="${RAW_DIR:-$CACHE_ROOT/raw}"
FRAMED_DIR="${FRAMED_DIR:-$CACHE_ROOT/framed}"
TARGETS="${TARGETS:-iphone-6-9,ipad-13}"
SKIP_CAPTURE=0
README_DIR=""
CAPTURE_ARGS=()

usage() {
  cat <<EOF
Usage: $0 [options]

Captures Talus on the newest simulator for each target and frames the results
as App Store Connect screenshots with captions.

Options:
  --targets <list>   Targets from screenshots.json (default: iphone-6-9,ipad-13)
  --pack <dir>       Trip pack to show (see capture-screenshots.sh)
  --skip-build       Reuse the existing Debug simulator build
  --skip-capture     Only frame the captures already in the raw directory
  --readme <dir>     Also write half-size copies of the iPhone set for the README
  -h, --help         Show this help message

Mac windows are not captured automatically. Save them as
$RAW_DIR/macos/<filename from screenshots.json>, then run
with --skip-capture --targets macos.

Environment: SPEC_PATH, RAW_DIR, FRAMED_DIR, TARGETS
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --targets) TARGETS="${2:?--targets requires a list}"; shift 2 ;;
    --pack) CAPTURE_ARGS+=(--pack "${2:?--pack requires a directory}"); shift 2 ;;
    --skip-build) CAPTURE_ARGS+=(--skip-build); shift ;;
    --skip-capture) SKIP_CAPTURE=1; shift ;;
    --readme) README_DIR="${2:?--readme requires a directory}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

mkdir -p "$CACHE_ROOT/tmp" "$RAW_DIR" "$FRAMED_DIR"
export TMPDIR="$CACHE_ROOT/tmp"

if [[ "$SKIP_CAPTURE" -eq 0 ]]; then
  IFS=',' read -r -a TARGET_KEYS <<< "$TARGETS"
  for key in "${TARGET_KEYS[@]}"; do
    SPEC_PATH="$SPEC_PATH" "$SCRIPT_DIR/capture-screenshots.sh" --raw-only \
      --target "$key" --output "$RAW_DIR/$key" ${CAPTURE_ARGS[@]+"${CAPTURE_ARGS[@]}"}
  done
fi

PY_BIN="$(ensure_pillow_python "$CACHE_ROOT")"
FRAME_ARGS=(--spec "$SPEC_PATH" --input-dir "$RAW_DIR" --output-dir "$FRAMED_DIR" --targets "$TARGETS")
if [[ -n "$README_DIR" ]]; then
  FRAME_ARGS+=(--readme-dir "$README_DIR")
fi
"$PY_BIN" "$SCRIPT_DIR/frame_asc_screenshots.py" "${FRAME_ARGS[@]}"
echo "Framed App Store Connect screenshots are in: $FRAMED_DIR"
