#!/usr/bin/env bash
# Automated macOS / iOS Simulator offline playback proof for Issue #5.
#
# Builds TalusIOS, downloads the trip pack from a local talus serve through a throttled loopback relay,
# kills the app mid-transfer, relaunches it to resume over HTTP Range, stops the server, and relaunches
# offline. The app's TALUS_PROOF_REPORT file must show the resume offset, deep integrity verification,
# Leadville search hits and features rendered from the local map.pmtiles.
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
#   --wait-seconds <n>   Seconds to wait for each app stage in Simulator (default: 60)
#   --throttle <bytes>   Relay rate in bytes/second before the interruption (default: 262144)
#   --interrupt-at <n>   Staged map.pmtiles bytes that trigger the interruption (default: 524288)
#   --skip-build         Reuse existing DerivedData build and skip xcodebuild
#   --skip-unit-tests    Skip the Swift 6 TalusPackCoreTests suite (it runs in CI)
#   --dry-run            Validate configuration and exit without invoking Xcode/Simulator
#   --self-test          Look up a staged partial map in a fixture directory and exit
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
THROTTLE_BYTES_PER_SECOND="${TALUS_RELAY_THROTTLE:-262144}"
INTERRUPT_AFTER_BYTES="${TALUS_INTERRUPT_AFTER_BYTES:-524288}"
SKIP_BUILD=0
SKIP_UNIT_TESTS=0
DRY_RUN=0
SELF_TEST=0

usage() {
  sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'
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
    --throttle)
      THROTTLE_BYTES_PER_SECOND="${2:?--throttle requires bytes per second}"
      shift 2
      ;;
    --interrupt-at)
      INTERRUPT_AFTER_BYTES="${2:?--interrupt-at requires a byte count}"
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --skip-unit-tests)
      SKIP_UNIT_TESTS=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --self-test)
      SELF_TEST=1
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

first_line() {
  local nl="
"
  printf '%s' "${1%%"$nl"*}"
}

first_partial_map() {
  # A pipe to head exits 141 under pipefail while find is still writing,
  # and a missing packs directory makes find itself exit 1. Either one
  # aborts the interrupt wait. Take the first path after find finishes.
  local found=""
  found="$(find "$1" -maxdepth 2 -path '*.partial/map.pmtiles' 2>/dev/null || true)"
  first_line "$found"
}

capture_partial_map() {
  set +e
  LOOKUP_PATH="$(
    set -euo pipefail
    first_partial_map "$1"
  )"
  LOOKUP_STATUS=$?
  set -e
}

proof_field_from() {
  # Prints one field of a proof report JSON file, or nothing when missing.
  python3 - "$1" "$2" <<'PY' 2>/dev/null || true
import json, sys
try:
    report = json.load(open(sys.argv[1]))
except (OSError, ValueError):
    raise SystemExit(0)
value = report.get(sys.argv[2])
if sys.argv[2] == "renderedFeatureCount":
    value = sum((report.get("renderedFeaturesByLayer") or {}).values())
if value is not None:
    print(str(value).lower() if isinstance(value, bool) else value)
PY
}

resume_evidence_valid() {
  local interrupt_ok="$1"
  local active_pack="$2"
  local interrupted_bytes="$3"
  local resume_start_bytes="$4"
  local proxy_log="$5"
  local range_line=""
  [ "$interrupt_ok" -eq 1 ] || return 1
  [ -n "$active_pack" ] || return 1
  [ -n "$resume_start_bytes" ] || return 1
  [ "$resume_start_bytes" -ge "$interrupted_bytes" ] 2>/dev/null || return 1
  [ -f "$proxy_log" ] || return 1
  range_line="$(grep -E "GET /trip-pack/map\.pmtiles status=206 range=bytes=${resume_start_bytes}-$" "$proxy_log" | head -n 1 || true)"
  [ -n "$range_line" ]
}

