#!/usr/bin/env bash
set -euo pipefail

# Captures raw Talus iOS screenshots (com.biermancollective.talus.app) for one
# target in screenshots.json, then frames them with app_store_screenshots.sh.
# Boots an iPhone or iPad Simulator headlessly, shows a real trip pack, and
# shuts the simulator down again on exit.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IOS_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${IOS_DIR}/../.." && pwd)"
# shellcheck source=apps/ios/scripts/lib/shared-screenshots.sh
. "${SCRIPT_DIR}/lib/shared-screenshots.sh"
BUNDLE_ID="com.biermancollective.talus.app"

SPEC_PATH="${SPEC_PATH:-${SCRIPT_DIR}/screenshots.json}"
TARGET="iphone-6-9"
SIMULATOR_NAME="${SIMULATOR_NAME:-}"
SIMULATOR_UDID="${SIMULATOR_UDID:-}"
CACHE_ROOT="${XDG_CACHE_HOME:-$HOME/.cache}/asc-screenshots/talus"
RAW_DIR="${CACHE_ROOT}/raw"
OUTPUT_DIR=""
PACK_DIR="${PACK_DIR:-${REPO_ROOT}/reference-data/pilot/leadville-trip}"
DERIVED_DATA="${CACHE_ROOT}/DerivedData"
RENDER_TIMEOUT="${RENDER_TIMEOUT:-45}"
export TMPDIR="${CACHE_ROOT}/tmp"
# The map slide needs MapLibre; without it the app draws only a coverage outline.
export TALUS_IOS_MAPLIBRE=1

usage() {
  cat <<'EOF'
Usage: ./scripts/capture-screenshots.sh [options]

Options:
  --target <key>       iPhone or iPad target from screenshots.json (default: iphone-6-9)
  --pack <dir>         Trip pack to show (default: reference-data/pilot/leadville-trip,
                       built by scripts/leadville-trip-pack.sh)
  --raw-only           Stop after the raw captures; skip device frames and captions
  --output <dir>       Raw PNG directory; requires --raw-only
                       (default: ~/.cache/talus-ios-screenshots/raw/<target>)
  --device <name>      Simulator device name (default: iPhone 17 Pro Max or iPad Pro 13-inch)
  --udid <uuid>        Explicit Simulator UDID override
  --skip-build         Reuse existing Debug-iphonesimulator TalusIOS.app build in DerivedData
  --dry-run            Validate configuration and exit without booting Simulator
  -h, --help           Show this help message

Framed screenshots are written to ~/.cache/talus-ios-screenshots/framed/<target>.
EOF
}

SKIP_BUILD=0
DRY_RUN=0
RAW_ONLY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)
      TARGET="${2:?--target requires a target key}"
      shift 2
      ;;
    --pack)
      PACK_DIR="${2:?--pack requires a trip pack directory}"
      shift 2
      ;;
    --raw-only)
      RAW_ONLY=1
      shift
      ;;
    --output)
      OUTPUT_DIR="${2:?--output requires a directory path}"
      shift 2
      ;;
    --device)
      SIMULATOR_NAME="${2:?--device requires a simulator name}"
      shift 2
      ;;
    --udid)
      SIMULATOR_UDID="${2:?--udid requires a simulator UDID}"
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

if [[ -n "${OUTPUT_DIR}" && "${RAW_ONLY}" -eq 0 ]]; then
  echo "ERROR: --output is for raw captures; add --raw-only." >&2
  exit 2
fi
OUTPUT_DIR="${OUTPUT_DIR:-${RAW_DIR}/${TARGET}}"

# Prints the device family, then one "id<TAB>filename" row per slide.
SPEC_ROWS="$(python3 - "${SPEC_PATH}" "${TARGET}" <<'PY'
import json, sys
spec = json.load(open(sys.argv[1], encoding="utf-8"))
target = spec["targets"].get(sys.argv[2])
if target is None:
    raise SystemExit(f"ERROR: Unknown target '{sys.argv[2]}'; expected one of {', '.join(spec['targets'])}.")
if target["device_family"] not in ("iphone", "ipad"):
    raise SystemExit(f"ERROR: '{sys.argv[2]}' has no simulator; see app_store_screenshots.sh --help.")
print(target["device_family"])
for slide in spec["slides"]:
    if slide["id"] in target.get("slides", [slide["id"]]):
        print(f"{slide['id']}\t{slide['filename']}")
PY
)"
DEVICE_FAMILY="${SPEC_ROWS%%$'\n'*}"
SLIDE_ROWS="${SPEC_ROWS#*$'\n'}"
if [[ -z "${SIMULATOR_NAME}" ]]; then
  if [[ "${DEVICE_FAMILY}" == "ipad" ]]; then
    SIMULATOR_NAME="iPad Pro 13-inch"
  else
    SIMULATOR_NAME="iPhone Pro Max"
  fi
fi

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "Dry-run validated:"
  echo "  BUNDLE_ID=${BUNDLE_ID}"
  echo "  TARGET=${TARGET}"
  echo "  SIMULATOR_NAME=${SIMULATOR_NAME}"
  echo "  PACK_DIR=${PACK_DIR}"
  echo "  OUTPUT_DIR=${OUTPUT_DIR}"
  echo "  TMPDIR=${TMPDIR}"
  exit 0
