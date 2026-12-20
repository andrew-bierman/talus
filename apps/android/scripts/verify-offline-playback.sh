#!/usr/bin/env bash
# Automated headless KVM Android emulator offline playback proof for Issue #5.
#
# Usage:
#   bash apps/android/scripts/verify-offline-playback.sh [options]
#
# Options:
#   --avd <name>         AVD name to boot headlessly (default: talus)
#   --emu-port <port>    Even emulator console port (default: auto-selected 5584..5598)
#   --pack <dir>         Trip pack directory to serve (default: reference-data/pilot/leadville-trip)
#   --library <dir>      Library directory to serve (default: reference-data/pilot/library)
#   --port <port>        Loopback port for local talus serve (default: auto-selected free port)
#   --output <dir>       Output directory for screenshot & SDK report
#                        (default: ~/.cache/talus-android-offline-proof/artifacts)
#   --boot-timeout <n>   Seconds to wait for emulator boot (default: 180)
#   --wait-seconds <n>   Seconds to wait for pack activation in app (default: 90)
#   --skip-build         Skip Gradle unit tests and APK build
#   --dry-run            Validate configuration and exit without booting emulator
#   --self-test          Check proof guards against fixture evidence and exit
#   -h, --help           Show this help message
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ANDROID_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$ANDROID_DIR/../.." && pwd)"

AVD_NAME="${TALUS_ANDROID_AVD:-talus}"
EMU_PORT="${TALUS_ANDROID_EMU_PORT:-}"
PACK_DIR="${TALUS_PILOT_PACK_DIR:-$REPO_ROOT/reference-data/pilot/leadville-trip}"
LIBRARY_DIR="${TALUS_PILOT_LIBRARY_DIR:-$REPO_ROOT/reference-data/pilot/library}"
SERVE_PORT="${TALUS_SERVE_PORT:-}"
CACHE_ROOT="${XDG_CACHE_HOME:-$HOME/.cache}/talus-android-offline-proof"
OUTPUT_DIR="${OUTPUT_DIR:-$CACHE_ROOT/artifacts}"
BOOT_TIMEOUT="${TALUS_BOOT_TIMEOUT:-180}"
WAIT_SECONDS="${TALUS_WAIT_SECONDS:-90}"
SKIP_BUILD=0
DRY_RUN=0
SELF_TEST=0

APP_ID="com.biermancollective.talus.app"
ACTIVITY_COMPONENT="$APP_ID/dev.talus.mobile.MainActivity"

usage() {
  sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --avd)
      AVD_NAME="${2:?--avd requires an AVD name}"
      shift 2
      ;;
    --emu-port)
      EMU_PORT="${2:?--emu-port requires an even port number}"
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
    --boot-timeout)
      BOOT_TIMEOUT="${2:?--boot-timeout requires an integer}"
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