offline_report_valid() {
  local report_path="$1"
  local previous_launch_id="$2"
  local expected_pack_id="$3"
  local require_render="${4:-0}"
  local launch_id active_pack integrity integrity_error transfer_error search_count search_top rendered_count
  [ -f "$report_path" ] || return 1
  launch_id="$(proof_field_from "$report_path" launchID)"
  active_pack="$(proof_field_from "$report_path" activePackID)"
  integrity="$(proof_field_from "$report_path" integrityVerified)"
  integrity_error="$(proof_field_from "$report_path" integrityError)"
  transfer_error="$(proof_field_from "$report_path" transferError)"
  search_count="$(proof_field_from "$report_path" searchResultCount)"
  search_top="$(proof_field_from "$report_path" searchTopResult)"
  rendered_count="$(proof_field_from "$report_path" renderedFeatureCount)"
  [ -n "$launch_id" ] && [ "$launch_id" != "$previous_launch_id" ] || return 1
  [ -n "$expected_pack_id" ] && [ "$active_pack" = "$expected_pack_id" ] || return 1
  [ "$integrity" = "true" ] || return 1
  [ -z "$integrity_error" ] && [ -z "$transfer_error" ] || return 1
  [ -n "$search_count" ] && [ "$search_count" -gt 0 ] 2>/dev/null || return 1
  case "$search_top" in
    *Leadville*|*leadville*) ;;
    *) return 1 ;;
  esac
  if [ "$require_render" = "1" ]; then
    [ -n "$rendered_count" ] && [ "$rendered_count" -gt 0 ] 2>/dev/null || return 1
  fi
  return 0
}

# CoreSimulator can answer with a partial or empty payload while another
# simulator job restarts the service. Read the device list once, retry, and
# keep a transient hiccup from failing a whole proof run.
simctl_devices_file() {
  local out="$1"
  local attempt=0
  local attempts="${SIMCTL_LIST_ATTEMPTS:-4}"
  local pause="${SIMCTL_LIST_RETRY_SECONDS:-2}"
  while [ "$attempt" -lt "$attempts" ]; do
    if xcrun simctl list devices -j > "$out.tmp" 2>/dev/null && [ -s "$out.tmp" ] \
      && python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$out.tmp" 2>/dev/null; then
      mv "$out.tmp" "$out"
      return 0
    fi
    rm -f "$out.tmp"
    attempt=$((attempt + 1))
    [ "$attempt" -ge "$attempts" ] || sleep "$pause"
  done
  return 1
}