fi

for file in manifest.json map.pmtiles search.sqlite; do
  if [[ ! -f "${PACK_DIR}/${file}" ]]; then
    echo "ERROR: ${PACK_DIR}/${file} is missing. Build a pack with scripts/leadville-trip-pack.sh or pass --pack <dir>." >&2
    exit 1
  fi
done

XCODEBUILD_CMD="${XCODEBUILD_BIN:-xcodebuild}"
for tool in xcrun "${XCODEBUILD_CMD}" xcodegen python3; do
  if ! command -v "${tool}" >/dev/null 2>&1; then
    echo "ERROR: Required macOS tool '${tool}' is not installed." >&2
    exit 1
  fi
done
if ! xcrun --sdk watchos --show-sdk-version >/dev/null 2>&1; then
  echo "ERROR: TalusIOS embeds the watch app. Install its platform with 'xcodebuild -downloadPlatform watchOS'." >&2
  exit 1
fi

mkdir -p "${TMPDIR}" "${OUTPUT_DIR}" "${DERIVED_DATA}"
SHARED_SCRIPTS="$(shared_screenshot_scripts)"
export ASC_SHARED_SCRIPTS="${SHARED_SCRIPTS}"
ASC_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/asc-screenshots"
PY_BIN=python3
if ! "${PY_BIN}" -c 'import PIL' 2>/dev/null; then
  if [[ ! -x "${ASC_CACHE}/venv/bin/python" ]] || ! "${ASC_CACHE}/venv/bin/python" -c 'import PIL' 2>/dev/null; then
    mkdir -p "${ASC_CACHE}"
    python3 -m venv "${ASC_CACHE}/venv"
    "${ASC_CACHE}/venv/bin/pip" install -q pillow
  fi
  PY_BIN="${ASC_CACHE}/venv/bin/python"
fi

if [[ -z "${SIMULATOR_UDID}" ]]; then
  SIMULATOR_UDID="$(python3 - "${SIMULATOR_NAME}" "${DEVICE_FAMILY}" <<'PY'
import json, re, subprocess, sys
target, family = sys.argv[1], sys.argv[2]
raw = subprocess.check_output(["xcrun", "simctl", "list", "devices", "available", "-j"], text=True)
devices = json.loads(raw).get("devices", {})
candidates = []
for runtime, items in devices.items():
    if "iOS" not in runtime:
        continue
    for d in items:
        if not d.get("isAvailable"):
            continue
        name = d.get("name", "")
        if target == "iPhone Pro Max":
            match = re.match(r"^iPhone (\d+) Pro Max$", name)
            if match:
                candidates.append((runtime, int(match.group(1)), d.get("state", "") == "Booted", d["udid"], name))
        elif name == target or name.startswith(target + " ("):
            candidates.append((runtime, 0, d.get("state", "") == "Booted", d["udid"], name))
if not candidates:
    raise SystemExit(f"ERROR: No available iOS Simulator matching '{target}'.")
candidates.sort(key=lambda item: (item[0], item[1], item[2]), reverse=True)
print(candidates[0][3])
PY
  )"
fi

echo "==> ${TARGET} simulator: ${SIMULATOR_NAME} (${SIMULATOR_UDID})"

WAS_BOOTED=0
if xcrun simctl list devices | grep "${SIMULATOR_UDID}" | grep -q "(Booted)"; then
  WAS_BOOTED=1
fi

