#!/usr/bin/env bash
set -euo pipefail

# Standalone 6.9" App Store screenshot generator for Talus iOS (com.biermancollective.talus.app).
# Boots an iPhone 17 Pro Max Simulator headlessly via CoreSimulator, captures four App Store PNG
# screens (onboarding, offline map + selected waypoint, offline FTS5 search, SHA-256 pack integrity)
# into ~/.cache/talus-ios-screenshots/, and shuts down the simulator cleanly on exit.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IOS_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
BUNDLE_ID="com.biermancollective.talus.app"

SIMULATOR_NAME="${SIMULATOR_NAME:-iPhone 17 Pro Max}"
SIMULATOR_UDID="${SIMULATOR_UDID:-}"
CACHE_ROOT="${XDG_CACHE_HOME:-$HOME/.cache}/talus-ios-screenshots"
OUTPUT_DIR="${OUTPUT_DIR:-${CACHE_ROOT}/6.9-inch}"
DERIVED_DATA="${CACHE_ROOT}/DerivedData"
export TMPDIR="${CACHE_ROOT}/tmp"

usage() {
  cat <<'EOF'
Usage: ./scripts/capture-screenshots.sh [options]

Options:
  --output <dir>       Destination directory for PNG screenshots (default: ~/.cache/talus-ios-screenshots/6.9-inch)
  --device <name>      Simulator device name (default: "iPhone 17 Pro Max")
  --udid <uuid>        Explicit Simulator UDID override
  --skip-build         Reuse existing Debug-iphonesimulator TalusIOS.app build in DerivedData
  --dry-run            Validate configuration and exit without booting Simulator
  -h, --help           Show this help message
EOF
}