run_simctl_listing_self_test() {
  local root="$CACHE_ROOT/simctl-self-test"
  local bin_dir="$root/bin"
  local count_file="$root/count"
  rm -rf "$root"
  mkdir -p "$bin_dir"
  # A service that answers with a partial payload twice, then with valid JSON,
  # must be retried rather than failing the run.
  cat > "$bin_dir/xcrun" <<'SH'
#!/bin/sh
count_file="$SIMCTL_TEST_COUNT"
count=0
[ -f "$count_file" ] && count=$(cat "$count_file")
count=$((count + 1))
printf '%s' "$count" > "$count_file"
if [ "$count" -lt 3 ]; then
  printf 'CoreSimulator is busy'
  exit 0
fi
printf '{"devices": {}}'
SH
  chmod +x "$bin_dir/xcrun"
  if ! SIMCTL_TEST_COUNT="$count_file" PATH="$bin_dir:$PATH" \
    SIMCTL_LIST_ATTEMPTS=4 SIMCTL_LIST_RETRY_SECONDS=0 simctl_devices_file "$root/devices.json"; then
    echo "a partial simulator listing was not retried" >&2
    rm -rf "$root"
    exit 1
  fi
  if [ ! -f "$root/devices.json" ]; then
    echo "the retried simulator listing was not written" >&2
    rm -rf "$root"
    exit 1
  fi
  # A service that never answers with JSON must fail rather than write a broken file.
  cat > "$bin_dir/xcrun" <<'SH'
#!/bin/sh
printf 'CoreSimulator is busy'
SH
  chmod +x "$bin_dir/xcrun"
  if PATH="$bin_dir:$PATH" SIMCTL_LIST_ATTEMPTS=2 SIMCTL_LIST_RETRY_SECONDS=0 \
    simctl_devices_file "$root/broken.json"; then
    echo "an unreadable simulator listing was accepted" >&2
    rm -rf "$root"
    exit 1
  fi
  if [ -f "$root/broken.json" ]; then
    echo "a broken simulator listing was written" >&2
    rm -rf "$root"
    exit 1
  fi
  rm -rf "$root"
}
run_partial_map_self_test() {
  local root="$CACHE_ROOT/lookup-self-test"
  local many="$root/many"
  local n=0
  local listed=""
  local want=""
  local proxy_log="$root/proxy.log"
  local report_ok="$root/report-ok.json"
  local report_bad="$root/report-bad.json"
  rm -rf "$root"
  mkdir -p "$root/only.partial" "$root/empty-packs" "$many"
  printf 'pmtiles' > "$root/only.partial/map.pmtiles"
  while [ "$n" -lt 100 ]; do
    mkdir -p "$many/p$n.partial"
    printf 'pmtiles' > "$many/p$n.partial/map.pmtiles"
    n=$((n + 1))
  done

  capture_partial_map "$root"
  if [ "$LOOKUP_STATUS" -ne 0 ] || [ "$LOOKUP_PATH" != "$root/only.partial/map.pmtiles" ]; then
    echo "single partial map lookup status=$LOOKUP_STATUS path='${LOOKUP_PATH:-<empty>}'" >&2
    rm -rf "$root"
    exit 1
  fi

  listed="$(find "$many" -maxdepth 2 -path '*.partial/map.pmtiles' 2>/dev/null || true)"
  want=""
  while IFS= read -r want; do
    break
  done <<EOF
$listed
EOF
  capture_partial_map "$many"
  if [ "$LOOKUP_STATUS" -ne 0 ] || [ "$LOOKUP_PATH" != "$want" ] || [ ! -f "$LOOKUP_PATH" ]; then
    echo "partial map lookup failed with status $LOOKUP_STATUS" >&2
    rm -rf "$root"
    exit 1
  fi

  capture_partial_map "$root/empty-packs"
  if [ "$LOOKUP_STATUS" -ne 0 ] || [ -n "$LOOKUP_PATH" ]; then
    echo "empty packs root status=$LOOKUP_STATUS path='${LOOKUP_PATH:-<empty>}'" >&2
    rm -rf "$root"
    exit 1
  fi

  capture_partial_map "$root/missing"
  if [ "$LOOKUP_STATUS" -ne 0 ] || [ -n "$LOOKUP_PATH" ]; then
    echo "missing packs root status=$LOOKUP_STATUS path='${LOOKUP_PATH:-<empty>}'" >&2
    rm -rf "$root"
    exit 1
  fi

  printf 'GET /trip-pack/map.pmtiles status=206 range=bytes=524288-\n' > "$proxy_log"
  if ! resume_evidence_valid 1 "abc123" 524288 524288 "$proxy_log"; then
    echo "valid resume evidence was rejected" >&2
    rm -rf "$root"
    exit 1
  fi
  if resume_evidence_valid 1 "abc123" 524288 262144 "$proxy_log"; then
    echo "short resume offset was accepted" >&2
    rm -rf "$root"
    exit 1
  fi
  if resume_evidence_valid 1 "abc123" 524288 524288 "$root/missing.log"; then
    echo "missing proxy log was accepted" >&2
    rm -rf "$root"
    exit 1
  fi

  cat > "$report_ok" <<'JSON'
{"activePackID":"pack-sha","integrityVerified":true,"launchID":"launch-2","renderedFeaturesByLayer":{"roads":4},"searchQuery":"Leadville","searchResultCount":3,"searchTopResult":"Leadville","transferCompleted":false}
JSON
  if ! offline_report_valid "$report_ok" "launch-1" "pack-sha" 1; then
    echo "valid offline proof report was rejected" >&2
    rm -rf "$root"
    exit 1
  fi
  if offline_report_valid "$report_ok" "launch-2" "pack-sha" 1; then
    echo "stale launchID was accepted" >&2
    rm -rf "$root"
    exit 1
  fi
  if offline_report_valid "$report_ok" "launch-1" "other-pack" 1; then
    echo "mismatched activePackID was accepted" >&2
    rm -rf "$root"
    exit 1
  fi

  cat > "$report_bad" <<'JSON'
{"activePackID":"pack-sha","integrityVerified":true,"launchID":"launch-2","renderedFeaturesByLayer":{"roads":0},"searchQuery":"Leadville","searchResultCount":1,"searchTopResult":"Leadville","transferCompleted":false}
JSON
  if offline_report_valid "$report_bad" "launch-1" "pack-sha" 1; then
    echo "zero rendered features was accepted when render required" >&2
    rm -rf "$root"
    exit 1
  fi
  if ! offline_report_valid "$report_bad" "launch-1" "pack-sha" 0; then
    echo "search sheet report without render requirement was rejected" >&2
    rm -rf "$root"
    exit 1
  fi

  cat > "$report_bad" <<'JSON'
{"activePackID":"pack-sha","integrityVerified":true,"launchID":"launch-2","renderedFeaturesByLayer":{"roads":2},"searchQuery":"Leadville","searchResultCount":1,"searchTopResult":"Twin Lakes","transferCompleted":false}
JSON
  if offline_report_valid "$report_bad" "launch-1" "pack-sha" 1; then
    echo "non-Leadville search result was accepted" >&2
    rm -rf "$root"
    exit 1
  fi

  cat > "$report_bad" <<'JSON'
{"activePackID":"pack-sha","integrityError":"checksum mismatch","integrityVerified":true,"launchID":"launch-2","renderedFeaturesByLayer":{"roads":2},"searchQuery":"Leadville","searchResultCount":1,"searchTopResult":"Leadville","transferCompleted":false}
JSON
  if offline_report_valid "$report_bad" "launch-1" "pack-sha" 1; then
    echo "report with integrityError was accepted" >&2
    rm -rf "$root"
    exit 1
  fi

  run_simctl_listing_self_test

  rm -rf "$root"
  echo "iOS offline proof self-test passed"
}