cleanup() {
  xcrun simctl status_bar "${SIMULATOR_UDID}" clear >/dev/null 2>&1 || true
  xcrun simctl terminate "${SIMULATOR_UDID}" "${BUNDLE_ID}" >/dev/null 2>&1 || true
  if [[ "${WAS_BOOTED}" -eq 0 ]]; then
    xcrun simctl shutdown "${SIMULATOR_UDID}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

APP_BUNDLE="${DERIVED_DATA}/Build/Products/Debug-iphonesimulator/TalusIOS.app"
if [[ "${SKIP_BUILD}" -eq 0 || ! -d "${APP_BUNDLE}" ]]; then
  echo "==> Generating TalusIOS.xcodeproj and building TalusIOS for Simulator..."
  (
    cd "${IOS_DIR}"
    xcodegen generate
    nice -n 10 "${XCODEBUILD_CMD}" \
      -project TalusIOS.xcodeproj \
      -scheme TalusIOS \
      -configuration Debug \
      -destination "platform=iOS Simulator,id=${SIMULATOR_UDID}" \
      -derivedDataPath "${DERIVED_DATA}" \
      -jobs 3 \
      CODE_SIGNING_ALLOWED=NO \
      build >/dev/null
  )
fi

if [[ "${WAS_BOOTED}" -eq 0 ]]; then
  echo "==> Booting Simulator headlessly..."
  xcrun simctl boot "${SIMULATOR_UDID}"
fi
xcrun simctl bootstatus "${SIMULATOR_UDID}" -b >/dev/null

xcrun simctl status_bar "${SIMULATOR_UDID}" override \
  --time "9:41" \
  --dataNetwork wifi \
  --wifiMode active \
  --wifiBars 3 \
  --cellularMode active \
  --cellularBars 4 \
  --batteryState charged \
  --batteryLevel 100

# Ensure clean app container before screenshot 1 (Onboarding)
xcrun simctl uninstall "${SIMULATOR_UDID}" "${BUNDLE_ID}" >/dev/null 2>&1 || true
xcrun simctl install "${SIMULATOR_UDID}" "${APP_BUNDLE}"

slide_file() {
  awk -F '\t' -v id="$1" '$1 == id { print $2 }' <<< "${SLIDE_ROWS}"
}

screenshot() {
  xcrun simctl io "${SIMULATOR_UDID}" screenshot --type=png "$1" >/dev/null
}

# Waits until two captures in a row show the same non-blank map.
wait_for_map() {
  local out_file="$1" previous rc
  local deadline=$((SECONDS + RENDER_TIMEOUT))
  previous="${TMPDIR}/previous-map.png"
  while true; do
    cp "${out_file}" "${previous}"
    sleep 2
    screenshot "${out_file}"
    rc=0
    "${PY_BIN}" "${SHARED_SCRIPTS}/check_screenshot_quality.py" --slide map --preset raw-ios \
      --stable "${previous}" "${out_file}" || rc=$?
    if [[ "${rc}" -eq 0 ]]; then
      return 0
    fi
    if [[ "${rc}" -ne 1 ]]; then
      echo "ERROR: Screenshot quality checker failed (exit ${rc})." >&2
      return 1
    fi
    if (( SECONDS >= deadline )); then
      echo "ERROR: Map still blank or changing after ${RENDER_TIMEOUT}s: ${out_file}" >&2
      return 1
    fi
  done
}

capture_slide() {
  local slide="$1" sheet="" query="" select_first=0 verify=0 seed_nav=0 name out_file
  name="$(slide_file "${slide}")"
  if [[ -z "${name}" ]]; then
    return 0
  fi
  out_file="${OUTPUT_DIR}/${name}"
  case "${slide}" in
    connect) ;;
    map) query="${MAP_QUERY:-Leadville}"; select_first=1; seed_nav=1 ;;
    search) sheet="placeSearch"; query="${SEARCH_QUERY:-Lake}" ;;
    navigation) sheet="fieldNavigation"; seed_nav=1 ;;
    integrity) sheet="packIntegrity"; verify=1 ;;
    *) echo "ERROR: No capture steps for slide '${slide}'." >&2; return 1 ;;
  esac

  xcrun simctl terminate "${SIMULATOR_UDID}" "${BUNDLE_ID}" >/dev/null 2>&1 || true
  sleep 0.5

  SIMCTL_CHILD_TALUS_INITIAL_SHEET="${sheet}" \
  SIMCTL_CHILD_TALUS_INITIAL_SEARCH="${query}" \
  SIMCTL_CHILD_TALUS_SELECT_FIRST_RESULT="${select_first}" \
  SIMCTL_CHILD_TALUS_RUN_INTEGRITY_ON_LAUNCH="${verify}" \
  SIMCTL_CHILD_TALUS_SEED_DEMO_NAV="${seed_nav}" \
    xcrun simctl launch "${SIMULATOR_UDID}" "${BUNDLE_ID}" >/dev/null

  sleep "${SETTLE_SECONDS:-4}"
  screenshot "${out_file}"
  if [[ "${slide}" == "map" ]]; then
    wait_for_map "${out_file}"
  fi
  echo "  Captured ${name}"
}

echo "==> Capturing ${TARGET} screenshots into ${OUTPUT_DIR}..."
# Drop earlier captures so a failed run cannot be framed from stale files.
while IFS=$'\t' read -r _ name; do
  rm -f "${OUTPUT_DIR:?}/${name}"
done <<< "${SLIDE_ROWS}"

# The connect slide shows a first launch, so it comes before the pack.
capture_slide connect

echo "==> Installing trip pack from ${PACK_DIR}..."
xcrun simctl terminate "${SIMULATOR_UDID}" "${BUNDLE_ID}" >/dev/null 2>&1 || true
DATA_CONTAINER="$(xcrun simctl get_app_container "${SIMULATOR_UDID}" "${BUNDLE_ID}" data)"
python3 "${SCRIPT_DIR}/install_trip_pack.py" "${PACK_DIR}" \
  "${DATA_CONTAINER}/Library/Application Support/Talus/Packs"

while IFS=$'\t' read -r slide _; do
  if [[ "${slide}" != "connect" ]]; then
    # Keep simctl from reading the slide list on stdin.
    capture_slide "${slide}" </dev/null
  fi
done <<< "${SLIDE_ROWS}"

echo "==> Raw screenshots saved to ${OUTPUT_DIR}"
if [[ "${RAW_ONLY}" -eq 0 ]]; then
  SPEC_PATH="${SPEC_PATH}" RAW_DIR="${RAW_DIR}" \
    "${SCRIPT_DIR}/app_store_screenshots.sh" --skip-capture --targets "${TARGET}"
fi
