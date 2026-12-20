#!/usr/bin/env bash
# Build and verify an R8-minified Google Play Android App Bundle (.aab) for Talus.
#
# Usage:
#   bash apps/android/scripts/build-aab.sh [--require-signed]
#
# Signing credentials (never committed to Git) are read from either environment
# variables or apps/android/keystore.properties:
#   TALUS_UPLOAD_STORE_FILE
#   TALUS_UPLOAD_STORE_PASSWORD
#   TALUS_UPLOAD_KEY_ALIAS
#   TALUS_UPLOAD_KEY_PASSWORD
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ANDROID_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$ANDROID_DIR/../.." && pwd)"

REQUIRE_SIGNED=0
for arg in "$@"; do
  case "$arg" in
    --require-signed)
      REQUIRE_SIGNED=1
      ;;
    -h|--help)
      sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

# Avoid /tmp tmpfs; always use disk-backed cache scratch directory.
if [[ -z "${TMPDIR:-}" || "${TMPDIR}" == /tmp || "${TMPDIR}" == /tmp/* ]]; then
  export TMPDIR="$HOME/.cache/talus-android/tmp"
fi
mkdir -p "$TMPDIR"

# Auto-discover workspace-local JDK/SDK toolchain when present and unset.
LOCAL_ANDROID_ROOT="$REPO_ROOT/.local-tmp/android"
if [[ -z "${JAVA_HOME:-}" && -d "$LOCAL_ANDROID_ROOT/jdk" ]]; then
  export JAVA_HOME="$LOCAL_ANDROID_ROOT/jdk"
fi
if [[ -z "${ANDROID_HOME:-}" && -d "$LOCAL_ANDROID_ROOT/sdk" ]]; then
  export ANDROID_HOME="$LOCAL_ANDROID_ROOT/sdk"
  export ANDROID_SDK_ROOT="$ANDROID_HOME"
fi
if [[ -z "${GRADLE_USER_HOME:-}" && -d "$LOCAL_ANDROID_ROOT/gradle-cache" ]]; then
  export GRADLE_USER_HOME="$LOCAL_ANDROID_ROOT/gradle-cache"
fi

if [[ "${JAVA_TOOL_OPTIONS:-}" != *"-Djava.io.tmpdir="* ]]; then
  export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:+$JAVA_TOOL_OPTIONS }-Djava.io.tmpdir=$TMPDIR -XX:+PerfDisableSharedMem"
fi

if [[ -z "${TALUS_PILOT_PACK_DIR:-}" && -d "$REPO_ROOT/reference-data/pilot/leadville-trip" ]]; then
  export TALUS_PILOT_PACK_DIR="$REPO_ROOT/reference-data/pilot/leadville-trip"
fi

SIGNING_CONFIGURED=0
if [[ -f "$ANDROID_DIR/keystore.properties" ]] || [[ -n "${TALUS_UPLOAD_STORE_FILE:-}" ]]; then
  SIGNING_CONFIGURED=1
fi

if [[ "$REQUIRE_SIGNED" -eq 1 && "$SIGNING_CONFIGURED" -eq 0 ]]; then
  echo "ERROR: --require-signed specified, but neither TALUS_UPLOAD_STORE_FILE nor apps/android/keystore.properties is set." >&2
  exit 1
fi

cd "$ANDROID_DIR"
WORKERS="${GRADLE_MAX_WORKERS:-3}"

echo "==> Running unit tests and building R8-minified release App Bundle (workers=$WORKERS)..."
nice -n 10 ./gradlew --no-daemon --max-workers="$WORKERS" :app:testDebugUnitTest :app:testReleaseUnitTest :app:bundleRelease

AAB_PATH="$ANDROID_DIR/app/build/outputs/bundle/release/app-release.aab"
MAPPING_PATH="$ANDROID_DIR/app/build/outputs/mapping/release/mapping.txt"

if [[ ! -s "$AAB_PATH" ]]; then
  echo "ERROR: Expected release AAB was not produced at $AAB_PATH" >&2
  exit 1
fi

if [[ ! -s "$MAPPING_PATH" ]]; then
  echo "ERROR: Expected R8 mapping file was not produced at $MAPPING_PATH" >&2
  exit 1
fi

JARSIGNER_BIN="jarsigner"
if [[ -n "${JAVA_HOME:-}" && -x "$JAVA_HOME/bin/jarsigner" ]]; then
  JARSIGNER_BIN="$JAVA_HOME/bin/jarsigner"
fi

SIGN_STATE="UNSIGNED (upload key not configured)"
if [[ "$SIGNING_CONFIGURED" -eq 1 ]]; then
  VERIFY_OUT="$("$JARSIGNER_BIN" -verify "$AAB_PATH")"
  if [[ "$VERIFY_OUT" != *"jar verified"* ]]; then
    echo "ERROR: Upload signature verification failed for $AAB_PATH:" >&2
    echo "$VERIFY_OUT" >&2
    exit 1
  fi
  SIGN_STATE="SIGNED & VERIFIED (Play App Signing upload key)"
elif [[ "$REQUIRE_SIGNED" -eq 1 ]]; then
  echo "ERROR: Release AAB is unsigned under --require-signed." >&2
  exit 1
fi

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

AAB_BYTES="$(wc -c < "$AAB_PATH" | tr -d ' ')"
MAPPING_BYTES="$(wc -c < "$MAPPING_PATH" | tr -d ' ')"

echo ""
echo "========================================================================"
echo "Talus Android Release App Bundle Summary"
echo "========================================================================"
echo "Bundle:       app/build/outputs/bundle/release/app-release.aab ($AAB_BYTES bytes)"
echo "Bundle SHA256: $(sha256_file "$AAB_PATH")"
echo "R8 Mapping:   app/build/outputs/mapping/release/mapping.txt ($MAPPING_BYTES bytes)"
echo "Signing:      $SIGN_STATE"
echo "========================================================================"