if [ "$SELF_TEST" -eq 1 ]; then
  run_partial_map_self_test
  exit 0
fi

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
  echo "  THROTTLE_BYTES_PER_SECOND=$THROTTLE_BYTES_PER_SECOND"
  echo "  INTERRUPT_AFTER_BYTES=$INTERRUPT_AFTER_BYTES"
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
if ! xcrun --sdk watchos --show-sdk-version >/dev/null 2>&1; then
  echo "ERROR: TalusIOS embeds the watch app. Install its platform with 'xcodebuild -downloadPlatform watchOS'." >&2
  exit 1
fi

mkdir -p "$TMPDIR" "$OUTPUT_DIR" "$DERIVED_DATA"

if [ "$SKIP_UNIT_TESTS" -eq 0 ]; then
  echo "==> Running Swift 6 TalusPackCoreTests (including Issue #5 OfflinePlaybackProofTests)..."
  (
    cd "$IOS_DIR"
    export TALUS_LEADVILLE_PACK_DIR="$PACK_DIR"
    nice -n 10 swift test
  )
else
  echo "==> Skipping the Swift 6 unit suite (--skip-unit-tests; it runs in CI)."
fi

DEVICES_JSON="$CACHE_ROOT/simctl-devices.json"
if ! simctl_devices_file "$DEVICES_JSON"; then
  echo "ERROR: Could not read the iOS Simulator device list." >&2
  exit 1
fi

if [ -z "$SIMULATOR_UDID" ]; then
  SIMULATOR_UDID="$(python3 - "$SIMULATOR_NAME" "$DEVICES_JSON" <<'PY'
import json, sys
target = sys.argv[1]
devices = json.load(open(sys.argv[2])).get("devices", {})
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

SIMULATOR_RUNTIME="$(python3 - "$SIMULATOR_UDID" "$DEVICES_JSON" <<'PY'
import json, sys
udid = sys.argv[1]
devices = json.load(open(sys.argv[2])).get("devices", {})
for runtime, items in devices.items():
    for d in items:
        if d.get("udid") == udid:
            print(runtime)
            raise SystemExit(0)
