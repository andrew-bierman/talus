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
#   --port <port>        Loopback port for local talus serve (default: auto-selected free port)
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
SERVE_PORT="${TALUS_SERVE_PORT:-}"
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

pick_free_port() {
  python3 - <<'PY'
import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])
s.close()
PY
}

if [ -z "$SERVE_PORT" ]; then
  SERVE_PORT="$(pick_free_port)"
fi

if [ "$DRY_RUN" -eq 1 ]; then
  echo "Dry-run validated (iOS Simulator offline playback proof):"
  echo "  BUNDLE_ID=$BUNDLE_ID"
  echo "  SIMULATOR_NAME=$SIMULATOR_NAME"
  echo "  SIMULATOR_UDID=${SIMULATOR_UDID:-<auto-discover>}"
  echo "  TALUS_IOS_MAPLIBRE=${TALUS_IOS_MAPLIBRE:-1}"
  echo "  PACK_DIR=$PACK_DIR"
  echo "  LIBRARY_DIR=$LIBRARY_DIR"
  echo "  SERVE_URL=http://127.0.0.1:$SERVE_PORT/trip-pack/manifest.json"
  echo "  OUTPUT_DIR=$OUTPUT_DIR"
  echo "  TMPDIR=$TMPDIR"
  exit 0
fi

if [ ! -f "$PACK_DIR/manifest.json" ]; then
  echo "ERROR: Trip pack manifest not found at $PACK_DIR/manifest.json" >&2
  exit 1
fi
if [ ! -d "$LIBRARY_DIR" ]; then
  echo "ERROR: Library directory not found at $LIBRARY_DIR" >&2
  exit 1
fi

XCODEBUILD_CMD="${XCODEBUILD_BIN:-xcodebuild}"
for tool in swift xcrun "$XCODEBUILD_CMD" xcodegen curl python3; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "ERROR: Required macOS tool '$tool' is not installed." >&2
    exit 1
  fi
done

mkdir -p "$TMPDIR" "$OUTPUT_DIR" "$DERIVED_DATA"

