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

APP_ID="com.biermancollective.talus.app"
ACTIVITY_COMPONENT="$APP_ID/dev.talus.mobile.MainActivity"

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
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
  echo "  EMULATOR_MANIFEST_URL=http://10.0.2.2:$SERVE_PORT/trip-pack/manifest.json"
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
for tool in curl python3; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "ERROR: Required host tool '$tool' is not installed." >&2
    exit 1
  fi
done

mkdir -p "$TMPDIR" "$OUTPUT_DIR"

TALUS_PID=""
EMU_PID=""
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

EXPECTED_PACK_ID="$(curl -fsS "http://127.0.0.1:$SERVE_PORT/trip-pack/manifest.json" | python3 -c 'import hashlib, sys; print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest())')"
if [ -z "$EXPECTED_PACK_ID" ]; then
  echo "ERROR: Could not compute expected pack ID from served manifest.json" >&2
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

echo "==> Installing debug APK, resetting app state, and triggering pack download..."
"$ADB" -s "$SERIAL" install -r -g "$APK_PATH"
"$ADB" -s "$SERIAL" shell pm clear "$APP_ID" >/dev/null
"$ADB" -s "$SERIAL" shell 'cmd connectivity airplane-mode disable; svc wifi enable; svc data enable'
"$ADB" -s "$SERIAL" shell cmd location set-location-enabled true
"$ADB" -s "$SERIAL" shell am start -W -n "$ACTIVITY_COMPONENT" \
  --es manifest_url "http://10.0.2.2:$SERVE_PORT/trip-pack/manifest.json" \
  --ez auto_download true

echo "==> Waiting up to ${WAIT_SECONDS}s for verified active pack ($EXPECTED_PACK_ID)..."
ACTIVE_PACK_ID=""
waited=0
while [ "$waited" -lt "$WAIT_SECONDS" ]; do
  ACTIVE_PACK_ID="$("$ADB" -s "$SERIAL" shell run-as "$APP_ID" cat files/packs/active 2>/dev/null | tr -d '\r\n' || true)"
  if [ "$ACTIVE_PACK_ID" = "$EXPECTED_PACK_ID" ]; then
    break
  fi
  sleep 2
  waited=$((waited + 2))
done

echo "==> Disconnecting from rig (stopping talus serve) and enabling Airplane Mode..."
stop_process_bounded "$TALUS_PID"
TALUS_PID=""
"$ADB" -s "$SERIAL" shell 'cmd connectivity airplane-mode enable; svc wifi disable; svc data disable'

echo "==> Cold-restarting Talus completely offline with Leadville place search..."
"$ADB" -s "$SERIAL" shell am force-stop "$APP_ID"
sleep 1
"$ADB" -s "$SERIAL" shell am start -W -n "$ACTIVITY_COMPONENT" \
  --es initial_search "Leadville"
sleep 3

PERSISTED_PACK_ID="$("$ADB" -s "$SERIAL" shell run-as "$APP_ID" cat files/packs/active 2>/dev/null | tr -d '\r\n' || true)"
AIRPLANE_STATE="$("$ADB" -s "$SERIAL" shell settings get global airplane_mode_on 2>/dev/null | tr -d '\r\n' || true)"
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

REPORT_PATH="$OUTPUT_DIR/device-report.txt"
{
  echo "Talus Android Offline Playback Proof Report"
  echo "Timestamp:          $(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  echo "Git Commit:         $(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  echo "AVD Name:           $AVD_NAME ($SERIAL)"
  echo "Device Model:       $("$ADB" -s "$SERIAL" shell getprop ro.product.model | tr -d '\r')"
  echo "Android Release:    $("$ADB" -s "$SERIAL" shell getprop ro.build.version.release | tr -d '\r')"
  echo "Android API Level:  $("$ADB" -s "$SERIAL" shell getprop ro.build.version.sdk | tr -d '\r')"
  echo "Device ABI:         $("$ADB" -s "$SERIAL" shell getprop ro.product.cpu.abi | tr -d '\r')"
  echo "Airplane Mode On:   ${AIRPLANE_STATE:-unknown}"
  echo "Expected Pack ID:   $EXPECTED_PACK_ID"
  echo "Active Pack Before: ${ACTIVE_PACK_ID:-<none>}"
  echo "Active Pack After:  ${PERSISTED_PACK_ID:-<none>}"
  echo "map.pmtiles Ready:  $MAP_ASSET_OK"
  echo "search.sqlite Ready:$SEARCH_ASSET_OK"
  echo "Screenshot:         $SCREENSHOT_PATH"
} > "$REPORT_PATH"

cat "$REPORT_PATH"

if [ -z "$ACTIVE_PACK_ID" ] || [ -z "$PERSISTED_PACK_ID" ] || \
   [ "$ACTIVE_PACK_ID" != "$EXPECTED_PACK_ID" ] || \
   [ "$PERSISTED_PACK_ID" != "$EXPECTED_PACK_ID" ] || \
   [ "$AIRPLANE_STATE" != "1" ] || \
   [ "$MAP_ASSET_OK" -ne 1 ] || \
   [ "$SEARCH_ASSET_OK" -ne 1 ]; then
  echo "ERROR: Android offline playback proof assertions failed (see $REPORT_PATH)." >&2
  exit 1
fi