print("unknown")
PY
)"

# An explicit --udid names a device that may not be the default --device, so
# report the name the Simulator actually has for that UDID.
SIMULATOR_RESOLVED_NAME="$(python3 - "$SIMULATOR_UDID" "$DEVICES_JSON" <<'PY'
import json, sys
udid = sys.argv[1]
devices = json.load(open(sys.argv[2])).get("devices", {})
for runtime, items in devices.items():
    for d in items:
        if d.get("udid") == udid:
            print(d.get("name") or "unknown")
            raise SystemExit(0)
print("unknown")
PY
)"
if [ "$SIMULATOR_RESOLVED_NAME" = "unknown" ]; then
  SIMULATOR_RESOLVED_NAME="$SIMULATOR_NAME"
fi

WAS_BOOTED=0
if xcrun simctl list devices | grep "$SIMULATOR_UDID" | grep -q "(Booted)"; then
  WAS_BOOTED=1
fi

TALUS_PID=""
PROXY_PID=""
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
  stop_process_bounded "$PROXY_PID"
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
  echo "==> Booting iOS Simulator $SIMULATOR_RESOLVED_NAME ($SIMULATOR_UDID)..."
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

# The rig is reached through a throttling loopback relay so the transfer can be interrupted mid-file.
# The relay forwards Range/If-Match headers unchanged and logs each request for the resume assertion.
PROXY_PORT="$(pick_free_port)"
PROXY_LOG="$OUTPUT_DIR/rig-relay.log"
RATE_FILE="$CACHE_ROOT/rig-relay-rate"
printf '%s\n' "$THROTTLE_BYTES_PER_SECOND" > "$RATE_FILE"
: > "$PROXY_LOG"
python3 - "$SERVE_PORT" "$PROXY_PORT" "$RATE_FILE" "$PROXY_LOG" >"$OUTPUT_DIR/rig-relay.stderr" 2>&1 <<'PY' &
import http.client, http.server, sys, threading, time

upstream_port, listen_port, rate_file, log_path = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3], sys.argv[4]
log_lock = threading.Lock()
forward = ("Range", "If-Match", "If-None-Match", "Accept", "Accept-Encoding")
hop_by_hop = {"connection", "transfer-encoding", "keep-alive"}

def rate():
    try:
        return int(open(rate_file).read().strip() or "0")
    except (OSError, ValueError):
        return 0

class Relay(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def relay(self, send_body):
        upstream = http.client.HTTPConnection("127.0.0.1", upstream_port, timeout=30)
        headers = {k: self.headers[k] for k in forward if self.headers.get(k)}
        upstream.request(self.command, self.path, headers=headers)
        resp = upstream.getresponse()
        with log_lock, open(log_path, "a") as log:
            log.write(f"{self.command} {self.path} status={resp.status} range={self.headers.get('Range', '-')}\n")
        self.send_response(resp.status)
        for key, value in resp.getheaders():
            if key.lower() not in hop_by_hop:
                self.send_header(key, value)
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        if not send_body:
            return
        try:
            while True:
                chunk = resp.read(16384)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
                limit = rate()
                if limit > 0:
                    time.sleep(len(chunk) / limit)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            upstream.close()

    def do_GET(self):
        self.relay(True)

    def do_HEAD(self):
        self.relay(False)

http.server.ThreadingHTTPServer(("127.0.0.1", listen_port), Relay).serve_forever()
PY
PROXY_PID=$!

i=0
until curl -fsS "http://127.0.0.1:$PROXY_PORT/health" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -ge 40 ] || ! kill -0 "$PROXY_PID" 2>/dev/null; then
    echo "ERROR: rig relay did not start on 127.0.0.1:$PROXY_PORT:" >&2
    cat "$OUTPUT_DIR/rig-relay.stderr" >&2 || true
    exit 1
  fi
  sleep 0.25
done

MANIFEST_URL="http://127.0.0.1:$PROXY_PORT/trip-pack/manifest.json"
MAP_BYTES="$(python3 -c 'import json,sys; print(next(f["bytes"] for f in json.load(open(sys.argv[1]))["files"] if f["name"] == "map.pmtiles"))' "$SERVED_MANIFEST")"

