#!/usr/bin/env bash
# Automated macOS / iOS Simulator offline playback proof for Issue #5.
#
# Usage:
#   bash apps/ios/scripts/verify-offline-playback.sh [options]
#
# Options:
#   --device <name>      iOS Simulator device name (default: "iPhone 17 Pro Max")
#   --udid <uuid>        Explicit Simulator UDID override
#   --pack <dir>         Trip pack directory to serve (default: reference-data/pilot/leadville-trip)
#   --library <dir>      Library directory to serve (default: reference-data/pilot/library)
#   --port <port>        Loopback port for local talus serve (default: 18090)
#   --output <dir>       Output directory for screenshot & SDK report
#                        (default: ~/.cache/talus-ios-offline-proof/artifacts)
#   --wait-seconds <n>   Seconds to wait for pack activation in Simulator (default: 60)
#   --skip-build         Reuse existing DerivedData build and skip xcodebuild
#   --dry-run            Validate configuration and exit without invoking Xcode/Simulator
#   -h, --help           Show this help message
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
IOS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$IOS_DIR/../.." && pwd)"

BUNDLE_ID="com.biermancollective.talus.app"
SIMULATOR_NAME="${SIMULATOR_NAME:-iPhone 17 Pro Max}"
SIMULATOR_UDID="${SIMULATOR_UDID:-}"
PACK_DIR="${TALUS_LEADVILLE_PACK_DIR:-$REPO_ROOT/reference-data/pilot/leadville-trip}"
LIBRARY_DIR="${TALUS_PILOT_LIBRARY_DIR:-$REPO_ROOT/reference-data/pilot/library}"
SERVE_PORT="${TALUS_SERVE_PORT:-18090}"
CACHE_ROOT="${XDG_CACHE_HOME:-$HOME/.cache}/talus-ios-offline-proof"
OUTPUT_DIR="${OUTPUT_DIR:-$CACHE_ROOT/artifacts}"
DERIVED_DATA="$CACHE_ROOT/DerivedData"
WAIT_SECONDS="${TALUS_WAIT_SECONDS:-60}"
SKIP_BUILD=0
DRY_RUN=0

usage() {
  sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --device)
      SIMULATOR_NAME="${2:?--device requires a simulator device name}"
      shift 2
      ;;
    --udid)
      SIMULATOR_UDID="${2:?--udid requires a simulator UDID}"
      shift 2
      ;;
    --pack)
      PACK_DIR="${2:?--pack requires a directory path}"
      shift 2
      ;;
    --library)
      LIBRARY_DIR="${2:?--library requires a directory path}"
      shift 2
      ;;
    --port)
      SERVE_PORT="${2:?--port requires a port number}"
      shift 2
      ;;
    --output)
      OUTPUT_DIR="${2:?--output requires a directory path}"
      shift 2
      ;;
    --wait-seconds)
      WAIT_SECONDS="${2:?--wait-seconds requires an integer}"
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

