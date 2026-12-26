#!/usr/bin/env bash
set -euo pipefail

# Talus App Store Connect screenshot pipeline. Captures each simulator target
# with capture-screenshots.sh, then frames the captures with the shared framer
# in andrew-bierman/.github (captions, backdrop and sizes from screenshots.json)
# and checks them with its check_screenshot_quality.py --asc. Framed PNGs go to
# docs/app-store/screenshots/<target>, the folders asc-submit uploads. Raw
# captures and scratch files stay under ~/.cache (never /tmp).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=apps/ios/scripts/lib/shared-screenshots.sh
. "$SCRIPT_DIR/lib/shared-screenshots.sh"

SPEC_PATH="${SPEC_PATH:-$SCRIPT_DIR/screenshots.json}"
CACHE_ROOT="${XDG_CACHE_HOME:-$HOME/.cache}/asc-screenshots/talus"
RAW_DIR="${RAW_DIR:-$CACHE_ROOT/raw}"
# Empty means the spec's output_dir (docs/app-store/screenshots).
FRAMED_DIR="${FRAMED_DIR:-}"
TARGETS="${TARGETS:-iphone-6-9,ipad-13}"
SKIP_CAPTURE=0
README_DIR=""
CAPTURE_ARGS=()

usage() {
  cat <<EOF
Usage: $0 [options]

Captures Talus on the newest simulator for each target and frames the results
as App Store Connect screenshots with captions, into docs/app-store/screenshots.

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

Environment: SPEC_PATH, RAW_DIR, FRAMED_DIR, TARGETS,
  ASC_SHARED_REF (shared framer branch, default main), ASC_SHARED_SCRIPTS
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

mkdir -p "$CACHE_ROOT/tmp" "$RAW_DIR"
export TMPDIR="$CACHE_ROOT/tmp"
SHARED_SCRIPTS="$(shared_screenshot_scripts)"
export ASC_SHARED_SCRIPTS="$SHARED_SCRIPTS"

if [[ "$SKIP_CAPTURE" -eq 0 ]]; then
  IFS=',' read -r -a TARGET_KEYS <<< "$TARGETS"
  for key in "${TARGET_KEYS[@]}"; do
    SPEC_PATH="$SPEC_PATH" "$SCRIPT_DIR/capture-screenshots.sh" --raw-only \
      --target "$key" --output "$RAW_DIR/$key" ${CAPTURE_ARGS[@]+"${CAPTURE_ARGS[@]}"}
  done
fi

FRAME_ARGS=(--input-dir "$RAW_DIR" --targets "$TARGETS")
if [[ -n "$FRAMED_DIR" ]]; then
  FRAME_ARGS+=(--output-dir "$FRAMED_DIR")
fi
if [[ -n "$README_DIR" ]]; then
  FRAME_ARGS+=(--readme-dir "$README_DIR")
fi
# Frames, then runs check_screenshot_quality.py --asc on the output directory.
"$SHARED_SCRIPTS/frame_screenshots.sh" "$SPEC_PATH" "${FRAME_ARGS[@]}"
echo "Framed App Store Connect screenshots are in: ${FRAMED_DIR:-the spec output_dir (docs/app-store/screenshots)}"