launch_app() {
  # Extra KEY=VALUE arguments become SIMCTL_CHILD_ environment for the launched app.
  xcrun simctl terminate "$SIMULATOR_UDID" "$BUNDLE_ID" >/dev/null 2>&1 || true
  sleep 1
  env SIMCTL_CHILD_TALUS_PROOF_REPORT=1 "$@" xcrun simctl launch "$SIMULATOR_UDID" "$BUNDLE_ID" >/dev/null
}

proof_field() {
  proof_field_from "$PROOF_REPORT" "$1"
}

DATA_CONTAINER="$(xcrun simctl get_app_container "$SIMULATOR_UDID" "$BUNDLE_ID" data)"
TALUS_ROOT="$DATA_CONTAINER/Library/Application Support/Talus"
PACKS_ROOT="$TALUS_ROOT/Packs"
ACTIVE_POINTER="$PACKS_ROOT/active"
PROOF_REPORT="$TALUS_ROOT/offline-proof.json"

echo "==> Launching TalusIOS with auto-download against $MANIFEST_URL (relay throttled to ${THROTTLE_BYTES_PER_SECOND} B/s)..."
launch_app SIMCTL_CHILD_TALUS_MANIFEST_URL="$MANIFEST_URL" SIMCTL_CHILD_TALUS_AUTO_DOWNLOAD=1

echo "==> Interrupting the transfer once map.pmtiles has at least $INTERRUPT_AFTER_BYTES staged bytes..."
STAGED_MAP_BYTES=0
waited=0
while [ "$waited" -lt "$((WAIT_SECONDS * 4))" ]; do
  partial_map="$(first_partial_map "$PACKS_ROOT")"
  if [ -n "$partial_map" ]; then
    STAGED_MAP_BYTES="$(stat -f %z "$partial_map")"
    if [ "$STAGED_MAP_BYTES" -ge "$INTERRUPT_AFTER_BYTES" ]; then
      break
    fi
  fi
  sleep 0.25
  waited=$((waited + 1))
done
xcrun simctl terminate "$SIMULATOR_UDID" "$BUNDLE_ID" >/dev/null 2>&1 || true
sleep 1
partial_map="$(first_partial_map "$PACKS_ROOT")"
INTERRUPTED_MAP_BYTES="$( [ -n "$partial_map" ] && stat -f %z "$partial_map" || echo 0)"
INTERRUPT_OK=0
if [ "$INTERRUPTED_MAP_BYTES" -gt 0 ] && [ "$INTERRUPTED_MAP_BYTES" -lt "$MAP_BYTES" ] && [ ! -s "$ACTIVE_POINTER" ]; then
  INTERRUPT_OK=1
fi
echo "    app terminated with $INTERRUPTED_MAP_BYTES of $MAP_BYTES map bytes staged; active pack pointer present: $([ -s "$ACTIVE_POINTER" ] && echo yes || echo no)"

echo "==> Relaunching TalusIOS to resume the transfer over HTTP Range (relay unthrottled)..."
printf '0\n' > "$RATE_FILE"
launch_app SIMCTL_CHILD_TALUS_MANIFEST_URL="$MANIFEST_URL" SIMCTL_CHILD_TALUS_AUTO_DOWNLOAD=1

echo "==> Waiting up to ${WAIT_SECONDS}s for verified active pack in Simulator storage..."
ACTIVE_PACK_BEFORE=""
waited=0
while [ "$waited" -lt "$WAIT_SECONDS" ]; do
  if [ -s "$ACTIVE_POINTER" ] && [ "$(proof_field transferCompleted)" = "true" ]; then
    ACTIVE_PACK_BEFORE="$(tr -d '\r\n' < "$ACTIVE_POINTER")"
    break
  fi
  if [ -n "$(proof_field transferError)" ]; then
    echo "ERROR: transfer failed in the app: $(proof_field transferError)" >&2
    break
  fi
  sleep 2
  waited=$((waited + 2))