echo "==> Running Swift 6 TalusPackCoreTests (including Issue #5 OfflinePlaybackProofTests)..."
(
  cd "$IOS_DIR"
  export TALUS_LEADVILLE_PACK_DIR="$PACK_DIR"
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
stop_process_bounded() {
  pid="$1"
  if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  kill "$pid" 2>/dev/null || true
  waited=0
  while [ "$waited" -lt 10 ] && kill -0 "$pid" 2>/dev/null; do
    sleep 1
    waited=$((waited + 1))
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -9 "$pid" 2>/dev/null || true
  fi
  wait "$pid" 2>/dev/null || true
}

cleanup() {
  stop_process_bounded "$TALUS_PID"
  xcrun simctl terminate "$SIMULATOR_UDID" "$BUNDLE_ID" >/dev/null 2>&1 || true
  if [ "$WAS_BOOTED" -eq 0 ]; then
    xcrun simctl shutdown "$SIMULATOR_UDID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

APP_BUNDLE="$DERIVED_DATA/Build/Products/Debug-iphonesimulator/TalusIOS.app"
if [ "$SKIP_BUILD" -eq 0 ] || [ ! -d "$APP_BUNDLE" ]; then
  echo "==> Generating TalusIOS.xcodeproj and building TalusIOS for Simulator (TALUS_IOS_MAPLIBRE=${TALUS_IOS_MAPLIBRE:-1})..."
  (
    cd "$IOS_DIR"
    export TALUS_IOS_MAPLIBRE="${TALUS_IOS_MAPLIBRE:-1}"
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

# Ensure a clean Simulator app container with zero stale pack state.
xcrun simctl uninstall "$SIMULATOR_UDID" "$BUNDLE_ID" >/dev/null 2>&1 || true
xcrun simctl install "$SIMULATOR_UDID" "$APP_BUNDLE"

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
  if ! kill -0 "$TALUS_PID" 2>/dev/null; then
    echo "ERROR: talus serve exited prematurely before becoming ready:" >&2
    cat "$OUTPUT_DIR/talus-serve.log" >&2 || true
    exit 1
  fi
  if curl -fsS "http://127.0.0.1:$SERVE_PORT/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.25
  i=$((i + 1))
done
if [ "$READY" -ne 1 ]; then
  echo "ERROR: talus serve did not become ready on 127.0.0.1:$SERVE_PORT:" >&2
  cat "$OUTPUT_DIR/talus-serve.log" >&2 || true
  exit 1
fi

SERVED_MANIFEST="$OUTPUT_DIR/served-manifest.json"
curl -fsS "http://127.0.0.1:$SERVE_PORT/trip-pack/manifest.json" -o "$SERVED_MANIFEST"

echo "==> Launching TalusIOS with auto-download against http://127.0.0.1:$SERVE_PORT/trip-pack/manifest.json..."
SIMCTL_CHILD_TALUS_MANIFEST_URL="http://127.0.0.1:$SERVE_PORT/trip-pack/manifest.json" \
SIMCTL_CHILD_TALUS_AUTO_DOWNLOAD="1" \
  xcrun simctl launch "$SIMULATOR_UDID" "$BUNDLE_ID" >/dev/null

DATA_CONTAINER="$(xcrun simctl get_app_container "$SIMULATOR_UDID" "$BUNDLE_ID" data)"
PACKS_ROOT="$DATA_CONTAINER/Library/Application Support/Talus/Packs"
ACTIVE_POINTER="$PACKS_ROOT/active"

echo "==> Waiting up to ${WAIT_SECONDS}s for verified active pack in Simulator storage..."
ACTIVE_PACK_BEFORE=""
waited=0
while [ "$waited" -lt "$WAIT_SECONDS" ]; do
  if [ -s "$ACTIVE_POINTER" ]; then
    ACTIVE_PACK_BEFORE="$(tr -d '\r\n' < "$ACTIVE_POINTER")"
    if [ -n "$ACTIVE_PACK_BEFORE" ]; then
      break
    fi
  fi
  sleep 2
  waited=$((waited + 2))
done

echo "==> Disconnecting from local rig (stopping talus serve)..."
stop_process_bounded "$TALUS_PID"
TALUS_PID=""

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

VERIFICATION_OK=0
if [ -n "$ACTIVE_PACK_BEFORE" ] && [ "$ACTIVE_PACK_BEFORE" = "$ACTIVE_PACK_AFTER" ]; then
  if python3 - "$SERVED_MANIFEST" "$PACKS_ROOT/$ACTIVE_PACK_AFTER" "$ACTIVE_PACK_AFTER" <<'PY'
import hashlib, json, pathlib, sys

served_path = pathlib.Path(sys.argv[1])
pack_dir = pathlib.Path(sys.argv[2])
active_id = sys.argv[3]

manifest_file = pack_dir / "manifest.json"
if not manifest_file.is_file():
    raise SystemExit("Installed manifest.json missing")
raw_installed = manifest_file.read_bytes()
if hashlib.sha256(raw_installed).hexdigest() != active_id:
    raise SystemExit("Active pack ID does not match SHA-256 of canonical installed manifest.json")

served = json.loads(served_path.read_text(encoding="utf-8"))
installed = json.loads(raw_installed.decode("utf-8"))
if installed.get("map", {}).get("sha256") != served.get("map", {}).get("sha256"):
    raise SystemExit("Installed map SHA-256 differs from served manifest")

for expected in served.get("files", []):
    asset = pack_dir / expected["name"]
    if not asset.is_file():
        raise SystemExit(f"Missing installed asset: {expected['name']}")
    raw = asset.read_bytes()
    if len(raw) != expected["bytes"] or hashlib.sha256(raw).hexdigest() != expected["sha256"]:
        raise SystemExit(f"On-disk asset failed digest/size verification: {expected['name']}")
PY
  then
    VERIFICATION_OK=1
  fi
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
  echo "Assets Verified:    $VERIFICATION_OK"
  echo "Screenshot:         $SCREENSHOT_PATH"
} > "$REPORT_PATH"

cat "$REPORT_PATH"

if [ "$VERIFICATION_OK" -ne 1 ]; then
  echo "ERROR: iOS offline playback proof assertions failed (see $REPORT_PATH)." >&2
  exit 1
fi