SKIP_BUILD=0
DRY_RUN=0
while [[ $# -gt 0 ]]; do
  case "$1" in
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

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "Dry-run validated:"
  echo "  BUNDLE_ID=${BUNDLE_ID}"
  echo "  SIMULATOR_NAME=${SIMULATOR_NAME}"
  echo "  OUTPUT_DIR=${OUTPUT_DIR}"
  echo "  TMPDIR=${TMPDIR}"
  exit 0
fi

XCODEBUILD_CMD="${XCODEBUILD_BIN:-xcodebuild}"
for tool in xcrun "${XCODEBUILD_CMD}" xcodegen python3; do
  if ! command -v "${tool}" >/dev/null 2>&1; then
    echo "ERROR: Required macOS tool '${tool}' is not installed." >&2
    exit 1
  fi
done

mkdir -p "${TMPDIR}" "${OUTPUT_DIR}" "${DERIVED_DATA}"

if [[ -z "${SIMULATOR_UDID}" ]]; then
  SIMULATOR_UDID="$(python3 - "${SIMULATOR_NAME}" <<'PY'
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

echo "==> Target 6.9\" Simulator: ${SIMULATOR_NAME} (${SIMULATOR_UDID})"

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

capture_scene() {
  local out_file="$1"
  local sheet="$2"
  local query="$3"
  local select_first="$4"
  local verify_integrity="$5"
  local seed_nav="${6:-0}"

  xcrun simctl terminate "${SIMULATOR_UDID}" "${BUNDLE_ID}" >/dev/null 2>&1 || true
  sleep 0.5

  SIMCTL_CHILD_TALUS_INITIAL_SHEET="${sheet}" \
  SIMCTL_CHILD_TALUS_INITIAL_SEARCH="${query}" \
  SIMCTL_CHILD_TALUS_SELECT_FIRST_RESULT="${select_first}" \
  SIMCTL_CHILD_TALUS_RUN_INTEGRITY_ON_LAUNCH="${verify_integrity}" \
  SIMCTL_CHILD_TALUS_SEED_DEMO_NAV="${seed_nav}" \
    xcrun simctl launch "${SIMULATOR_UDID}" "${BUNDLE_ID}" >/dev/null

  sleep 2.5
  xcrun simctl io "${SIMULATOR_UDID}" screenshot --type=png "${out_file}" >/dev/null
  echo "  Captured $(basename "${out_file}")"
}

echo "==> Capturing 6.9\" App Store screenshots into ${OUTPUT_DIR}..."
capture_scene "${OUTPUT_DIR}/01-onboarding-6.9in.png" "" "" "0" "0" "0"

# Seed a real SHA-256-verified PMTiles v3 + SQLite FTS5/R-Tree trip pack inside the Simulator data container
DATA_CONTAINER="$(xcrun simctl get_app_container "${SIMULATOR_UDID}" "${BUNDLE_ID}" data)"
python3 - "${DATA_CONTAINER}" <<'PY'
import gzip, hashlib, json, pathlib, sqlite3, struct, sys

container = pathlib.Path(sys.argv[1])
packs_root = container / "Library/Application Support/Talus/Packs"
packs_root.mkdir(parents=True, exist_ok=True)

# 1. Build a spec-valid PMTiles v3 vector archive covering Queenstown & Southern Alps, NZ
meta = gzip.compress(json.dumps({"vector_layers": [{"id": "earth"}, {"id": "water"}, {"id": "roads"}]}).encode())
tile_bytes = b"\x1a\x09\x78\x02\x0a\x05earth"
root_dir = gzip.compress(bytes([1, 0, len(tile_bytes), 1, 0]))
header = bytearray(127)
header[:8] = b"PMTiles\x03"
meta_off = 127 + len(root_dir)
data_off = meta_off + len(meta)
struct.pack_into(
    "<QQQQQQQQQQQ",
    header,
    8,
    127, len(root_dir), meta_off, len(meta), 0, 0, data_off, len(tile_bytes), 1, 1, 1,
)
header[96] = 1
header[97] = 2
header[98] = 1
header[99] = 1   # MVT
header[100] = 0  # minZoom
header[101] = 14 # maxZoom
# Bounds [168.35, -45.25, 169.10, -44.80] in E7 signed Int32
struct.pack_into("<iiii", header, 102, 1683500000, -452500000, 1691000000, -448000000)
struct.pack_into("<Bii", header, 118, 11, 1686626000, -450312000)
map_bytes = bytes(header) + root_dir + meta + tile_bytes
map_sha = hashlib.sha256(map_bytes).hexdigest()

# 2. Build a real FTS5 + R-Tree search.sqlite (user_version = 1)
stage_db = packs_root / ".seed-search.sqlite"
if stage_db.exists():
    stage_db.unlink()
conn = sqlite3.connect(str(stage_db))
conn.executescript("""
PRAGMA user_version = 1;
CREATE TABLE places (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  longitude REAL NOT NULL,
  latitude REAL NOT NULL
);
CREATE VIRTUAL TABLE place_search USING fts5(name, category, content='places', content_rowid='id', prefix='2 3');
CREATE VIRTUAL TABLE place_bounds USING rtree(id, west, east, south, north);
""")
places = [
    ("Queenstown Bay", "harbour", 168.6610, -45.0322),
    ("Ben Lomond Saddle", "alpine pass", 168.6184, -45.0089),
    ("Routeburn Alpine Shelter", "alpine hut", 168.3820, -44.8190),
    ("Remarkables Base Camp", "camp site", 168.8132, -45.0543),
    ("Skippers Canyon Overlook", "viewpoint", 168.6851, -44.8915),
    ("Moke Lake Trailhead", "camp site", 168.5654, -45.0018),
]
conn.executemany("INSERT INTO places(name, category, longitude, latitude) VALUES (?, ?, ?, ?)", places)
conn.executescript("""
INSERT INTO place_search(place_search) VALUES ('rebuild');
INSERT INTO place_bounds SELECT id, longitude, longitude, latitude, latitude FROM places;
""")
conn.commit()
conn.close()

search_bytes = stage_db.read_bytes()
stage_db.unlink()
search_sha = hashlib.sha256(search_bytes).hexdigest()

manifest = {
    "version": 1,
    "map": {
        "id": map_sha,
        "title": "Queenstown & Southern Alps",
        "source": "https://build.protomaps.com/20261210.pmtiles",
        "attribution": "© OpenStreetMap contributors · Protomaps",
        "license": "ODbL-1.0",
        "bytes": len(map_bytes),
        "sha256": map_sha,
        "bounds": [168.35, -45.25, 169.10, -44.80],
    },
    "files": [
        {"name": "map.pmtiles", "bytes": len(map_bytes), "sha256": map_sha},
        {"name": "search.sqlite", "bytes": len(search_bytes), "sha256": search_sha},
    ],
    "places": {
        "count": len(places),
        "source": "https://planet.openstreetmap.org/",
        "license": "ODbL-1.0",
        "attribution": "© OpenStreetMap contributors",
    },
}
canonical_manifest = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("utf-8")
version_id = hashlib.sha256(canonical_manifest).hexdigest()

pack_dir = packs_root / version_id
pack_dir.mkdir(parents=True, exist_ok=True)
(pack_dir / "map.pmtiles").write_bytes(map_bytes)
(pack_dir / "search.sqlite").write_bytes(search_bytes)
(pack_dir / "manifest.json").write_bytes(canonical_manifest)

# Seed a second verified regional pack on device so the multi-pack switcher renders in PackStatusSheet
lv_header = bytearray(header)
struct.pack_into("<iiii", lv_header, 102, -1065500000, 391300000, -1061400000, 394000000)
struct.pack_into("<Bii", lv_header, 118, 11, -1062925000, 392508000)
lv_map_bytes = bytes(lv_header) + root_dir + meta + tile_bytes
lv_map_sha = hashlib.sha256(lv_map_bytes).hexdigest()
lv_manifest = {
    "version": 1,
    "map": {
        "id": lv_map_sha,
        "title": "Leadville & Sawatch Range",
        "source": "https://build.protomaps.com/20261210.pmtiles",
        "attribution": "© OpenStreetMap contributors · Protomaps",
        "license": "ODbL-1.0",
        "bytes": len(lv_map_bytes),
        "sha256": lv_map_sha,
        "bounds": [-106.55, 39.13, -106.14, 39.40],
    },
    "files": [
        {"name": "map.pmtiles", "bytes": len(lv_map_bytes), "sha256": lv_map_sha},
        {"name": "search.sqlite", "bytes": len(search_bytes), "sha256": search_sha},
    ],
    "places": {
        "count": len(places),
        "source": "https://planet.openstreetmap.org/",
        "license": "ODbL-1.0",
        "attribution": "© OpenStreetMap contributors",
    },
}
lv_canonical = json.dumps(lv_manifest, sort_keys=True, separators=(",", ":")).encode("utf-8")
lv_version_id = hashlib.sha256(lv_canonical).hexdigest()
lv_dir = packs_root / lv_version_id
lv_dir.mkdir(parents=True, exist_ok=True)
(lv_dir / "map.pmtiles").write_bytes(lv_map_bytes)
(lv_dir / "search.sqlite").write_bytes(search_bytes)
(lv_dir / "manifest.json").write_bytes(lv_canonical)

(packs_root / "active").write_text(version_id, encoding="utf-8")
PY

capture_scene "${OUTPUT_DIR}/02-offline-map-6.9in.png" "" "Queenstown" "1" "0" "1"
capture_scene "${OUTPUT_DIR}/03-offline-search-6.9in.png" "placeSearch" "Alpine" "0" "0" "0"
capture_scene "${OUTPUT_DIR}/04-pack-integrity-6.9in.png" "packIntegrity" "" "0" "1" "0"
capture_scene "${OUTPUT_DIR}/05-field-navigation-6.9in.png" "fieldNavigation" "" "0" "0" "1"

echo "==> Verifying captured PNG dimensions..."
python3 - "${OUTPUT_DIR}" <<'PY'
import pathlib, struct, sys
out = pathlib.Path(sys.argv[1])
pngs = sorted(out.glob("*.png"))
if len(pngs) < 5:
    raise SystemExit(f"ERROR: Expected 5 screenshots in {out}, found {len(pngs)}")
for p in pngs:
    raw = p.read_bytes()
    assert raw[:8] == b"\x89PNG\r\n\x1a\n", f"{p} is not a valid PNG"
    w, h = struct.unpack(">II", raw[16:24])
    assert w > 0 and h > 0 and len(raw) > 8192, f"{p} looks empty ({w}x{h}, {len(raw)} bytes)"
    print(f"  {p.name}: {w}x{h} ({len(raw):,} bytes)")
PY

echo "==> Screenshots saved to ${OUTPUT_DIR}"