done
cp "$PROOF_REPORT" "$OUTPUT_DIR/proof-resume.json" 2>/dev/null || true
RESUME_START_BYTES="$(proof_field transferStartBytes)"
RESUME_RANGE_LINE="$(grep -E "GET /trip-pack/map\.pmtiles status=206 range=bytes=${RESUME_START_BYTES:-x}-$" "$PROXY_LOG" | head -n 1 || true)"
RESUME_OK=0
if resume_evidence_valid "$INTERRUPT_OK" "$ACTIVE_PACK_BEFORE" "$INTERRUPTED_MAP_BYTES" "$RESUME_START_BYTES" "$PROXY_LOG"; then
  RESUME_OK=1
fi
PARTIAL_CLEAN_OK=0
if [ -z "$(first_partial_map "$PACKS_ROOT")" ]; then
  PARTIAL_CLEAN_OK=1
fi
echo "    resumed from byte ${RESUME_START_BYTES:-<none>}; relay saw: ${RESUME_RANGE_LINE:-<no matching 206 Range request>}; partial cleaned: $PARTIAL_CLEAN_OK"

VERIFICATION_OK=0
if [ -n "$ACTIVE_PACK_BEFORE" ] && python3 - "$SERVED_MANIFEST" "$PACKS_ROOT/$ACTIVE_PACK_BEFORE" "$ACTIVE_PACK_BEFORE" <<'PY'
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

echo "==> Disconnecting from local rig (stopping relay and talus serve)..."
stop_process_bounded "$PROXY_PID"
PROXY_PID=""
stop_process_bounded "$TALUS_PID"
TALUS_PID=""
RIG_OFFLINE=1
for port in "$SERVE_PORT" "$PROXY_PORT"; do
  if curl -fsS --max-time 2 "http://127.0.0.1:$port/health" >/dev/null 2>&1; then
    RIG_OFFLINE=0
  fi
done

# wait_for_offline_proof <label>: polls this launch's report until search, integrity and render all succeed.
wait_for_offline_proof() {
  local require_render=0
  if [ "${1:-}" = "render" ]; then
    require_render=1
  fi
  waited=0
  while [ "$waited" -lt "$WAIT_SECONDS" ]; do
    if offline_report_valid "$PROOF_REPORT" "$PREVIOUS_LAUNCH_ID" "$ACTIVE_PACK_BEFORE" "$require_render"; then
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
  return 1
}

echo "==> Cold-restarting TalusIOS offline with Leadville search, first-result focus & integrity verification..."
PREVIOUS_LAUNCH_ID="$(proof_field launchID)"
launch_app SIMCTL_CHILD_TALUS_INITIAL_SEARCH=Leadville SIMCTL_CHILD_TALUS_SELECT_FIRST_RESULT=1 \
  SIMCTL_CHILD_TALUS_RUN_INTEGRITY_ON_LAUNCH=1
OFFLINE_PROOF_OK=0
if wait_for_offline_proof render; then
  OFFLINE_PROOF_OK=1
fi
sleep 2
SCREENSHOT_PATH="$OUTPUT_DIR/offline-playback-ios.png"
xcrun simctl io "$SIMULATOR_UDID" screenshot --type=png "$SCREENSHOT_PATH" >/dev/null 2>&1
cp "$PROOF_REPORT" "$OUTPUT_DIR/proof-offline.json" 2>/dev/null || true

ACTIVE_PACK_AFTER=""
if [ -s "$ACTIVE_POINTER" ]; then
  ACTIVE_PACK_AFTER="$(tr -d '\r\n' < "$ACTIVE_POINTER")"
fi
SEARCH_COUNT="$(proof_field searchResultCount)"
SEARCH_TOP="$(proof_field searchTopResult)"
RENDERED_FEATURES="$(proof_field renderedFeatureCount)"
INTEGRITY="$(proof_field integrityVerified)"

echo "==> Relaunching offline into the place search sheet for a results screenshot..."
PREVIOUS_LAUNCH_ID="$(proof_field launchID)"
launch_app SIMCTL_CHILD_TALUS_INITIAL_SEARCH=Leadville SIMCTL_CHILD_TALUS_INITIAL_SHEET=placeSearch \
  SIMCTL_CHILD_TALUS_RUN_INTEGRITY_ON_LAUNCH=1
