#!/usr/bin/env bash
# Automated headless KVM Android emulator offline playback proof for Issue #5.
#
# Usage:
#   bash apps/android/scripts/verify-offline-playback.sh [options]
#
# Options:
#   --avd <name>         AVD name to boot headlessly (default: talus)
#   --pack <dir>         Trip pack directory to serve (default: reference-data/pilot/leadville-trip)
#   --library <dir>      Library directory to serve (default: reference-data/pilot/library)
#   --port <port>        Loopback port for local talus serve (default: 18090)
#   --output <dir>       Output directory for screenshot & SDK report
#                        (default: ~/.cache/talus-android-offline-proof)
#   --wait-seconds <n>   Seconds to wait for pack activation in app (default: 90)
#   --skip-build         Skip Gradle unit tests and APK build
#   --dry-run            Validate configuration and exit without booting emulator
#   -h, --help           Show this help message
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ANDROID_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$ANDROID_DIR/../.." && pwd)"

AVD_NAME="${TALUS_ANDROID_AVD:-talus}"
PACK_DIR="${TALUS_PILOT_PACK_DIR:-$REPO_ROOT/reference-data/pilot/leadville-trip}"
LIBRARY_DIR="${TALUS_PILOT_LIBRARY_DIR:-$REPO_ROOT/reference-data/pilot/library}"
SERVE_PORT="${TALUS_SERVE_PORT:-18090}"
CACHE_ROOT="${XDG_CACHE_HOME:-$HOME/.cache}/talus-android-offline-proof"
OUTPUT_DIR="${OUTPUT_DIR:-$CACHE_ROOT/artifacts}"
WAIT_SECONDS="${TALUS_WAIT_SECONDS:-90}"
SKIP_BUILD=0
DRY_RUN=0

APP_ID="com.biermancollective.talus.app"
ACTIVITY_COMPONENT="$APP_ID/dev.talus.mobile.MainActivity"

usage() {
  sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --avd)
      AVD_NAME="${2:?--avd requires an AVD name}"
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

if [ "$DRY_RUN" -eq 1 ]; then
  echo "Dry-run validated (Android headless offline playback proof):"
  echo "  APP_ID=$APP_ID"
  echo "  AVD_NAME=$AVD_NAME"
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

mkdir -p "$TMPDIR" "$OUTPUT_DIR"

TALUS_PID=""
EMU_PID=""
EMU_STARTED=0

cleanup() {
  if [ -n "$TALUS_PID" ] && kill -0 "$TALUS_PID" 2>/dev/null; then
    kill "$TALUS_PID" 2>/dev/null || true
    wait "$TALUS_PID" 2>/dev/null || true
  fi
  if [ "$EMU_STARTED" -eq 1 ]; then
    "$ADB" emu kill >/dev/null 2>&1 || true
    if [ -n "$EMU_PID" ] && kill -0 "$EMU_PID" 2>/dev/null; then
      wait "$EMU_PID" 2>/dev/null || true
    fi
    "$ADB" kill-server >/dev/null 2>&1 || true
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

echo "==> Booting headless KVM AVD '$AVD_NAME'..."
"$ADB" start-server
nice -n 10 "$EMULATOR_BIN" -avd "$AVD_NAME" \
  -no-window -no-audio -no-boot-anim -no-metrics -no-snapshot \
  -gpu swiftshader_indirect \
  >"$OUTPUT_DIR/emulator.log" 2>&1 &
EMU_PID=$!
EMU_STARTED=1

"$ADB" wait-for-device
until [ "$("$ADB" shell getprop sys.boot_completed | tr -d '\r')" = "1" ]; do
  sleep 2
done

echo "==> Installing debug APK and launching Talus against http://10.0.2.2:$SERVE_PORT..."
"$ADB" install -r -g "$APK_PATH"
"$ADB" shell cmd location set-location-enabled true
"$ADB" shell am start -W -n "$ACTIVITY_COMPONENT" \
  --es manifest_url "http://10.0.2.2:$SERVE_PORT/trip-pack/manifest.json"

echo "==> Waiting up to ${WAIT_SECONDS}s for verified active pack in app storage..."
ACTIVE_PACK_ID=""
waited=0
while [ "$waited" -lt "$WAIT_SECONDS" ]; do
  ACTIVE_PACK_ID="$("$ADB" shell run-as "$APP_ID" cat files/packs/active 2>/dev/null | tr -d '\r\n' || true)"
  if [ -n "$ACTIVE_PACK_ID" ]; then
    break
  fi
  sleep 2
  waited=$((waited + 2))
done

echo "==> Disconnecting from rig (stopping talus serve) and enabling Airplane Mode..."
if [ -n "$TALUS_PID" ] && kill -0 "$TALUS_PID" 2>/dev/null; then
  kill "$TALUS_PID" 2>/dev/null || true
  wait "$TALUS_PID" 2>/dev/null || true
  TALUS_PID=""
fi
"$ADB" shell 'cmd connectivity airplane-mode enable; svc wifi disable; svc data disable'

echo "==> Cold-restarting Talus completely offline..."
"$ADB" shell am force-stop "$APP_ID"
sleep 1
"$ADB" shell am start -W -n "$ACTIVITY_COMPONENT"
sleep 3

PERSISTED_PACK_ID="$("$ADB" shell run-as "$APP_ID" cat files/packs/active 2>/dev/null | tr -d '\r\n' || true)"
AIRPLANE_STATE="$("$ADB" shell settings get global airplane_mode_on | tr -d '\r\n' || true)"

SCREENSHOT_PATH="$OUTPUT_DIR/offline-playback.png"
"$ADB" exec-out screencap -p > "$SCREENSHOT_PATH"

REPORT_PATH="$OUTPUT_DIR/device-report.txt"
{
  echo "Talus Android Offline Playback Proof Report"
  echo "Timestamp:          $(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  echo "Git Commit:         $(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
  echo "AVD Name:           $AVD_NAME"
  echo "Device Model:       $("$ADB" shell getprop ro.product.model | tr -d '\r')"
  echo "Android Release:    $("$ADB" shell getprop ro.build.version.release | tr -d '\r')"
  echo "Android API Level:  $("$ADB" shell getprop ro.build.version.sdk | tr -d '\r')"
  echo "Device ABI:         $("$ADB" shell getprop ro.product.cpu.abi | tr -d '\r')"
  echo "Airplane Mode On:   ${AIRPLANE_STATE:-unknown}"
  echo "Active Pack Before: ${ACTIVE_PACK_ID:-<none>}"
  echo "Active Pack After:  ${PERSISTED_PACK_ID:-<none>}"
  echo "Screenshot:         $SCREENSHOT_PATH"
} > "$REPORT_PATH"

cat "$REPORT_PATH"

if [ -z "$PERSISTED_PACK_ID" ]; then
  echo "WARNING: No active pack pointer was recorded in files/packs/active before offline restart." >&2
  echo "         Tap 'Download trip pack' in the app before the wait window expires to complete full UI capture." >&2
fi