# Never use /tmp; keep temporary data in SSD cache.
case "${TMPDIR:-}" in
  ""|/tmp|/tmp/*)
    export TMPDIR="$CACHE_ROOT/tmp"
    ;;
esac

if [ "$DRY_RUN" -eq 1 ]; then
  echo "Dry-run validated (iOS Simulator offline playback proof):"
  echo "  BUNDLE_ID=$BUNDLE_ID"
  echo "  SIMULATOR_NAME=$SIMULATOR_NAME"
  echo "  SIMULATOR_UDID=${SIMULATOR_UDID:-<auto-discover>}"
  echo "  PACK_DIR=$PACK_DIR"
  echo "  LIBRARY_DIR=$LIBRARY_DIR"
  echo "  SERVE_URL=http://127.0.0.1:$SERVE_PORT/trip-pack/manifest.json"
  echo "  OUTPUT_DIR=$OUTPUT_DIR"
  echo "  TMPDIR=$TMPDIR"
  exit 0
fi

XCODEBUILD_CMD="${XCODEBUILD_BIN:-xcodebuild}"
for tool in swift xcrun "$XCODEBUILD_CMD" xcodegen python3; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "ERROR: Required macOS tool '$tool' is not installed." >&2
    exit 1
  fi
done

mkdir -p "$TMPDIR" "$OUTPUT_DIR" "$DERIVED_DATA"

echo "==> Running Swift 6 TalusPackCoreTests (including Issue #5 OfflinePlaybackProofTests)..."
(
  cd "$IOS_DIR"
  if [ -f "$PACK_DIR/manifest.json" ]; then
    export TALUS_LEADVILLE_PACK_DIR="$PACK_DIR"
  fi
  nice -n 10 swift test
)

if [ -z "$SIMULATOR_UDID" ]; then
  SIMULATOR_UDID="$(python3 - "$SIMULATOR_NAME" <<'PY'
import json, subprocess, sys
target = sys.argv[1]
raw = subprocess.check_output(["xcrun", "simctl", "list", "devices", "available", "-j"], text=True)
devices = json.loads(raw).get("devices", {})
candidates = []
for runtime, items in devices.items():
    if "iOS" not in runtime:
        continue
    for d in items:
        if d.get("isAvailable") and d.get("name") == target:
            candidates.append((runtime, d.get("state", ""), d["udid"]))
if not candidates:
    raise SystemExit(f"ERROR: No available iOS Simulator named '{target}'.")
candidates.sort(key=lambda item: (item[1] == "Booted", item[0]), reverse=True)
print(candidates[0][2])
PY
  )"
fi

SIMULATOR_RUNTIME="$(python3 - "$SIMULATOR_UDID" <<'PY'
import json, subprocess, sys
udid = sys.argv[1]
raw = subprocess.check_output(["xcrun", "simctl", "list", "devices", "-j"], text=True)
for runtime, items in json.loads(raw).get("devices", {}).items():
    for d in items:
        if d.get("udid") == udid:
            print(runtime)
            raise SystemExit(0)
print("unknown")
PY
)"

WAS_BOOTED=0
if xcrun simctl list devices | grep "$SIMULATOR_UDID" | grep -q "(Booted)"; then
  WAS_BOOTED=1
fi

TALUS_PID=""
cleanup() {
  if [ -n "$TALUS_PID" ] && kill -0 "$TALUS_PID" 2>/dev/null; then
    kill "$TALUS_PID" 2>/dev/null || true
    wait "$TALUS_PID" 2>/dev/null || true
  fi
  xcrun simctl terminate "$SIMULATOR_UDID" "$BUNDLE_ID" >/dev/null 2>&1 || true
  if [ "$WAS_BOOTED" -eq 0 ]; then
    xcrun simctl shutdown "$SIMULATOR_UDID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

APP_BUNDLE="$DERIVED_DATA/Build/Products/Debug-iphonesimulator/TalusIOS.app"
if [ "$SKIP_BUILD" -eq 0 ] || [ ! -d "$APP_BUNDLE" ]; then
  echo "==> Generating TalusIOS.xcodeproj and building TalusIOS for Simulator..."
  (
    cd "$IOS_DIR"
    xcodegen generate
    nice -n 10 "$XCODEBUILD_CMD" \
      -project TalusIOS.xcodeproj \
      -scheme TalusIOS \
      -configuration Debug \
      -destination "platform=iOS Simulator,id=$SIMULATOR_UDID" \
      -derivedDataPath "$DERIVED_DATA" \
      -jobs 3 \
      CODE_SIGNING_ALLOWED=NO \
      build >/dev/null
  )
fi

if [ "$WAS_BOOTED" -eq 0 ]; then
  echo "==> Booting iOS Simulator $SIMULATOR_NAME ($SIMULATOR_UDID)..."
  xcrun simctl boot "$SIMULATOR_UDID"
fi
xcrun simctl bootstatus "$SIMULATOR_UDID" -b >/dev/null

xcrun simctl install "$SIMULATOR_UDID" "$APP_BUNDLE"

if [ -f "$PACK_DIR/manifest.json" ] && [ -d "$LIBRARY_DIR" ]; then
  TALUS_BIN="$REPO_ROOT/talus"
  if [ ! -x "$TALUS_BIN" ]; then
    TALUS_BIN="$CACHE_ROOT/talus-bin"
    echo "==> Building local talus server binary at $TALUS_BIN..."
    (
      cd "$REPO_ROOT"
      nice -n 10 env CGO_ENABLED=0 go build -trimpath -o "$TALUS_BIN" .
    )
  fi

  echo "==> Starting local talus serve on 127.0.0.1:$SERVE_PORT..."
  "$TALUS_BIN" serve \
    -listen "127.0.0.1:$SERVE_PORT" \
    -library "$LIBRARY_DIR" \
    -pack "$PACK_DIR" \
    -state "$CACHE_ROOT/talus-state" \
    >"$OUTPUT_DIR/talus-serve.log" 2>&1 &
  TALUS_PID=$!

  READY=0
  i=0
  while [ "$i" -lt 40 ]; do
    if curl -fsS "http://127.0.0.1:$SERVE_PORT/health" >/dev/null 2>&1; then
      READY=1
      break
    fi
    sleep 0.25
    i=$((i + 1))
  done
  if [ "$READY" -ne 1 ]; then
    echo "ERROR: talus serve did not become ready on 127.0.0.1:$SERVE_PORT" >&2
    exit 1
  fi

  echo "==> Launching TalusIOS against http://127.0.0.1:$SERVE_PORT/trip-pack/manifest.json..."
  SIMCTL_CHILD_TALUS_MANIFEST_URL="http://127.0.0.1:$SERVE_PORT/trip-pack/manifest.json" \
    xcrun simctl launch "$SIMULATOR_UDID" "$BUNDLE_ID" >/dev/null
else
  echo "==> Launching TalusIOS (no local pilot pack directory found; running app cold-start check)..."
  xcrun simctl launch "$SIMULATOR_UDID" "$BUNDLE_ID" >/dev/null
fi

DATA_CONTAINER="$(xcrun simctl get_app_container "$SIMULATOR_UDID" "$BUNDLE_ID" data)"
ACTIVE_POINTER="$DATA_CONTAINER/Library/Application Support/Talus/Packs/active"

ACTIVE_PACK_BEFORE=""
if [ -n "$TALUS_PID" ]; then
  echo "==> Waiting up to ${WAIT_SECONDS}s for verified active pack in Simulator storage..."
  waited=0
  while [ "$waited" -lt "$WAIT_SECONDS" ]; do
    if [ -s "$ACTIVE_POINTER" ]; then
      ACTIVE_PACK_BEFORE="$(tr -d '\r\n' < "$ACTIVE_POINTER")"
      break
    fi
    sleep 2
    waited=$((waited + 2))
  done

  echo "==> Disconnecting from local rig (stopping talus serve)..."
  kill "$TALUS_PID" 2>/dev/null || true
  wait "$TALUS_PID" 2>/dev/null || true
  TALUS_PID=""
fi

echo "==> Cold-restarting TalusIOS offline with Leadville search & integrity verification..."
xcrun simctl terminate "$SIMULATOR_UDID" "$BUNDLE_ID" >/dev/null 2>&1 || true
sleep 1
SIMCTL_CHILD_TALUS_INITIAL_SEARCH="Leadville" \
SIMCTL_CHILD_TALUS_RUN_INTEGRITY_ON_LAUNCH="1" \
  xcrun simctl launch "$SIMULATOR_UDID" "$BUNDLE_ID" >/dev/null
sleep 3

ACTIVE_PACK_AFTER=""
if [ -s "$ACTIVE_POINTER" ]; then
  ACTIVE_PACK_AFTER="$(tr -d '\r\n' < "$ACTIVE_POINTER")"
fi

SCREENSHOT_PATH="$OUTPUT_DIR/offline-playback-ios.png"
xcrun simctl io "$SIMULATOR_UDID" screenshot --type=png "$SCREENSHOT_PATH" >/dev/null

REPORT_PATH="$OUTPUT_DIR/device-report.txt"
{
  echo "Talus iOS Offline Playback Proof Report"
  echo "Timestamp:          $(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  echo "Git Commit:         $(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  echo "macOS Version:      $(sw_vers -productVersion 2>/dev/null || echo unknown) ($(sw_vers -buildVersion 2>/dev/null || echo unknown))"
  echo "Xcode Version:      $("$XCODEBUILD_CMD" -version | tr '\n' ' ' | sed 's/ *$//')"
  echo "Swift Version:      $(swift --version | head -n 1)"
  echo "Simulator Device:   $SIMULATOR_NAME ($SIMULATOR_UDID)"
  echo "Simulator Runtime:  $SIMULATOR_RUNTIME"
  echo "Active Pack Before: ${ACTIVE_PACK_BEFORE:-<none>}"
  echo "Active Pack After:  ${ACTIVE_PACK_AFTER:-<none>}"
  echo "Screenshot:         $SCREENSHOT_PATH"
} > "$REPORT_PATH"

cat "$REPORT_PATH"