SEARCH_SHEET_OK=0
if wait_for_offline_proof; then
  SEARCH_SHEET_OK=1
fi
sleep 3
SEARCH_SCREENSHOT_PATH="$OUTPUT_DIR/offline-search-ios.png"
xcrun simctl io "$SIMULATOR_UDID" screenshot --type=png "$SEARCH_SCREENSHOT_PATH" >/dev/null 2>&1
cp "$PROOF_REPORT" "$OUTPUT_DIR/proof-search-sheet.json" 2>/dev/null || true

PERSISTED_OK=0
if [ -n "$ACTIVE_PACK_BEFORE" ] && [ "$ACTIVE_PACK_BEFORE" = "$ACTIVE_PACK_AFTER" ] \
   && [ "$(tr -d '\r\n' < "$ACTIVE_POINTER" 2>/dev/null)" = "$ACTIVE_PACK_BEFORE" ]; then
  PERSISTED_OK=1
fi

REPORT_PATH="$OUTPUT_DIR/device-report.txt"
{
  echo "Talus iOS Offline Playback Proof Report"
  echo "Timestamp:          $(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  echo "Git Commit:         $(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  echo "macOS Version:      $(sw_vers -productVersion 2>/dev/null || echo unknown) ($(sw_vers -buildVersion 2>/dev/null || echo unknown))"
  echo "Xcode Version:      $("$XCODEBUILD_CMD" -version | tr '\n' ' ' | sed 's/ *$//')"
  echo "Swift Version:      $(swift --version 2>/dev/null | grep -m 1 'Swift version')"
  echo "Simulator Device:   $SIMULATOR_RESOLVED_NAME ($SIMULATOR_UDID)"
  echo "Simulator Runtime:  $SIMULATOR_RUNTIME"
  echo "Interrupted At:     $INTERRUPTED_MAP_BYTES of $MAP_BYTES map.pmtiles bytes staged (ok=$INTERRUPT_OK)"
  echo "Resumed From Byte:  ${RESUME_START_BYTES:-<none>} (ok=$RESUME_OK)"
  echo "Relay Range Log:    ${RESUME_RANGE_LINE:-<none>}"
  echo "Active Pack Before: ${ACTIVE_PACK_BEFORE:-<none>}"
  echo "Active Pack After:  ${ACTIVE_PACK_AFTER:-<none>}"
  echo "Assets Verified:    $VERIFICATION_OK (partial cleaned: $PARTIAL_CLEAN_OK)"
  echo "Rig Offline:        $RIG_OFFLINE (talus serve and relay stopped before relaunch)"
  echo "Pack Persisted:     $PERSISTED_OK"
  echo "Offline Integrity:  ${INTEGRITY:-<none>}"
  echo "Offline Search:     ${SEARCH_COUNT:-0} hits for 'Leadville' (top: ${SEARCH_TOP:-<none>})"
  echo "PMTiles Render:     ${RENDERED_FEATURES:-0} features rendered from local map.pmtiles"
  echo "Offline Proof:      $OFFLINE_PROOF_OK (search sheet relaunch: $SEARCH_SHEET_OK)"
  echo "Screenshot:         $SCREENSHOT_PATH"
  echo "Search Screenshot:  $SEARCH_SCREENSHOT_PATH"
} > "$REPORT_PATH"

cat "$REPORT_PATH"

if [ "$VERIFICATION_OK" -ne 1 ] || [ "$PARTIAL_CLEAN_OK" -ne 1 ] || [ "$INTERRUPT_OK" -ne 1 ] \
   || [ "$RESUME_OK" -ne 1 ] || [ "$RIG_OFFLINE" -ne 1 ] || [ "$PERSISTED_OK" -ne 1 ] \
   || [ "$OFFLINE_PROOF_OK" -ne 1 ] || [ "$SEARCH_SHEET_OK" -ne 1 ]; then
  echo "ERROR: iOS offline playback proof assertions failed (see $REPORT_PATH)." >&2
  exit 1
fi