# Never use /tmp (tmpfs); always point TMPDIR and Android scratch dirs at SSD cache.
case "${TMPDIR:-}" in
  ""|/tmp|/tmp/*)
    export TMPDIR="$CACHE_ROOT/tmp"
    ;;
esac

partial_probe_state() {
  local status="$1"
  local listing="$2"
  if [ "$status" -ne 0 ]; then
    printf 'unreadable\n'
    return 0
  fi
  case "$listing" in
    present|absent) printf '%s\n' "$listing" ;;
    *) printf 'unreadable\n' ;;
  esac
}

classify_device_connect() {
  local out="$2"
  case "$out" in
    *"HTTP/1.0 "[0-9][0-9][0-9]*|*"HTTP/1.1 "[0-9][0-9][0-9]*)
      printf 'connected\n'
      return 0
      ;;
  esac
  case "$out" in
    *not\ found*|*inaccessible*|*Unknown\ option*|*unknown\ option*|*no\ devices*|*device\ offline*|*error:*)
      printf 'inconclusive\n'
      return 0
      ;;
  esac
  printf 'unreachable\n'
}

airplane_ready() {
  [ "$1" = "1" ]
}

resume_confirmed() {
  local line="$1"
  local offset="$2"
  local log="$3"
  if ! printf '%s\n' "$line" | grep -q "progress=${offset} "; then
    return 1
  fi
  if [ ! -f "$log" ]; then
    return 1
  fi
  if ! grep -q "GET /trip-pack/map.pmtiles status=206 range=bytes=${offset}-" "$log"; then
    return 1
  fi
  return 0
}

capture_partial_probe() {
  local dir="$1"
  local listing=""
  local status=0
  set +e
  listing="$(device_shell "run-as $APP_ID sh -c 'if [ -d \"$dir\" ]; then printf present; else printf absent; fi'")"
  status=$?
  set -e
  listing="$(printf '%s' "$listing" | tr -d '[:space:]')"
  PARTIAL_STATE="$(partial_probe_state "$status" "$listing")"
}

capture_airplane_before() {
  local raw=""
  local status=0
  set +e
  raw="$(device_shell settings get global airplane_mode_on)"
  status=$?
  set -e
  raw="$(printf '%s' "$raw" | tr -d '[:space:]')"
  if [ "$status" -ne 0 ] || [ -z "$raw" ]; then
    AIRPLANE_BEFORE="unreadable"
  else
    AIRPLANE_BEFORE="$raw"
  fi
}

capture_device_connect() {
  local out=""
  local status=0
  set +e
  out="$(timeout 8 "$ADB" -s "$SERIAL" shell "printf 'GET /health HTTP/1.0\r\n\r\n' | toybox nc -w 3 127.0.0.1 $SERVE_PORT" 2>&1 | tr -d '\r')"
  status=$?
  set -e
  out="$(printf '%s' "$out" | tr '\n' ' ')"
  DEVICE_PROBE="$(printf 'status=%s %s' "$status" "$out" | cut -c1-180)"
  DEVICE_REACH="$(classify_device_connect "$status" "$out")"
}

guard_fail() {
  echo "android offline proof guard self-test failed: $1" >&2
  rm -rf "${GUARD_ROOT:-}"
  exit 1
}

run_proof_guard_self_test() {
  local state=""
  local log="$GUARD_ROOT/serve.log"
  mkdir -p "$GUARD_ROOT"

  state="$(partial_probe_state 0 absent)"
  [ "$state" = "absent" ] || guard_fail "absent listing state=$state"
  state="$(partial_probe_state 0 present)"
  [ "$state" = "present" ] || guard_fail "present listing state=$state"
  state="$(partial_probe_state 1 "")"
  [ "$state" = "unreadable" ] || guard_fail "failed probe state=$state"
  state="$(partial_probe_state 0 "")"
  [ "$state" = "unreadable" ] || guard_fail "empty success state=$state"
  state="$(partial_probe_state 0 "run-as: package not debuggable")"
  [ "$state" = "unreadable" ] || guard_fail "run-as error text state=$state"

  airplane_ready 1 || guard_fail "airplane 1 rejected"
  airplane_ready "" && guard_fail "empty airplane accepted"
  airplane_ready 0 && guard_fail "airplane 0 accepted"
  airplane_ready unreadable && guard_fail "unreadable airplane accepted"

  state="$(classify_device_connect 1 "nc: connect: Connection refused")"
  [ "$state" = "unreachable" ] || guard_fail "refused connect state=$state"
  state="$(classify_device_connect 0 "nc: connect: Connection refused")"
  [ "$state" = "unreachable" ] || guard_fail "refused connect with status 0 state=$state"
  state="$(classify_device_connect 0 "HTTP/1.0 200 OK")"
  [ "$state" = "connected" ] || guard_fail "http 200 state=$state"
  state="$(classify_device_connect 1 "HTTP/1.1 200 OK")"
  [ "$state" = "connected" ] || guard_fail "http 200 with nonzero status state=$state"
  cr="$(printf '\r')"
  state="$(classify_device_connect 0 "HTTP/1.1 200 OK${cr}")"
  [ "$state" = "connected" ] || guard_fail "http 200 with carriage return state=$state"
  state="$(classify_device_connect 0 "GET /health HTTP/1.0")"
  [ "$state" = "unreachable" ] || guard_fail "request echo state=$state"
  state="$(classify_device_connect 0 "printf 'GET /health HTTP/1.0' | toybox nc -w 3 127.0.0.1 42731")"
  [ "$state" = "unreachable" ] || guard_fail "command echo state=$state"
  state="$(classify_device_connect 1 "toybox: nc: not found")"
  [ "$state" = "inconclusive" ] || guard_fail "missing nc state=$state"
  state="$(classify_device_connect 127 "nc: inaccessible or not found")"
  [ "$state" = "inconclusive" ] || guard_fail "inaccessible nc state=$state"
  state="$(classify_device_connect 1 "adb: device offline")"
  [ "$state" = "inconclusive" ] || guard_fail "offline adb state=$state"
  state="$(classify_device_connect 124 "")"
  [ "$state" = "unreachable" ] || guard_fail "timeout state=$state"
  state="$(classify_device_connect 0 "")"
  [ "$state" = "unreachable" ] || guard_fail "silent connect state=$state"

  printf '%s\n' \
    "GET /health status=200 range=-" \
    "GET /trip-pack/map.pmtiles status=206 range=bytes=100-" \
    > "$log"
  resume_confirmed "TalusProof: transfer_start asset=map.pmtiles progress=100 " 100 "$log" \
    || guard_fail "matching 206 rejected"
  resume_confirmed "TalusProof: transfer_start asset=map.pmtiles progress=1000 " 100 "$log" \
    && guard_fail "progress 1000 matched offset 100"
  resume_confirmed "" 100 "$log" && guard_fail "missing app line accepted"
  printf '%s\n' "GET /trip-pack/map.pmtiles status=200 range=bytes=100-" > "$log"
  resume_confirmed "TalusProof: transfer_start asset=map.pmtiles progress=100 " 100 "$log" \
    && guard_fail "status 200 accepted as resume"
  printf '%s\n' "GET /trip-pack/map.pmtiles status=206 range=bytes=50-" > "$log"
  resume_confirmed "TalusProof: transfer_start asset=map.pmtiles progress=100 " 100 "$log" \
    && guard_fail "206 for a different offset accepted"
  printf '%s\n' "GET /health status=206 range=bytes=100-" > "$log"
  resume_confirmed "TalusProof: transfer_start asset=map.pmtiles progress=100 " 100 "$log" \
    && guard_fail "206 for a different path accepted"
  : > "$log"
  resume_confirmed "TalusProof: transfer_start asset=map.pmtiles progress=100 " 100 "$log" \
    && guard_fail "app progress accepted with an empty serve log"

  rm -rf "$GUARD_ROOT"
  echo "android offline proof guard self-test passed"
}

if [ "$SELF_TEST" -eq 1 ]; then
  GUARD_ROOT="$CACHE_ROOT/guard-self-test"
  rm -rf "$GUARD_ROOT"
  run_proof_guard_self_test
  exit 0
fi

# Auto-discover workspace-local JDK/SDK toolchain when unset.
LOCAL_ANDROID_ROOT="$REPO_ROOT/.local-tmp/android"
if [ -z "${JAVA_HOME:-}" ] && [ -d "$LOCAL_ANDROID_ROOT/jdk" ]; then
  export JAVA_HOME="$LOCAL_ANDROID_ROOT/jdk"
fi
if [ -z "${ANDROID_HOME:-}" ] && [ -d "$LOCAL_ANDROID_ROOT/sdk" ]; then
  export ANDROID_HOME="$LOCAL_ANDROID_ROOT/sdk"
  export ANDROID_SDK_ROOT="$ANDROID_HOME"
fi
if [ -z "${GRADLE_USER_HOME:-}" ] && [ -d "$LOCAL_ANDROID_ROOT/gradle-cache" ]; then
  export GRADLE_USER_HOME="$LOCAL_ANDROID_ROOT/gradle-cache"
fi
if [ -z "${ANDROID_USER_HOME:-}" ] && [ -d "$LOCAL_ANDROID_ROOT" ]; then
  export ANDROID_USER_HOME="$LOCAL_ANDROID_ROOT"
fi
if [ -z "${ANDROID_AVD_HOME:-}" ] && [ -d "$LOCAL_ANDROID_ROOT/avd" ]; then
  export ANDROID_AVD_HOME="$LOCAL_ANDROID_ROOT/avd"
fi
export ANDROID_TMP="$TMPDIR"

case "${JAVA_TOOL_OPTIONS:-}" in
  *"-Djava.io.tmpdir="*) ;;
  *)
    export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:+$JAVA_TOOL_OPTIONS }-Djava.io.tmpdir=$TMPDIR -XX:+PerfDisableSharedMem"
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

pick_free_emu_port() {
  python3 - <<'PY'
import socket, sys
for port in range(5584, 5600, 2):
    s1 = socket.socket()
    s2 = socket.socket()
    try:
        s1.bind(("127.0.0.1", port))
        s2.bind(("127.0.0.1", port + 1))
        print(port)
        sys.exit(0)
    except OSError:
        pass
    finally:
        s1.close()
        s2.close()
raise SystemExit("ERROR: No free even emulator console port in 5584..5598.")
PY
}

if [ -z "$SERVE_PORT" ]; then
  SERVE_PORT="$(pick_free_port)"
fi
if [ -z "$EMU_PORT" ]; then
  EMU_PORT="$(pick_free_emu_port)"
fi
SERIAL="emulator-$EMU_PORT"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "Dry-run validated (Android headless offline playback proof):"
  echo "  APP_ID=$APP_ID"
  echo "  AVD_NAME=$AVD_NAME"
  echo "  EMU_SERIAL=$SERIAL"
  echo "  PACK_DIR=$PACK_DIR"
  echo "  LIBRARY_DIR=$LIBRARY_DIR"
  echo "  SERVE_URL=http://127.0.0.1:$SERVE_PORT/trip-pack/manifest.json"
  echo "  EMULATOR_MANIFEST_URL=http://127.0.0.1:$SERVE_PORT/trip-pack/manifest.json"
  echo "  ANDROID_HOME=${ANDROID_HOME:-<unset>}"
  echo "  JAVA_HOME=${JAVA_HOME:-<unset>}"
  echo "  OUTPUT_DIR=$OUTPUT_DIR"
  echo "  TMPDIR=$TMPDIR"
  exit 0
fi

if [ -z "${ANDROID_HOME:-}" ] || [ ! -d "$ANDROID_HOME" ]; then
  echo "ERROR: ANDROID_HOME is not set or does not exist." >&2
  exit 1
fi
if [ ! -f "$PACK_DIR/manifest.json" ]; then
  echo "ERROR: Trip pack manifest not found at $PACK_DIR/manifest.json" >&2
  exit 1
fi
if [ ! -d "$LIBRARY_DIR" ]; then
  echo "ERROR: Library directory not found at $LIBRARY_DIR" >&2
  exit 1
fi

ADB="$ANDROID_HOME/platform-tools/adb"
EMULATOR_BIN="$ANDROID_HOME/emulator/emulator"
for bin in "$ADB" "$EMULATOR_BIN"; do
  if [ ! -x "$bin" ]; then
    echo "ERROR: Required Android SDK binary not executable: $bin" >&2
    exit 1
  fi
done
for tool in curl python3 timeout; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "ERROR: Required host tool '$tool' is not installed." >&2
    exit 1
  fi
done

mkdir -p "$TMPDIR" "$OUTPUT_DIR"

TALUS_PID=""
PROXY_PID=""
EMU_PID=""
LOGCAT_PID=""
PROOF_LOG_FILE=""
EMU_STARTED=0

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
  stop_process_bounded "$LOGCAT_PID"
  stop_process_bounded "$PROXY_PID"
  stop_process_bounded "$TALUS_PID"
  if [ "$EMU_STARTED" -eq 1 ]; then
    "$ADB" -s "$SERIAL" emu kill >/dev/null 2>&1 || true
    waited=0
    while [ "$waited" -lt 10 ] && [ -n "$EMU_PID" ] && kill -0 "$EMU_PID" 2>/dev/null; do
      sleep 1
      waited=$((waited + 1))
    done
    stop_process_bounded "$EMU_PID"
  fi
}
trap cleanup EXIT

if [ "$SKIP_BUILD" -eq 0 ]; then
  echo "==> Running Android unit tests and assembling debug APK..."
  (
    cd "$ANDROID_DIR"
    export TALUS_PILOT_PACK_DIR="$PACK_DIR"
    nice -n 10 ./gradlew --no-daemon --max-workers="${GRADLE_MAX_WORKERS:-3}" \
      :app:testDebugUnitTest :app:assembleDebug
  )
fi

APK_PATH="$ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"
if [ ! -s "$APK_PATH" ]; then
  echo "ERROR: Debug APK not found at $APK_PATH" >&2
  exit 1
fi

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
# The relay appends to this log while talus still has it open. A plain
# truncate leaves talus writing at its old offset, which erases those lines.
: > "$OUTPUT_DIR/talus-serve.log"
"$TALUS_BIN" serve \
  -listen "127.0.0.1:$SERVE_PORT" \
  -library "$LIBRARY_DIR" \
  -pack "$PACK_DIR" \
  -state "$CACHE_ROOT/talus-state" \
  >>"$OUTPUT_DIR/talus-serve.log" 2>&1 &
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

SERVED_MANIFEST="$OUTPUT_DIR/manifest.json"
curl -fsS "http://127.0.0.1:$SERVE_PORT/trip-pack/manifest.json" -o "$SERVED_MANIFEST"
EXPECTED_PACK_ID="$(python3 -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "$SERVED_MANIFEST")"
if [ -z "$EXPECTED_PACK_ID" ]; then
  echo "ERROR: Could not compute expected pack ID from served manifest.json" >&2
  exit 1
fi
manifest_field() {
  python3 - "$SERVED_MANIFEST" "$1" "$2" <<'PY'
import json, sys
files = {f["name"]: f for f in json.load(open(sys.argv[1]))["files"]}
print(files[sys.argv[2]][sys.argv[3]])
PY
}
MAP_SHA256="$(manifest_field map.pmtiles sha256)"
MAP_BYTES="$(manifest_field map.pmtiles bytes)"
SEARCH_SHA256="$(manifest_field search.sqlite sha256)"
# Seed an interrupted transfer: the first half of map.pmtiles, as left behind
# when a download is cut off mid-stream. The app must resume it with a Range request.
RESUME_OFFSET=$((MAP_BYTES / 2))
PARTIAL_MAP="$TMPDIR/partial-map.pmtiles"
curl -fsS -r "0-$((RESUME_OFFSET - 1))" "http://127.0.0.1:$SERVE_PORT/trip-pack/map.pmtiles" -o "$PARTIAL_MAP"
if [ "$(wc -c < "$PARTIAL_MAP")" -ne "$RESUME_OFFSET" ]; then
  echo "ERROR: Could not fetch the first $RESUME_OFFSET bytes of map.pmtiles to seed the interrupted transfer." >&2
  exit 1
fi

echo "==> Booting headless KVM AVD '$AVD_NAME' on $SERIAL..."
"$ADB" start-server
nice -n 10 "$EMULATOR_BIN" -avd "$AVD_NAME" -port "$EMU_PORT" \
  -no-window -no-audio -no-boot-anim -no-metrics -no-snapshot \
  -gpu swiftshader_indirect \
  >"$OUTPUT_DIR/emulator.log" 2>&1 &
EMU_PID=$!
EMU_STARTED=1

BOOTED=0
boot_waited=0
while [ "$boot_waited" -lt "$BOOT_TIMEOUT" ]; do
  if ! kill -0 "$EMU_PID" 2>/dev/null; then
    echo "ERROR: Android emulator exited prematurely before boot completed:" >&2
    tail -n 60 "$OUTPUT_DIR/emulator.log" >&2 || true
    exit 1
  fi
  boot_state="$("$ADB" -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r\n' || true)"
  if [ "$boot_state" = "1" ]; then
    BOOTED=1
    break
  fi
  sleep 2
  boot_waited=$((boot_waited + 2))
done
if [ "$BOOTED" -ne 1 ]; then
  echo "ERROR: Timed out after ${BOOT_TIMEOUT}s waiting for $SERIAL to boot:" >&2
  tail -n 60 "$OUTPUT_DIR/emulator.log" >&2 || true
  exit 1
fi

device_shell() {
  "$ADB" -s "$SERIAL" shell "$@" | tr -d '\r'
}

app_cat() {
  device_shell run-as "$APP_ID" cat "$1" 2>/dev/null || true
}

app_sha256() {
  device_shell run-as "$APP_ID" sha256sum "$1" 2>/dev/null | cut -d' ' -f1 || true
}

# Copy a host file into the app's private storage (run-as cannot read /data/local/tmp directly).
push_app_file() {
  "$ADB" -s "$SERIAL" push "$1" /data/local/tmp/talus-seed >/dev/null
  "$ADB" -s "$SERIAL" shell "cat /data/local/tmp/talus-seed | run-as $APP_ID tee $2 >/dev/null"
  "$ADB" -s "$SERIAL" shell rm -f /data/local/tmp/talus-seed
}

# Stream TalusProof lines to a file so early markers survive logcat ring-buffer eviction.
start_proof_log() {
  stop_process_bounded "$LOGCAT_PID"
  "$ADB" -s "$SERIAL" logcat -c
  PROOF_LOG_FILE="$1"
  "$ADB" -s "$SERIAL" logcat -s TalusProof:V >"$PROOF_LOG_FILE" 2>/dev/null &
  LOGCAT_PID=$!
}

proof_log() {
  tr -d '\r' < "$PROOF_LOG_FILE" 2>/dev/null || true
}

# Wait until a TalusProof logcat line matching an extended regex appears; print it.
wait_for_proof() {
  pattern="$1"
  limit="$2"
  waited=0
  while [ "$waited" -lt "$limit" ]; do
    line="$(proof_log | grep -E "$pattern" | tail -n 1 || true)"
    if [ -n "$line" ]; then
      printf '%s\n' "$line"
      return 0
    fi
    sleep 2
    waited=$((waited + 2))
  done
  return 1
}

echo "==> Waiting for the package manager on $SERIAL..."
pm_waited=0
until "$ADB" -s "$SERIAL" shell pm path android >/dev/null 2>&1; do
  if [ "$pm_waited" -ge 120 ]; then
    echo "ERROR: package manager not ready after boot" >&2
    exit 1
  fi
  sleep 2
  pm_waited=$((pm_waited + 2))
done

echo "==> Installing debug APK and resetting app state..."
"$ADB" -s "$SERIAL" install -r -g "$APK_PATH"
"$ADB" -s "$SERIAL" shell pm clear "$APP_ID" >/dev/null
"$ADB" -s "$SERIAL" shell 'cmd connectivity airplane-mode disable; svc wifi enable; svc data enable'
"$ADB" -s "$SERIAL" shell cmd location set-location-enabled true

echo "==> Seeding an interrupted transfer ($RESUME_OFFSET of $MAP_BYTES map.pmtiles bytes)..."
PARTIAL_DIR="files/packs/$EXPECTED_PACK_ID.partial"
device_shell run-as "$APP_ID" mkdir -p "$PARTIAL_DIR"
push_app_file "$SERVED_MANIFEST" "$PARTIAL_DIR/manifest.json"
push_app_file "$PARTIAL_MAP" "$PARTIAL_DIR/map.pmtiles"
SEEDED_BYTES="$(device_shell run-as "$APP_ID" wc -c "$PARTIAL_DIR/map.pmtiles" | awk '{print $1}')"
if [ "$SEEDED_BYTES" != "$RESUME_OFFSET" ]; then
  echo "ERROR: Seeded partial map.pmtiles has $SEEDED_BYTES bytes, expected $RESUME_OFFSET." >&2
  exit 1
fi

echo "==> Triggering pack download (resume) from the rig..."
# The relay records the status and Range the app actually sent. talus itself
# does not log HTTP responses, so the 206 check reads this same serve log.
PROXY_PORT="$(pick_free_port)"
python3 - "$SERVE_PORT" "$PROXY_PORT" "$OUTPUT_DIR/talus-serve.log" >"$OUTPUT_DIR/rig-relay.stderr" 2>&1 <<'PY' &
import http.client, http.server, sys, threading

upstream_port, listen_port, log_path = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
log_lock = threading.Lock()
forward = ("Range", "If-Match", "If-None-Match", "Accept", "Accept-Encoding")
hop_by_hop = {"connection", "transfer-encoding", "keep-alive"}

class Relay(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def relay(self, send_body):
        upstream = http.client.HTTPConnection("127.0.0.1", upstream_port, timeout=30)
        headers = {k: self.headers[k] for k in forward if self.headers.get(k)}
        upstream.request(self.command, self.path, headers=headers)
        resp = upstream.getresponse()
        with log_lock, open(log_path, "a", encoding="utf-8") as log:
            log.write(f"{self.command} {self.path} status={resp.status} range={self.headers.get('Range', '-')}\n")
        self.send_response(resp.status)
        for key, value in resp.getheaders():
            if key.lower() not in hop_by_hop:
                self.send_header(key, value)
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        if not send_body:
            upstream.close()
            return
        try:
            while True:
                chunk = resp.read(16384)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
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
# Two GitHub-hosted runs refused 10.0.2.2 while talus listened on 127.0.0.1
# and netsim cancelled its Wi-Fi DNS stream. Reverse the device loopback to
# the relay, and also to talus so the offline probe can see that listener die.
"$ADB" -s "$SERIAL" reverse "tcp:$PROXY_PORT" "tcp:$PROXY_PORT"
"$ADB" -s "$SERIAL" reverse "tcp:$SERVE_PORT" "tcp:$SERVE_PORT"
start_proof_log "$OUTPUT_DIR/logcat-download.txt"
"$ADB" -s "$SERIAL" shell am start -W -n "$ACTIVITY_COMPONENT" \
  --es manifest_url "http://127.0.0.1:$PROXY_PORT/trip-pack/manifest.json" \
  --ez auto_download true

echo "==> Waiting up to ${WAIT_SECONDS}s for verified active pack ($EXPECTED_PACK_ID)..."
INSTALL_LINE="$(wait_for_proof "pack_installed id=$EXPECTED_PACK_ID sha256_verified=true" "$WAIT_SECONDS" || true)"
RESUME_LINE="$(proof_log | grep -E 'transfer_start asset=map\.pmtiles ' | tail -n 1 || true)"
ACTIVE_PACK_ID="$(app_cat files/packs/active)"
DEVICE_MAP_SHA256="$(app_sha256 "files/packs/$EXPECTED_PACK_ID/map.pmtiles")"
DEVICE_SEARCH_SHA256="$(app_sha256 "files/packs/$EXPECTED_PACK_ID/search.sqlite")"
capture_partial_probe "$PARTIAL_DIR"
"$ADB" -s "$SERIAL" exec-out screencap -p > "$OUTPUT_DIR/online-installed.png"

echo "==> Disconnecting from rig (stopping talus serve) and enabling Airplane Mode..."
stop_process_bounded "$TALUS_PID"
TALUS_PID=""
stop_process_bounded "$PROXY_PID"
PROXY_PID=""
SERVER_DOWN=0
if ! curl -fsS --max-time 3 "http://127.0.0.1:$SERVE_PORT/health" >/dev/null 2>&1; then
  SERVER_DOWN=1
fi
"$ADB" -s "$SERIAL" shell 'cmd connectivity airplane-mode enable; svc wifi disable; svc data disable'
capture_airplane_before
capture_device_connect

echo "==> Cold-restarting Talus completely offline with Leadville place search..."
"$ADB" -s "$SERIAL" shell am force-stop "$APP_ID"
start_proof_log "$OUTPUT_DIR/logcat-offline.txt"
sleep 1
"$ADB" -s "$SERIAL" shell am start -W -n "$ACTIVITY_COMPONENT" \
  --es initial_search "Leadville"

STARTUP_LINE="$(wait_for_proof "startup active=$EXPECTED_PACK_ID sha256_verified=true" 60 || true)"
SEARCH_LINE="$(wait_for_proof "search query=\"Leadville\" pack=$EXPECTED_PACK_ID hits=[1-9][0-9]* names=.*Leadville" 60 || true)"
RENDER_LINE="$(wait_for_proof 'map_rendered fully=true pack_features=[1-9]' 120 || true)"
sleep 2

PERSISTED_PACK_ID="$(app_cat files/packs/active)"
AIRPLANE_STATE="$(device_shell settings get global airplane_mode_on 2>/dev/null || true)"
MAP_ASSET_OK=0
SEARCH_ASSET_OK=0
if [ -n "$PERSISTED_PACK_ID" ]; then
  if "$ADB" -s "$SERIAL" shell run-as "$APP_ID" test -s "files/packs/$PERSISTED_PACK_ID/map.pmtiles" >/dev/null 2>&1; then
    MAP_ASSET_OK=1
  fi
  if "$ADB" -s "$SERIAL" shell run-as "$APP_ID" test -s "files/packs/$PERSISTED_PACK_ID/search.sqlite" >/dev/null 2>&1; then
    SEARCH_ASSET_OK=1
  fi
fi

SCREENSHOT_PATH="$OUTPUT_DIR/offline-playback.png"
"$ADB" -s "$SERIAL" exec-out screencap -p > "$SCREENSHOT_PATH"
"$ADB" -s "$SERIAL" exec-out uiautomator dump /dev/tty > "$OUTPUT_DIR/offline-ui.xml" 2>/dev/null || true
OFFLINE_ERRORS="$(proof_log | grep -E 'TalusProof.*(map_failed|error )' || true)"

REPORT_PATH="$OUTPUT_DIR/device-report.txt"
{
  echo "Talus Android Offline Playback Proof Report"
  echo "Timestamp:          $(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  echo "Git Commit:         $(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  echo "AVD Name:           $AVD_NAME ($SERIAL)"
  echo "Device Model:       $(device_shell getprop ro.product.model)"
  echo "Android Release:    $(device_shell getprop ro.build.version.release)"
  echo "Android API Level:  $(device_shell getprop ro.build.version.sdk)"
  echo "Device ABI:         $(device_shell getprop ro.product.cpu.abi)"
  echo "Emulator Version:   $(sed -n 's/^Pkg.Revision=//p' "$ANDROID_HOME/emulator/source.properties" 2>/dev/null)"
  echo "Pack Title:         $(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["map"]["title"])' "$SERVED_MANIFEST")"
  echo "Expected Pack ID:   $EXPECTED_PACK_ID"
  echo "Resume Offset:      $RESUME_OFFSET of $MAP_BYTES bytes seeded"
  echo "Resume Log:         ${RESUME_LINE:-<none>}"
  echo "Install Log:        ${INSTALL_LINE:-<none>}"
  echo "Partial Probe:      ${PARTIAL_STATE:-<none>}"
  echo "map.pmtiles SHA256: device=${DEVICE_MAP_SHA256:-<none>} manifest=$MAP_SHA256"
  echo "search.sqlite SHA:  device=${DEVICE_SEARCH_SHA256:-<none>} manifest=$SEARCH_SHA256"
  echo "Active Pack Before: ${ACTIVE_PACK_ID:-<none>}"
  echo "Server Down:        $SERVER_DOWN"
  echo "Device Reach:       ${DEVICE_REACH:-<none>}"
  echo "Device Probe:       ${DEVICE_PROBE:-<none>}"
  echo "Airplane Before:    ${AIRPLANE_BEFORE:-<none>}"
  echo "Airplane Mode On:   ${AIRPLANE_STATE:-unknown}"
  echo "Active Pack After:  ${PERSISTED_PACK_ID:-<none>}"
  echo "Startup Log:        ${STARTUP_LINE:-<none>}"
  echo "Search Log:         ${SEARCH_LINE:-<none>}"
  echo "Render Log:         ${RENDER_LINE:-<none>}"
  echo "Offline Errors:     ${OFFLINE_ERRORS:-<none>}"
  echo "map.pmtiles Ready:  $MAP_ASSET_OK"
  echo "search.sqlite Ready:$SEARCH_ASSET_OK"
  echo "Screenshots:        $OUTPUT_DIR/online-installed.png $SCREENSHOT_PATH"
} > "$REPORT_PATH"

cat "$REPORT_PATH"

FAILURES=""
check() {
  if ! eval "$2"; then
    FAILURES="$FAILURES\n  - $1"
  fi
}
check "transfer resumed at byte $RESUME_OFFSET" \
  'resume_confirmed "$RESUME_LINE" "$RESUME_OFFSET" "$OUTPUT_DIR/talus-serve.log"'
check "app logged SHA-256 verified install" '[ -n "$INSTALL_LINE" ]'
check "partial transfer directory removed" '[ "$PARTIAL_STATE" = "absent" ]'
check "device map.pmtiles SHA-256 matches manifest" '[ "$DEVICE_MAP_SHA256" = "$MAP_SHA256" ]'
check "device search.sqlite SHA-256 matches manifest" '[ "$DEVICE_SEARCH_SHA256" = "$SEARCH_SHA256" ]'
check "active pack after download" '[ "$ACTIVE_PACK_ID" = "$EXPECTED_PACK_ID" ]'
check "talus serve stopped before relaunch" '[ "$SERVER_DOWN" -eq 1 ]'
check "device could not reach talus before relaunch" '[ "$DEVICE_REACH" = "unreachable" ]'
check "airplane mode on before offline relaunch" 'airplane_ready "$AIRPLANE_BEFORE"'
check "active pack persisted after offline restart" '[ "$PERSISTED_PACK_ID" = "$EXPECTED_PACK_ID" ]'
check "offline startup re-verified pack" '[ -n "$STARTUP_LINE" ]'
check "offline Leadville search hit" '[ -n "$SEARCH_LINE" ]'
check "offline map fully rendered pack features" '[ -n "$RENDER_LINE" ]'
check "no map or app errors after offline relaunch" '[ -z "$OFFLINE_ERRORS" ]'
check "map.pmtiles present" '[ "$MAP_ASSET_OK" -eq 1 ]'
check "search.sqlite present" '[ "$SEARCH_ASSET_OK" -eq 1 ]'

if [ -n "$FAILURES" ]; then
  printf 'ERROR: Android offline playback proof assertions failed (see %s):%b\n' "$REPORT_PATH" "$FAILURES" >&2
  exit 1
fi
echo "==> Android offline playback proof passed."
