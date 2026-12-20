#!/usr/bin/env bash
set -euo pipefail

# Automated Two-Node WAN-Blocked Field Acceptance Simulation (FL-03, FL-06, FL-07, FL-08).
# Simulates the end-to-end Home Rig -> Field Rig deployment and disconnected recovery
# workflow on a single machine using two isolated node directories and loopback servers:
#   Phase 1: Home Rig preparation & serving (5-layer Leadville library, trip pack, v1 collection)
#   Phase 2: Selective transfer to Field Rig (resumable HTTP pack fetch + staged collection sync/activate)
#   Phase 3: Home Rig disconnect & WAN-blocked Field Rig operation (all 6 services + headless Chromium UI)
#   Phase 4: Corrupted + deterministic SIGKILL-interrupted v2 update, cold restart, v2 promotion & rollback

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if [ -x "$HOME/.local/share/mise/installs/go/1.27.4/bin/go" ]; then
  unset GOROOT
  export PATH="$HOME/.local/share/mise/installs/go/1.27.4/bin:$PATH"
fi
if [ -x "$HOME/.local/share/mise/installs/bun/1.4.5/bin/bun" ]; then
  export PATH="$HOME/.local/share/mise/installs/bun/1.4.5/bin:$PATH"
fi

# Ensure a writable disk-backed short-path TMPDIR (>= 512 MiB free, <= 52 chars for Chrome UNIX sockets).
DEFAULT_CACHE_TMP="${XDG_CACHE_HOME:-$HOME/.cache}"
TMP_CANDIDATE="${TMPDIR:-$DEFAULT_CACHE_TMP}"
mkdir -p "$TMP_CANDIDATE"
AVAIL_KIB="$(df -Pk "$TMP_CANDIDATE" 2>/dev/null | awk 'NR==2 {print $4}' || echo 0)"
if [ "${AVAIL_KIB:-0}" -lt 524288 ] || [ "${#TMP_CANDIDATE}" -gt 52 ]; then
  TMP_CANDIDATE="$DEFAULT_CACHE_TMP"
  mkdir -p "$TMP_CANDIDATE"
fi
WORK_TMP="$(mktemp -d "$TMP_CANDIDATE/tfs.XXXXXX")"
export TMPDIR="$WORK_TMP/t"
mkdir -p "$TMPDIR"

BG_PIDS=()
INFLIGHT_PID_FILE=""
cleanup() {
  if [ -n "${INFLIGHT_PID_FILE:-}" ] && [ -r "$INFLIGHT_PID_FILE" ]; then
    local shim_pid
    shim_pid="$(cat "$INFLIGHT_PID_FILE" 2>/dev/null || true)"
    if [ -n "$shim_pid" ] && kill -0 "$shim_pid" 2>/dev/null; then
      kill -9 "$shim_pid" 2>/dev/null || true
    fi
  fi
  for pid in "${BG_PIDS[@]:-}"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill -9 "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  chmod -R u+rwX "$WORK_TMP" 2>/dev/null || true
  rm -rf "$WORK_TMP"
}
trap cleanup EXIT

now_sec() {
  python3 -c 'import time; print(f"{time.perf_counter():.6f}")'
}

elapsed_fmt() {
  python3 -c "import sys; print(f'{float(sys.argv[2]) - float(sys.argv[1]):.2f}s')" "$1" "$2"
}

dir_bytes() {
  python3 - "$1" <<'PY'
import os, sys
total = 0
for root, _, files in os.walk(sys.argv[1], followlinks=False):
    for name in files:
        p = os.path.join(root, name)
        if not os.path.islink(p) and os.path.isfile(p):
            total += os.path.getsize(p)
print(total)
PY
}

human_bytes() {
  python3 -c '
import sys
b = int(sys.argv[1])
if b >= 1_000_000:
    print(f"{b / 1_000_000:.2f} MB ({b:,} B)")
elif b >= 1_000:
    print(f"{b / 1_000:.1f} KB ({b:,} B)")
else:
    print(f"{b} B")
' "$1"
}

alloc_ports() {
  python3 - "$1" <<'PY'
import socket, sys
count = int(sys.argv[1])
socks = []
for _ in range(count):
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    socks.append(s)
print(" ".join(str(s.getsockname()[1]) for s in socks))
for s in socks:
    s.close()
PY
}

wait_http_ok() {
  local url="$1"
  local attempts="${2:-80}"
  for _ in $(seq 1 "$attempts"); do
    if curl -fsS "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.05
  done
  echo "FAIL: Timed out waiting for $url" >&2
  return 1
}

MAIN_WT="$(git worktree list --porcelain 2>/dev/null | awk '/^worktree / && !found {out=$2; found=1} END {print out}')"
find_shared_path() {
  local rel="$1"
  if [ -e "$REPO_ROOT/$rel" ]; then
    printf '%s\n' "$REPO_ROOT/$rel"
    return 0
  fi
  if [ -n "$MAIN_WT" ] && [ -e "$MAIN_WT/$rel" ]; then
    printf '%s\n' "$MAIN_WT/$rel"
    return 0
  fi
  return 1
}

SUMMARY_ROWS=()
record_phase() {
  local status="$1"
  local phase="$2"
  local duration="$3"
  local detail="$4"
  SUMMARY_ROWS+=("$(printf '%-6s  %-34s  %7s  %s' "$status" "$phase" "$duration" "$detail")")
}

SIM_START="$(now_sec)"

if [ ! -f "$REPO_ROOT/ui/vendor/maplibre-gl.mjs" ]; then
  bun install --frozen-lockfile --ignore-scripts >/dev/null
  bun run assets >/dev/null
fi

TALUS_BIN="${TALUS_BIN_OVERRIDE:-$WORK_TMP/bin/talus}"
if [ -z "${TALUS_BIN_OVERRIDE:-}" ]; then
  mkdir -p "$WORK_TMP/bin"
  CGO_ENABLED=0 go build -trimpath -o "$TALUS_BIN" .
fi

HOME_RIG="$WORK_TMP/home-rig"
FIELD_RIG="$WORK_TMP/field-rig"
mkdir -p "$HOME_RIG/flat-library" "$HOME_RIG/library" "$HOME_RIG/state" "$HOME_RIG/collections"
mkdir -p "$FIELD_RIG/library" "$FIELD_RIG/state"

read -r PORT_HOME PORT_FIELD PORT_CDP PORT_RECOVERY PORT_VALHALLA PORT_KIWIX PORT_MARTIN < <(alloc_ports 7)

# =============================================================================
# Phase 1 — Home Rig Preparation & Serving
# =============================================================================
printf '==> [Phase 1] Preparing and starting Talus Home Rig (127.0.0.1:%s)\n' "$PORT_HOME"
P1_START="$(now_sec)"

DATASET_MODE="leadville-pilot"
PILOT_LIB=""
PILOT_PACK=""
if [ "${TALUS_FIELD_SIM_SYNTHETIC:-0}" != "1" ] && \
   PILOT_LIB="$(find_shared_path "reference-data/pilot/library")" && \
   PILOT_PACK="$(find_shared_path "reference-data/pilot/leadville-trip")" && \
   [ -f "$PILOT_PACK/manifest.json" ]; then
  cp -a "$PILOT_LIB/." "$HOME_RIG/flat-library/"
  cp -a "$PILOT_PACK" "$HOME_RIG/pack"
  chmod -R u+rwX "$HOME_RIG/flat-library" "$HOME_RIG/pack"

  # Attach Leadville terrain hillshade and aerial orthoimagery rasters when available locally.
  RASTER_DIR=""
  if RASTER_DIR="$(find_shared_path ".local-tmp/pilot/rasters")" && \
     [ -f "$RASTER_DIR/hillshade.pmtiles" ] && [ -f "$RASTER_DIR/aerial.pmtiles" ]; then
    "$TALUS_BIN" import -library "$HOME_RIG/flat-library" \
      -title "Leadville USGS 3DEP Hillshade" \
      -role terrain \
      -vintage "2026-11-30" \
      -source "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/n40w107/USGS_1_n40w107.tif" \
      -license "Public Domain" \
      -attribution "USGS 3DEP" \
      "$RASTER_DIR/hillshade.pmtiles" >/dev/null
    "$TALUS_BIN" import -library "$HOME_RIG/flat-library" \
      -title "Leadville USGS Aerial Orthoimagery" \
      -role imagery \
      -vintage "2026-11-30" \
      -source "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer" \
      -license "Public Domain" \
      -attribution "USGS The National Map" \
      "$RASTER_DIR/aerial.pmtiles" >/dev/null
  else
    # Synthesize bounded Leadville terrain/imagery rasters if only the 3-layer git-ignored pilot is present.
    python3 - "$WORK_TMP" "$TALUS_BIN" "$HOME_RIG/flat-library" <<'PY'
import base64, gzip, json, os, struct, subprocess, sys
work, talus, out_lib = sys.argv[1:4]
png_1x1 = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
def write_raster(path, meta_obj):
    meta = gzip.compress(json.dumps(meta_obj).encode())
    root_dir = gzip.compress(bytes([1, 0, len(png_1x1), 1, 0]))
    header = bytearray(127)
    header[:8] = b"PMTiles\x03"
    meta_off = 127 + len(root_dir)
    data_off = meta_off + len(meta)
    struct.pack_into("<QQQQQQQQQQQ", header, 8,
        127, len(root_dir), meta_off, len(meta), 0, 0, data_off, len(png_1x1), 1, 1, 1)
    header[96], header[97], header[98], header[99], header[100], header[101] = 1, 2, 1, 2, 0, 13
    struct.pack_into("<iiii", header, 102, -1065500000, 391300000, -1061400000, 394000000)
    struct.pack_into("<Bii", header, 118, 11, -1062925000, 392508000)
    with open(path, "wb") as f:
        f.write(header + root_dir + meta + png_1x1)

hill = os.path.join(work, "synth-hill.pmtiles")
imag = os.path.join(work, "synth-imagery.pmtiles")
write_raster(hill, {"name": "Leadville 3DEP Hillshade", "type": "overlay"})
write_raster(imag, {"name": "Leadville USGS Aerial Imagery", "type": "baselayer"})
subprocess.check_call([
    talus, "import", "-library", out_lib, "-title", "Leadville 3DEP Hillshade",
    "-role", "terrain", "-vintage", "2026-11-30", "-source", "https://apps.nationalmap.gov/3dep",
    "-license", "Public Domain", "-attribution", "USGS", hill
], stdout=subprocess.DEVNULL)
subprocess.check_call([
    talus, "import", "-library", out_lib, "-title", "Leadville USGS Aerial Imagery",
    "-role", "imagery", "-vintage", "2026-11-30", "-source", "https://apps.nationalmap.gov/imagery",
    "-license", "Public Domain", "-attribution", "USGS", imag
], stdout=subprocess.DEVNULL)
PY
  fi
else
  DATASET_MODE="synthetic"
  python3 - "$WORK_TMP" "$TALUS_BIN" "$HOME_RIG/flat-library" "$HOME_RIG/pack" <<'PY'
import base64, gzip, json, os, struct, subprocess, sys
work, talus, out_lib, out_pack = sys.argv[1:5]

png_1x1 = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
mvt_tile = b"\x1a\x09\x78\x02\x0a\x05earth"

def write_pmtiles(path, tile_type, tile_bytes, meta_obj, pad_bytes=0):
    meta = gzip.compress(json.dumps(meta_obj).encode())
    payload = tile_bytes + (b"\x00" * pad_bytes)
    # Encode varint length cleanly for arbitrary payload sizes
    def varint(n):
        out = bytearray()
        while True:
            b = n & 0x7f
            n >>= 7
            if n:
                out.append(b | 0x80)
            else:
                out.append(b)
                return bytes(out)
    raw_dir = varint(1) + varint(0) + varint(len(tile_bytes)) + varint(1) + varint(0)
    root_dir = gzip.compress(raw_dir)
    header = bytearray(127)
    header[:8] = b"PMTiles\x03"
    meta_off = 127 + len(root_dir)
    data_off = meta_off + len(meta)
    struct.pack_into("<QQQQQQQQQQQ", header, 8,
        127, len(root_dir), meta_off, len(meta), 0, 0, data_off, len(payload), 1, 1, 1)
    header[96], header[97], header[98], header[99], header[100], header[101] = 1, 2, 1, tile_type, 0, 13
    struct.pack_into("<iiii", header, 102, -1065500000, 391300000, -1061400000, 394000000)
    struct.pack_into("<Bii", header, 118, 11, -1062925000, 392508000)
    with open(path, "wb") as f:
        f.write(header + root_dir + meta + payload)

src_tmp = os.path.join(work, "synth-inputs")
os.makedirs(src_tmp, exist_ok=True)
basemap_pm = os.path.join(src_tmp, "leadville.pmtiles")
terrain_pm = os.path.join(src_tmp, "hillshade.pmtiles")
imagery_pm = os.path.join(src_tmp, "aerial.pmtiles")
write_pmtiles(basemap_pm, 1, mvt_tile, {"vector_layers": [{"id": "earth"}, {"id": "roads"}, {"id": "water"}]}, pad_bytes=131072)
write_pmtiles(terrain_pm, 2, png_1x1, {"name": "USGS 3DEP Hillshade", "type": "overlay"}, pad_bytes=32768)
write_pmtiles(imagery_pm, 2, png_1x1, {"name": "USGS Aerial Orthoimagery", "type": "baselayer"}, pad_bytes=32768)

for title, role, src, lic, attr, path in [
    ("Leadville, Colorado", "basemap", "https://build.protomaps.com/20261129.pmtiles", "ODbL-1.0", "© OpenStreetMap contributors · Protomaps", basemap_pm),
    ("USGS 3DEP Hillshade", "terrain", "https://apps.nationalmap.gov/3dep", "Public Domain", "USGS 3DEP", terrain_pm),
    ("USGS Aerial Imagery", "imagery", "https://apps.nationalmap.gov/imagery", "Public Domain", "USGS", imagery_pm),
]:
    subprocess.check_call([
        talus, "import", "-library", out_lib, "-title", title, "-role", role,
        "-vintage", "2026-11-29", "-source", src, "-license", lic, "-attribution", attr, path
    ], stdout=subprocess.DEVNULL)

blm_path = os.path.join(src_tmp, "blm.geojson")
with open(blm_path, "w") as f:
    json.dump({"type": "FeatureCollection", "features": [{
        "type": "Feature", "properties": {"ADMIN_UNIT_NAME": "BLM Royal Gorge Field Office"},
        "geometry": {"type": "Polygon", "coordinates": [[[-106.42, 39.20], [-106.26, 39.20], [-106.26, 39.31], [-106.42, 39.31], [-106.42, 39.20]]]}
    }]}, f)
mvum_path = os.path.join(src_tmp, "mvum.geojson")
with open(mvum_path, "w") as f:
    json.dump({"type": "FeatureCollection", "features": [{
        "type": "Feature", "properties": {"ID": "110", "SEASONAL": "Yearlong"},
        "geometry": {"type": "LineString", "coordinates": [[-106.36, 39.22], [-106.29, 39.25]]}
    }]}, f)

subprocess.check_call([
    talus, "import", "-library", out_lib, "-title", "BLM Surface Management", "-role", "land-management",
    "-vintage", "2026-11-29", "-source", "https://gis.blm.gov/arcgis", "-license", "Public Domain", "-attribution", "BLM", blm_path
], stdout=subprocess.DEVNULL)
subprocess.check_call([
    talus, "import", "-library", out_lib, "-title", "USFS MVUM Roads", "-role", "mvum",
    "-vintage", "2026-11-29", "-source", "https://apps.fs.usda.gov/arcx", "-license", "Public Domain", "-attribution", "USFS", mvum_path
], stdout=subprocess.DEVNULL)

basemap_id = None
for d in os.listdir(out_lib):
    if len(d) == 64:
        m = json.load(open(os.path.join(out_lib, d, "manifest.json")))
        if m["title"] == "Leadville, Colorado":
            basemap_id = d
            break

pts_path = os.path.join(src_tmp, "places.geojson")
with open(pts_path, "w") as f:
    json.dump({"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-106.2925, 39.2508]}, "properties": {"name": "Leadville", "place": "town"}},
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-106.2861, 39.2422]}, "properties": {"name": "Leadville Ranger District", "information": "office"}},
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-106.3397, 39.2586]}, "properties": {"name": "Leadville Junction", "place": "hamlet"}}
    ]}, f)

subprocess.check_call([
    talus, "pack", "build", "-library", out_lib, "-archive", basemap_id,
    "-places", pts_path, "-out", out_pack, "-source", "https://download.geofabrik.de/north-america/us/colorado.html",
    "-license", "ODbL-1.0", "-attribution", "© OpenStreetMap contributors"
], stdout=subprocess.DEVNULL)
PY
fi

"$TALUS_BIN" verify -library "$HOME_RIG/flat-library" >/dev/null
"$TALUS_BIN" pack verify "$HOME_RIG/pack" >/dev/null

BUNDLE_V1="$HOME_RIG/collections/leadville-v1"
"$TALUS_BIN" collection build \
  -from-library "$HOME_RIG/flat-library" \
  -pack "$HOME_RIG/pack" \
  -id leadville \
  -version 2026.11.01 \
  -title "Leadville Field Collection v1" \
  -vintage "2026-11-29" \
  -source "https://build.protomaps.com/20261129.pmtiles" \
  -license "ODbL-1.0" \
  -attribution "© OpenStreetMap contributors · Protomaps · BLM · USFS · USGS" \
  -out "$BUNDLE_V1" >/dev/null

"$TALUS_BIN" collection sync \
  -library "$HOME_RIG/library" \
  -state "$HOME_RIG/state" \
  -activate "$BUNDLE_V1" >/dev/null

HOME_BUNDLE_BYTES="$(dir_bytes "$BUNDLE_V1")"
HOME_PACK_BYTES="$(dir_bytes "$HOME_RIG/pack")"

"$TALUS_BIN" serve \
  -library "$HOME_RIG/library" \
  -state "$HOME_RIG/state" \
  -pack "$HOME_RIG/pack" \
  -listen "127.0.0.1:$PORT_HOME" >/dev/null 2>&1 &
HOME_PID=$!
BG_PIDS+=("$HOME_PID")

wait_http_ok "http://127.0.0.1:$PORT_HOME/health"
HOME_COLS="$(curl -fsS "http://127.0.0.1:$PORT_HOME/api/collections")"
HOME_LIB_COUNT="$(python3 -c '
import json, sys, urllib.request
cols = json.loads(sys.argv[1])
assert cols["active"]["key"] == "leadville@2026.11.01", cols
inv = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{sys.argv[2]}/api/library").read().decode())
assert len(inv["entries"]) >= 5 and inv["unavailable"] == [], inv
assert inv["services"].get("PACK") == "/trip-pack/manifest.json", inv
print(len(inv["entries"]))
' "$HOME_COLS" "$PORT_HOME")"

P1_END="$(now_sec)"
P1_ELAPSED="$(elapsed_fmt "$P1_START" "$P1_END")"
record_phase "PASS" "Phase 1: Home Rig prep & serve" "$P1_ELAPSED" "mode=$DATASET_MODE, $HOME_LIB_COUNT layers, v1=$(human_bytes "$HOME_BUNDLE_BYTES")"

# =============================================================================
# Phase 2 — Selective Transfer to Field Rig
# =============================================================================
printf '==> [Phase 2] Transferring trip pack (resumable HTTP) and v1 collection to Field Rig\n'
P2_START="$(now_sec)"

# Seed an interrupted partial trip-pack transfer (first 4096 bytes of map.pmtiles) so `talus pack fetch`
# exercises HTTP Range resumption (`206 Partial Content`) against Home Rig before SHA-256 promotion.
python3 - "http://127.0.0.1:$PORT_HOME/trip-pack/manifest.json" "$FIELD_RIG/pack.partial" <<'PY'
import json, os, sys, urllib.request
manifest_url, partial_dir = sys.argv[1:3]
os.makedirs(partial_dir, mode=0o700, exist_ok=True)
raw_manifest = json.loads(urllib.request.urlopen(manifest_url, timeout=5).read().decode())
# Write compact JSON matching Go's json.Marshal(manifest) byte representation
canonical = json.dumps(raw_manifest, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
with open(os.path.join(partial_dir, "manifest.json"), "wb") as f:
    f.write(canonical)
map_url = manifest_url.rsplit("/", 1)[0] + "/map.pmtiles"
req = urllib.request.Request(map_url, headers={"Range": "bytes=0-4095"})
with urllib.request.urlopen(req, timeout=5) as resp:
    assert resp.status == 206
    chunk = resp.read()
    assert len(chunk) == 4096
with open(os.path.join(partial_dir, "map.pmtiles"), "wb") as f:
    f.write(chunk)
PY

"$TALUS_BIN" pack fetch -out "$FIELD_RIG/pack" "http://127.0.0.1:$PORT_HOME/trip-pack/manifest.json"
if [ -e "$FIELD_RIG/pack.partial" ]; then
  echo "FAIL: Expected pack.partial staging directory to be promoted cleanly" >&2
  exit 1
fi
"$TALUS_BIN" pack verify "$FIELD_RIG/pack"

PACK_PLACES_MATCHED="$(python3 - "$FIELD_RIG/pack/search.sqlite" "$HOME_RIG/pack" "$FIELD_RIG/pack" <<'PY'
import filecmp, json, os, sqlite3, sys
db_path, src_pack, dst_pack = sys.argv[1:4]
assert json.load(open(os.path.join(src_pack, "manifest.json"))) == json.load(open(os.path.join(dst_pack, "manifest.json"))), "manifest semantic mismatch"
for name in ("map.pmtiles", "search.sqlite"):
    assert filecmp.cmp(os.path.join(src_pack, name), os.path.join(dst_pack, name), shallow=False), f"mismatch on {name}"
conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
try:
    quick = conn.execute("PRAGMA quick_check").fetchone()[0]
    u_ver = conn.execute("PRAGMA user_version").fetchone()[0]
    assert quick == "ok" and u_ver == 1, (quick, u_ver)
    rows = conn.execute(
        'SELECT p.name FROM place_search JOIN places p ON p.id=place_search.rowid WHERE place_search MATCH \'"Leadville"*\' LIMIT 20'
    ).fetchall()
    assert len(rows) >= 1
    print(len(rows))
finally:
    conn.close()
PY
)"

SYNC_METHOD="rsync"
if ! command -v rsync >/dev/null 2>&1; then
  SYNC_METHOD="copy"
fi
"$TALUS_BIN" collection sync \
  -library "$FIELD_RIG/library" \
  -state "$FIELD_RIG/state" \
  -method "$SYNC_METHOD" \
  "$BUNDLE_V1" >/dev/null

"$TALUS_BIN" collection activate \
  -library "$FIELD_RIG/library" \
  -state "$FIELD_RIG/state" \
  "leadville@2026.11.01" >/dev/null

"$TALUS_BIN" verify -library "$FIELD_RIG/library" >/dev/null
INSPECT_V1="$("$TALUS_BIN" collection inspect -library "$FIELD_RIG/library" active)"
FIELD_V1_BYTES="$(python3 -c '
import json, sys
rep = json.loads(sys.argv[1])
assert rep["key"] == "leadville@2026.11.01" and rep["state"] == "active" and rep["verified"] is True, rep
print(rep["installedBytes"])
' "$INSPECT_V1")"
FIELD_PACK_BYTES="$(dir_bytes "$FIELD_RIG/pack")"

P2_END="$(now_sec)"
P2_ELAPSED="$(elapsed_fmt "$P2_START" "$P2_END")"
record_phase "PASS" "Phase 2: Selective rig transfer" "$P2_ELAPSED" "pack=$(human_bytes "$FIELD_PACK_BYTES") (resumed), sync=$SYNC_METHOD, collection=$(human_bytes "$FIELD_V1_BYTES")"

# =============================================================================
# Phase 3 — Disconnect Home Rig & WAN-Blocked Field Operation
# =============================================================================
printf '==> [Phase 3] Disconnecting Home Rig and exercising WAN-blocked Field Rig (127.0.0.1:%s)\n' "$PORT_FIELD"
P3_START="$(now_sec)"

# Stop Home Rig completely and confirm port A refuses connections.
kill "$HOME_PID" 2>/dev/null || true
wait "$HOME_PID" 2>/dev/null || true
if curl -fsS "http://127.0.0.1:$PORT_HOME/health" >/dev/null 2>&1; then
  echo "FAIL: Home Rig is still reachable on 127.0.0.1:$PORT_HOME after shutdown" >&2
  exit 1
fi

# Start local loopback offline companion service stubs for Valhalla routing,
# Kiwix reference, and Martin tile catalog (all cleaned up in trap cleanup EXIT).
VALHALLA_URL="http://127.0.0.1:$PORT_VALHALLA"
KIWIX_URL="http://127.0.0.1:$PORT_KIWIX"
MARTIN_BASE_URL="http://127.0.0.1:$PORT_MARTIN"
MARTIN_URL="$MARTIN_BASE_URL/catalog"

STUB_SERVERS_PY="$WORK_TMP/offline-service-stubs.py"
cat > "$STUB_SERVERS_PY" <<'PY'
import json
import math
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def parse_lat_lon_list(items):
    if not isinstance(items, list) or len(items) < 2:
        return None
    parsed = []
    for item in items:
        if not isinstance(item, dict) or "lat" not in item or "lon" not in item:
            return None
        try:
            lat = float(item["lat"])
            lon = float(item["lon"])
        except (TypeError, ValueError):
            return None
        if not (math.isfinite(lat) and math.isfinite(lon) and -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
            return None
        parsed.append((lat, lon))
    return parsed


def encode_polyline6(coords_lat_lon):
    out = []
    prev_lat = 0
    prev_lon = 0
    for lat, lon in coords_lat_lon:
        lat_i = int(round(lat * 1_000_000))
        lon_i = int(round(lon * 1_000_000))
        for delta in (lat_i - prev_lat, lon_i - prev_lon):
            val = ~(delta << 1) if delta < 0 else (delta << 1)
            while val >= 0x20:
                out.append(chr((0x20 | (val & 0x1F)) + 63))
                val >>= 5
            out.append(chr(val + 63))
        prev_lat = lat_i
        prev_lon = lon_i
    return "".join(out)


class ValhallaHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def _send_json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.rstrip("/") in ("", "/status"):
            self._send_json(200, {"version": "3.1.4", "tileset_last_modified": 1732924800})
            return
        self._send_json(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
        except json.JSONDecodeError:
            self._send_json(400, {"error": "invalid json"})
            return

        path = self.path.rstrip("/")
        if path == "/route":
            parsed_locs = parse_lat_lon_list(payload.get("locations"))
            if parsed_locs is None:
                self._send_json(400, {"error_code": 120, "error": "locations must contain at least 2 valid lat/lon objects"})
                return
            start, end = parsed_locs[0], parsed_locs[-1]
            mid = ((start[0] + end[0]) / 2.0, (start[1] + end[1]) / 2.0)
            pts = [start, mid, end]
            shape = encode_polyline6(pts)
            self._send_json(
                200,
                {
                    "trip": {
                        "summary": {"length": 16.42, "time": 1245},
                        "legs": [
                            {
                                "summary": {"length": 16.42, "time": 1245},
                                "shape": shape,
                                "maneuvers": [
                                    {
                                        "instruction": "Head southwest on Harrison Ave / US 24.",
                                        "length": 4.22,
                                        "time": 325,
                                        "street_names": ["Harrison Ave", "US 24"],
                                    },
                                    {
                                        "instruction": "Turn right onto CO 300 / Halfmoon Creek Rd.",
                                        "length": 12.20,
                                        "time": 920,
                                        "street_names": ["CO 300", "Halfmoon Creek Rd"],
                                    },
                                    {
                                        "instruction": "Arrive at destination inside Leadville corridor.",
                                        "length": 0.0,
                                        "time": 0,
                                    },
                                ],
                            }
                        ],
                    }
                },
            )
            return

        if path == "/height":
            if parse_lat_lon_list(payload.get("shape")) is None:
                self._send_json(400, {"error_code": 120, "error": "shape must contain at least 2 valid lat/lon objects"})
                return
            self._send_json(
                200,
                {
                    "range_height": [
                        [0.0, 3094.0],
                        [8.21, 3148.5],
                        [16.42, 3060.0],
                    ]
                },
            )
            return

        self._send_json(404, {"error": "not found"})


class KiwixHandler(BaseHTTPRequestHandler):
    HTML = (
        "<!doctype html><html lang='en'><head><meta charset='utf-8'>"
        "<title>Leadville - Wikivoyage Offline Reference</title></head>"
        "<body><h1>Leadville</h1>"
        "<p>Offline Wikivoyage reference for Leadville, Colorado (10,152 ft), "
        "San Isabel National Forest, Halfmoon Creek, and Twin Lakes.</p></body></html>"
    ).encode("utf-8")

    def log_message(self, format, *args):
        return

    def do_HEAD(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(self.HTML)))
        self.end_headers()

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(self.HTML)))
        self.end_headers()
        self.wfile.write(self.HTML)


class MartinHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def do_GET(self):
        path = self.path.rstrip("/")
        if path in ("", "/health"):
            body = b"OK\n"
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/catalog":
            body = b"{}"
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self.end_headers()


def main():
    port_valhalla, port_kiwix, port_martin = (int(p) for p in sys.argv[1:4])
    servers = [
        ThreadingHTTPServer(("127.0.0.1", port_valhalla), ValhallaHandler),
        ThreadingHTTPServer(("127.0.0.1", port_kiwix), KiwixHandler),
        ThreadingHTTPServer(("127.0.0.1", port_martin), MartinHandler),
    ]
    threads = [threading.Thread(target=s.serve_forever, daemon=True) for s in servers]
    for t in threads:
        t.start()
    try:
        for t in threads:
            t.join()
    except KeyboardInterrupt:
        for s in servers:
            s.shutdown()


if __name__ == "__main__":
    main()
PY

python3 "$STUB_SERVERS_PY" "$PORT_VALHALLA" "$PORT_KIWIX" "$PORT_MARTIN" >/dev/null 2>&1 &
STUBS_PID=$!
BG_PIDS+=("$STUBS_PID")

wait_http_ok "$VALHALLA_URL/status"
wait_http_ok "$KIWIX_URL/"
wait_http_ok "$MARTIN_BASE_URL/health"
wait_http_ok "$MARTIN_URL"

FIELD_TOKEN="field-rig-operator-secret-token"
TALUS_OPERATOR_TOKEN="$FIELD_TOKEN" \
  TALUS_ROUTING_URL="$VALHALLA_URL" \
  TALUS_KIWIX_URL="$KIWIX_URL" \
  TALUS_MARTIN_URL="$MARTIN_URL" \
  "$TALUS_BIN" serve \
  -library "$FIELD_RIG/library" \
  -state "$FIELD_RIG/state" \
  -pack "$FIELD_RIG/pack" \
  -listen "127.0.0.1:$PORT_FIELD" >/dev/null 2>&1 &
FIELD_PID=$!
BG_PIDS+=("$FIELD_PID")

wait_http_ok "http://127.0.0.1:$PORT_FIELD/health"

API_AUDIT="$(python3 - "$PORT_FIELD" "$FIELD_TOKEN" <<'PY'
import json, sys, urllib.error, urllib.parse, urllib.request

port, token = sys.argv[1:3]
base = f"http://127.0.0.1:{port}"

def get_json(path, headers=None):
    req = urllib.request.Request(base + path, headers=headers or {})
    with urllib.request.urlopen(req, timeout=5) as r:
        return r.status, json.loads(r.read().decode())

def post_json(path, payload):
    req = urllib.request.Request(
        base + path,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as r:
        return r.status, json.loads(r.read().decode())

st, health = get_json("/health")
assert st == 200 and health["status"] == "ready", health

st, lib = get_json("/api/library")
assert st == 200 and len(lib["entries"]) >= 5 and lib["unavailable"] == [], lib
for svc_key in ("ROUTING", "KIWIX", "MARTIN", "PACK", "SEARCH"):
    assert svc_key in lib.get("services", {}), (svc_key, lib.get("services"))

st, caps = get_json("/api/capabilities")
cap_map = caps.get("capabilities", caps)
for key in ("basemap", "terrain", "imagery", "overlays", "search", "routing", "martin", "kiwix", "tripPack"):
    item = cap_map[key]
    state = item["state"] if isinstance(item, dict) else item
    assert state == "ready", (key, item)

st, search = get_json("/api/search?q=Leadville&bbox=-106.55,39.13,-106.14,39.40")
assert st == 200 and len(search["results"]) >= 1, search
assert any("leadville" in hit["name"].lower() for hit in search["results"]), search

st, route = post_json(
    "/api/route",
    {
        "costing": "auto",
        "waypoints": [
            {"longitude": -106.2925, "latitude": 39.2508, "name": "Leadville"},
            {"longitude": -106.4250, "latitude": 39.1605, "name": "Halfmoon"},
        ],
    },
)
assert st == 200, st
assert route["geometry"]["type"] == "LineString" and len(route["geometry"]["coordinates"]) >= 2, route
assert route["distanceKm"] > 0 and len(route["maneuvers"]) >= 2, route
assert len(route.get("elevationProfile") or []) >= 2, route
assert route.get("ascentMeters", 0) > 0 and route.get("descentMeters", 0) > 0, route
assert route["withinMapBounds"] is True, route
assert "MVUM" in route.get("disclaimer", ""), route

# Probe the Kiwix and Martin URLs advertised by Talus via /api/library.
advertised_kiwix = lib["services"]["KIWIX"]
advertised_martin = lib["services"]["MARTIN"]
with urllib.request.urlopen(advertised_kiwix, timeout=5) as r:
    kiwix_html = r.read().decode("utf-8")
    assert r.status == 200 and "Leadville" in kiwix_html, (r.status, kiwix_html[:120])

with urllib.request.urlopen(advertised_martin, timeout=5) as r:
    assert r.status == 200 and isinstance(json.loads(r.read().decode("utf-8")), dict), r.status
martin_parsed = urllib.parse.urlparse(advertised_martin)
martin_health_url = f"{martin_parsed.scheme}://{martin_parsed.netloc}/health"
with urllib.request.urlopen(martin_health_url, timeout=5) as r:
    assert r.status == 200 and "OK" in r.read().decode("utf-8"), r.status

st, cols = get_json("/api/collections")
assert st == 200 and cols["active"]["key"] == "leadville@2026.11.01", cols

st, disc = get_json("/api/discovery")
assert st == 200 and str(port) in json.dumps(disc), disc

# Verify unauthenticated operator probe is rejected with 401 and Bearer token succeeds with all services healthy.
try:
    urllib.request.urlopen(f"{base}/api/operator/services/health", timeout=5)
    raise AssertionError("expected 401 without operator token")
except urllib.error.HTTPError as err:
    assert err.code == 401, err.code

st, op_health = get_json("/api/operator/services/health", {"Authorization": f"Bearer {token}"})
assert st == 200 and op_health["status"] == "healthy", op_health
assert op_health["libraryReady"] is True and op_health["archiveCount"] >= 5, op_health
svc_by_name = {svc["name"]: svc for svc in op_health.get("services", [])}
for svc_name in ("MARTIN", "KIWIX", "ROUTING", "SEARCH"):
    assert svc_by_name.get(svc_name, {}).get("status") == "healthy", (svc_name, svc_by_name)

print(
    f"{len(lib['entries'])} archives, 9/9 capabilities ready, op=healthy, "
    f"{len(search['results'])} search hits, route={route['distanceKm']:.2f}km ({len(route['maneuvers'])} steps, "
    f"+{route['ascentMeters']:.0f}m/-{route['descentMeters']:.0f}m), kiwix+martin ok"
)
PY
)"

BROWSER_BIN=""
for candidate in google-chrome-stable chromium chromium-browser google-chrome; do
  if command -v "$candidate" >/dev/null 2>&1; then
    BROWSER_BIN="$(command -v "$candidate")"
    break
  fi
done
if [ -z "$BROWSER_BIN" ]; then
  echo "FAIL: Headless Chromium/Chrome binary is required for WAN-blocked field UI proof" >&2
  exit 1
fi

CHROME_PROFILE="$WORK_TMP/cp"
CHROME_XDG="$WORK_TMP/xdg"
mkdir -p "$CHROME_PROFILE" "$CHROME_XDG"
XDG_CONFIG_HOME="$CHROME_XDG" env -u DISPLAY -u WAYLAND_DISPLAY "$BROWSER_BIN" \
  --headless=new \
  --ozone-platform=headless \
  --use-gl=angle \
  --use-angle=swiftshader \
  --no-sandbox \
  --disable-dev-shm-usage \
  --no-first-run \
  --no-default-browser-check \
  --user-data-dir="$CHROME_PROFILE" \
  --remote-debugging-address=127.0.0.1 \
  --remote-debugging-port="$PORT_CDP" \
  --remote-allow-origins='*' \
  --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost" \
  about:blank >/dev/null 2>&1 &
CHROME_PID=$!
BG_PIDS+=("$CHROME_PID")

wait_http_ok "http://127.0.0.1:$PORT_CDP/json/version"

CDP_CHECK_TS="$WORK_TMP/cdp-field-check.ts"
cat > "$CDP_CHECK_TS" <<'EOF'
import assert from "node:assert/strict";

const fieldBase = process.env.TALUS_FIELD_URL;
const debuggerOrigin = new URL(process.env.TALUS_CDP_URL).origin;
const expectedOrigin = new URL(fieldBase).origin;

const newTab = await fetch(`${debuggerOrigin}/json/new?about:blank`, { method: "PUT" });
assert.ok(newTab.ok, "Failed to open isolated headless tab");
const tab = await newTab.json();
const socket = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

let nextID = 0;
const pending = new Map();
const requests = [];
socket.addEventListener("message", ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.method === "Network.requestWillBeSent") {
    requests.push(msg.params.request.url);
  }
  if (!msg.id) return;
  const entry = pending.get(msg.id);
  if (!entry) return;
  pending.delete(msg.id);
  clearTimeout(entry.timeout);
  if (msg.error) entry.reject(new Error(msg.error.message));
  else entry.resolve(msg.result);
});

function call(method, params = {}) {
  const id = ++nextID;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP ${method} timed out`));
    }, 8000);
    pending.set(id, { resolve, reject, timeout });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const res = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description ?? expression);
  }
  return res.result.value;
}

async function until(expression) {
  for (let i = 0; i < 120; i++) {
    const val = await evaluate(expression);
    if (val) return val;
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for: ${expression}`);
}

try {
  await call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      window.__talusCspViolations = [];
      window.addEventListener("securitypolicyviolation", event => {
        window.__talusCspViolations.push(event.blockedURI || event.violatedDirective);
      });
    `,
  });
  await call("Network.enable");
  await call("Network.setCacheDisabled", { cacheDisabled: true });
  await call("Page.navigate", { url: fieldBase });

  await until('Boolean(document.querySelector("#map canvas")) && document.querySelector("#credit")?.hidden === false');

  const uiCounts = await evaluate(`({
    overlays: document.querySelectorAll("#overlay-list li").length,
    rasters: document.querySelectorAll("#raster-list li").length,
    canvasWidth: document.querySelector("#map canvas")?.width ?? 0
  })`);
  assert.ok(uiCounts.overlays >= 2, `Expected >=2 overlays, got ${uiCounts.overlays}`);
  assert.ok(uiCounts.rasters >= 2, `Expected >=2 raster layers, got ${uiCounts.rasters}`);
  assert.ok(uiCounts.canvasWidth > 0, "Expected non-zero MapLibre canvas width");

  // Activate Navigate tab if present in tabbed UI layouts, then submit offline Leadville search.
  await evaluate(`(() => {
    const navTab = Array.from(document.querySelectorAll('[role="tab"], [data-tab]'))
      .find(el => /navigate|search/i.test(el.textContent || "") || /navigate/i.test(el.dataset?.tab || ""));
    if (navTab) navTab.click();
    const input = document.querySelector("#search-input");
    const form = document.querySelector("#search-form");
    input.value = "Leadville";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    form.requestSubmit();
  })()`);

  const hitCount = await until('document.querySelectorAll("#search-results li, #search-results .search-hit").length');
  assert.ok(hitCount >= 1, "Expected offline search results in UI");
  await evaluate('document.querySelector("#search-results button, #search-results .search-hit")?.click()');

  // Exercise interactive offline Valhalla routing drawer and verify maneuvers + MVUM disclaimer.
  await evaluate('document.querySelector("#route-toggle")?.click()');
  await until('Boolean(document.querySelector("#route-form"))');
  await evaluate(`(() => {
    const start = document.querySelector("#route-start");
    const end = document.querySelector("#route-end");
    const form = document.querySelector("#route-form");
    start.value = "-106.2925, 39.2508";
    end.value = "-106.4250, 39.1605";
    form.requestSubmit();
  })()`);

  const routeSteps = await until('document.querySelectorAll("#route-maneuvers li").length');
  assert.ok(routeSteps >= 2, `Expected >=2 rendered route maneuvers, got ${routeSteps}`);
  const routeCheck = await evaluate(`({
    statusError: document.querySelector("#route-status")?.dataset?.error ?? "",
    summaryText: document.querySelector("#route-summary")?.textContent ?? "",
    disclaimer: document.querySelector("#route-disclaimer")?.textContent ?? "",
    elevationHidden: document.querySelector("#route-elevation")?.hidden ?? true,
    elevationSvgWidth: document.querySelector("#route-elevation-svg")?.getBoundingClientRect().width ?? 0,
    elevationSvgHeight: document.querySelector("#route-elevation-svg")?.getBoundingClientRect().height ?? 0
  })`);
  assert.notEqual(routeCheck.statusError, "true", `Unexpected route error state: ${routeCheck.summaryText}`);
  assert.match(routeCheck.disclaimer, /MVUM/, `Expected MVUM legality disclaimer in UI, got: ${routeCheck.disclaimer}`);
  assert.equal(routeCheck.elevationHidden, false, "Expected #route-elevation profile to be visible in UI");
  assert.ok(
    routeCheck.elevationSvgWidth > 0 && routeCheck.elevationSvgHeight > 0,
    `Expected rendered #route-elevation-svg, got ${routeCheck.elevationSvgWidth}x${routeCheck.elevationSvgHeight}`,
  );

  const cspViolations = await evaluate("window.__talusCspViolations ?? []");
  assert.equal(cspViolations.length, 0, `Blocked external CSP violations attempted: ${cspViolations.join(", ")}`);

  const netUrls = requests.filter(u => /^https?:|^wss?:/.test(u));
  const external = netUrls.filter(u => new URL(u).origin !== expectedOrigin);
  assert.equal(external.length, 0, `Unexpected non-Field-Rig network requests: ${external.join(", ")}`);

  console.log(JSON.stringify({
    localRequests: netUrls.length,
    externalRequests: external.length,
    searchHits: hitCount,
    routeSteps,
  }));
} finally {
  socket.close();
  await fetch(`${debuggerOrigin}/json/close/${tab.id}`);
}
EOF

CDP_RESULT="$(env -u DISPLAY -u WAYLAND_DISPLAY \
  TALUS_FIELD_URL="http://127.0.0.1:$PORT_FIELD/" \
  TALUS_CDP_URL="http://127.0.0.1:$PORT_CDP" \
  bun "$CDP_CHECK_TS")"

kill "$CHROME_PID" 2>/dev/null || true
wait "$CHROME_PID" 2>/dev/null || true

BROWSER_LOCAL_REQS="$(python3 -c 'import json, sys; d=json.loads(sys.argv[1]); assert d["externalRequests"] == 0; print(d["localRequests"])' "$CDP_RESULT")"

P3_END="$(now_sec)"
P3_ELAPSED="$(elapsed_fmt "$P3_START" "$P3_END")"
record_phase "PASS" "Phase 3: Standalone WAN-blocked UI" "$P3_ELAPSED" "Home Rig off, $API_AUDIT, $BROWSER_LOCAL_REQS local / 0 WAN reqs"

# =============================================================================
# Phase 4 — Interrupted v2 Update & Cold Restart Recovery
# =============================================================================
printf '==> [Phase 4] Injecting corrupted & SIGKILL-interrupted v2 updates + cold Field Rig restart\n'
P4_START="$(now_sec)"

# Build a v2 collection source with an extra 12 MiB archive so SIGKILL hits an in-flight copy.
V2_LIB="$WORK_TMP/v2-prep-lib"
cp -a "$HOME_RIG/flat-library" "$V2_LIB"
python3 - "$WORK_TMP" "$TALUS_BIN" "$V2_LIB" <<'PY'
import os, struct, subprocess, sys
work, talus, lib = sys.argv[1:4]
blob = bytearray(12 * 1024 * 1024)
blob[:8] = b"PMTiles\x03"
struct.pack_into("<iiii", blob, 102, -1065500000, 391300000, -1061000000, 394200000)
for idx in range(127, 8192):
    blob[idx] = (idx * 17) & 0xff
pm = os.path.join(work, "v2-corridor.pmtiles")
with open(pm, "wb") as f:
    f.write(blob)
subprocess.check_call([
    talus, "import", "-library", lib, "-title", "Leadville Extended Corridor v2",
    "-source", "https://build.protomaps.com/20261130.pmtiles",
    "-license", "ODbL-1.0", "-attribution", "OpenStreetMap", pm
], stdout=subprocess.DEVNULL)
PY

BUNDLE_V2="$WORK_TMP/leadville-v2"
"$TALUS_BIN" collection build \
  -from-library "$V2_LIB" \
  -pack "$HOME_RIG/pack" \
  -id leadville \
  -version 2026.11.29 \
  -title "Leadville Field Collection v2" \
  -vintage "2026-11-30" \
  -source "https://build.protomaps.com/20261130.pmtiles" \
  -license "ODbL-1.0" \
  -attribution "© OpenStreetMap contributors · Protomaps · BLM · USFS · USGS" \
  -out "$BUNDLE_V2" >/dev/null

# 4a: Stage a byte-corrupted v2 bundle -> must fail SHA-256 verification and record a failed job in jobs.json.
BUNDLE_V2_CORRUPT="$WORK_TMP/leadville-v2-corrupt"
cp -a "$BUNDLE_V2" "$BUNDLE_V2_CORRUPT"
python3 - "$BUNDLE_V2_CORRUPT" <<'PY'
import json, os, sys
bundle = sys.argv[1]
manifest = json.load(open(os.path.join(bundle, "collection.json")))
target = next(a["path"] for a in manifest["artifacts"] if a["path"].endswith(".pmtiles"))
full = os.path.join(bundle, target)
with open(full, "r+b") as f:
    f.seek(min(256, os.path.getsize(full) - 4))
    orig = f.read(4)
    f.seek(min(256, os.path.getsize(full) - 4))
    f.write(bytes(b ^ 0xff for b in orig))
PY

set +e
"$TALUS_BIN" collection sync \
  -library "$FIELD_RIG/library" \
  -state "$FIELD_RIG/state" \
  -method copy \
  -activate "$BUNDLE_V2_CORRUPT" >/dev/null 2>&1
CORRUPT_RC=$?
set -e
if [ "$CORRUPT_RC" -eq 0 ]; then
  echo "FAIL: Expected corrupted v2 collection sync to fail SHA-256 verification" >&2
  exit 1
fi

# 4b: Start a clean v2 sync with a deterministic mid-transfer synchronization gate so
# SIGKILL always strikes while talus collection sync holds the partial staging lock and has
# written a truncated artifact prefix (never racing fast NVMe completion).
SHIM_DIR="$WORK_TMP/sigkill-shim"
INFLIGHT_PID_FILE="$WORK_TMP/v2-sync-inflight.pid"
TRUNCATED_REL_FILE="$WORK_TMP/v2-truncated-rel.txt"
mkdir -p "$SHIM_DIR"
cat > "$SHIM_DIR/rsync" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
src=""
dst=""
for arg in "$@"; do
  src="$dst"
  dst="$arg"
done
# Remove any stale copied payload from 4a, keep .manifest.lock, and write a partial 64 KiB prefix.
find "$dst" -mindepth 1 -maxdepth 1 ! -name '.manifest.lock' -exec rm -rf -- {} +
cp "$src/collection.json" "$dst/collection.json"
first_pm="$(find "$src" -type f -name '*.pmtiles' -size +64k -print -quit)"
if [ -z "$first_pm" ]; then
  echo "FAIL: Expected at least one .pmtiles file >64 KiB in $src" >&2
  exit 1
fi
rel="${first_pm#"$src"}"
rel="${rel#/}"
mkdir -p "$dst/$(dirname "$rel")"
dd if="$first_pm" of="$dst/$rel" bs=1024 count=64 status=none
printf '%s\n' "$rel" > "$TALUS_SIGKILL_TRUNC_REL.tmp"
mv "$TALUS_SIGKILL_TRUNC_REL.tmp" "$TALUS_SIGKILL_TRUNC_REL"
printf '%s\n' "$$" > "$TALUS_SIGKILL_MARKER.tmp"
mv "$TALUS_SIGKILL_MARKER.tmp" "$TALUS_SIGKILL_MARKER"
exec sleep 60
EOF
chmod +x "$SHIM_DIR/rsync"

TALUS_SIGKILL_MARKER="$INFLIGHT_PID_FILE" TALUS_SIGKILL_TRUNC_REL="$TRUNCATED_REL_FILE" PATH="$SHIM_DIR:$PATH" "$TALUS_BIN" collection sync \
  -library "$FIELD_RIG/library" \
  -state "$FIELD_RIG/state" \
  -method rsync \
  "$BUNDLE_V2" >/dev/null 2>&1 &
V2_SYNC_PID=$!
BG_PIDS+=("$V2_SYNC_PID")

SHIM_WAIT_OK=0
for _ in $(seq 1 250); do
  if [ -f "$INFLIGHT_PID_FILE" ]; then
    SHIM_WAIT_OK=1
    break
  fi
  if ! kill -0 "$V2_SYNC_PID" 2>/dev/null; then
    echo "FAIL: v2 collection sync exited before mid-transfer SIGKILL gate" >&2
    exit 1
  fi
  sleep 0.02
done
if [ "$SHIM_WAIT_OK" -ne 1 ]; then
  echo "FAIL: Timed out waiting for deterministic mid-transfer sync gate" >&2
  exit 1
fi
if ! kill -0 "$V2_SYNC_PID" 2>/dev/null; then
  echo "FAIL: v2 collection sync was not live when SIGKILL arrived" >&2
  exit 1
fi
SHIM_PID="$(cat "$INFLIGHT_PID_FILE")"
kill -9 "$V2_SYNC_PID" 2>/dev/null || true
kill -9 "$SHIM_PID" 2>/dev/null || true
kill -9 "$FIELD_PID" 2>/dev/null || true
wait "$V2_SYNC_PID" 2>/dev/null || true
wait "$FIELD_PID" 2>/dev/null || true
for _ in $(seq 1 50); do
  if ! kill -0 "$SHIM_PID" 2>/dev/null; then
    break
  fi
  sleep 0.01
done

PARTIAL_V2_DIR="$FIELD_RIG/library/staging/leadville@2026.11.29.partial"
if [ ! -d "$PARTIAL_V2_DIR" ] || [ -e "$FIELD_RIG/library/staging/leadville@2026.11.29" ]; then
  echo "FAIL: Expected interrupted leadville@2026.11.29.partial without promoted v2 staging dir" >&2
  exit 1
fi
TRUNC_REL="$(cat "$TRUNCATED_REL_FILE")"
PARTIAL_FILE="$PARTIAL_V2_DIR/$TRUNC_REL"
SOURCE_FILE="$BUNDLE_V2/$TRUNC_REL"
if [ ! -f "$PARTIAL_FILE" ] || [ ! -f "$SOURCE_FILE" ]; then
  echo "FAIL: Missing truncated partial artifact ($PARTIAL_FILE) or source ($SOURCE_FILE)" >&2
  exit 1
fi
PARTIAL_SIZE="$(stat -c '%s' "$PARTIAL_FILE")"
SOURCE_SIZE="$(stat -c '%s' "$SOURCE_FILE")"
if [ "$PARTIAL_SIZE" -ne 65536 ] || [ "$PARTIAL_SIZE" -ge "$SOURCE_SIZE" ]; then
  echo "FAIL: Expected truncated partial file of 65536 B (< source $SOURCE_SIZE B), got $PARTIAL_SIZE B" >&2
  exit 1
fi

# Cold-restart Field Rig on ephemeral port C and verify v1 remains active, verified, and serving maps + search.
TALUS_OPERATOR_TOKEN="$FIELD_TOKEN" \
  TALUS_ROUTING_URL="$VALHALLA_URL" \
  TALUS_KIWIX_URL="$KIWIX_URL" \
  TALUS_MARTIN_URL="$MARTIN_URL" \
  "$TALUS_BIN" serve \
  -library "$FIELD_RIG/library" \
  -state "$FIELD_RIG/state" \
  -pack "$FIELD_RIG/pack" \
  -listen "127.0.0.1:$PORT_RECOVERY" >/dev/null 2>&1 &
RECOVERY_PID=$!
BG_PIDS+=("$RECOVERY_PID")

wait_http_ok "http://127.0.0.1:$PORT_RECOVERY/health"
"$TALUS_BIN" verify -library "$FIELD_RIG/library" >/dev/null

# Verify immediately after cold boot (before any v2 resume) that v1 remained active and healthy.
python3 - "$PORT_RECOVERY" <<'PY'
import json, sys, urllib.request
base = f"http://127.0.0.1:{sys.argv[1]}"
cols = json.loads(urllib.request.urlopen(f"{base}/api/collections", timeout=5).read().decode())
assert cols["active"]["key"] == "leadville@2026.11.01", cols
lib = json.loads(urllib.request.urlopen(f"{base}/api/library", timeout=5).read().decode())
assert len(lib["entries"]) >= 5 and lib["unavailable"] == [], lib
search = json.loads(urllib.request.urlopen(f"{base}/api/search?q=Leadville", timeout=5).read().decode())
assert len(search["results"]) >= 1, search
PY

# 4c: Resume clean v2 promotion over the SIGKILL-interrupted partial workspace, verify v2 active,
# then execute `talus collection rollback` and verify atomic restoration of v1.
"$TALUS_BIN" collection sync \
  -library "$FIELD_RIG/library" \
  -state "$FIELD_RIG/state" \
  -method "$SYNC_METHOD" \
  -activate "$BUNDLE_V2" >/dev/null

python3 - "$PORT_RECOVERY" <<'PY'
import json, sys, urllib.request
base = f"http://127.0.0.1:{sys.argv[1]}"
cols = json.loads(urllib.request.urlopen(f"{base}/api/collections", timeout=5).read().decode())
assert cols["active"]["key"] == "leadville@2026.11.29", cols
assert any(c["key"] == "leadville@2026.11.01" and c["state"] == "previous" for c in cols["collections"]), cols
lib = json.loads(urllib.request.urlopen(f"{base}/api/library", timeout=5).read().decode())
assert len(lib["entries"]) >= 6 and lib["unavailable"] == [], lib
PY

"$TALUS_BIN" collection rollback \
  -library "$FIELD_RIG/library" \
  -state "$FIELD_RIG/state" >/dev/null
"$TALUS_BIN" verify -library "$FIELD_RIG/library" >/dev/null

RECOVERY_SUMMARY="$(python3 - "$PORT_RECOVERY" "$FIELD_TOKEN" "$FIELD_RIG/state/jobs.json" <<'PY'
import json, os, sys, urllib.request

port, token, jobs_file = sys.argv[1:4]
base = f"http://127.0.0.1:{port}"

cols = json.loads(urllib.request.urlopen(f"{base}/api/collections", timeout=5).read().decode())
assert cols["active"]["key"] == "leadville@2026.11.01", cols
assert cols["active"]["state"] == "active", cols
assert any(c["key"] == "leadville@2026.11.29" and c["state"] == "previous" for c in cols["collections"]), cols

lib = json.loads(urllib.request.urlopen(f"{base}/api/library", timeout=5).read().decode())
assert len(lib["entries"]) >= 5 and lib["unavailable"] == [], lib
basemap = next(e for e in lib["entries"] if e.get("format", "") == "")

# Verify live HTTP 206 Range tile read from the recovered & rolled-back v1 archive.
end_b = min(4095, basemap["bytes"] - 1)
req = urllib.request.Request(f"{base}/archives/{basemap['id']}", headers={"Range": f"bytes=0-{end_b}"})
with urllib.request.urlopen(req, timeout=5) as r:
    chunk = r.read()
    assert r.status == 206 and len(chunk) == end_b + 1

search = json.loads(urllib.request.urlopen(f"{base}/api/search?q=Leadville", timeout=5).read().decode())
assert len(search["results"]) >= 1, search

assert os.path.isfile(jobs_file), f"missing {jobs_file}"
op_req = urllib.request.Request(f"{base}/api/operator/jobs", headers={"Authorization": f"Bearer {token}"})
jobs = json.loads(urllib.request.urlopen(op_req, timeout=5).read().decode())["jobs"]
statuses = [j["status"] for j in jobs]
assert "succeeded" in statuses and "failed" in statuses, jobs
failed_v2 = [j for j in jobs if j["status"] == "failed" and "2026.11.29" in j.get("target", "")]
assert len(failed_v2) >= 1, jobs
rollback_jobs = [j for j in jobs if j.get("action") == "rollback" and j.get("status") == "succeeded"]
assert len(rollback_jobs) >= 1, jobs

print(
    f"SIGKILL+cold-boot preserved v1, v2 promoted & rolled back to leadville@2026.11.01, "
    f"jobs={len(jobs)} ({len(failed_v2)} failed v2, {len(rollback_jobs)} rollback)"
)
PY
)"

kill "$RECOVERY_PID" 2>/dev/null || true
wait "$RECOVERY_PID" 2>/dev/null || true

P4_END="$(now_sec)"
P4_ELAPSED="$(elapsed_fmt "$P4_START" "$P4_END")"
record_phase "PASS" "Phase 4: Interrupted v2 & recovery" "$P4_ELAPSED" "$RECOVERY_SUMMARY"

SIM_END="$(now_sec)"
TOTAL_ELAPSED="$(elapsed_fmt "$SIM_START" "$SIM_END")"

printf '\n====================================================================================================\n'
printf 'Talus Two-Node WAN-Blocked Field Acceptance Simulation (%s)\n' "$DATASET_MODE"
printf '====================================================================================================\n'
printf '%-6s  %-34s  %7s  %s\n' "STATUS" "PHASE" "TIME" "EVIDENCE"
printf -- '----------------------------------------------------------------------------------------------------\n'
for row in "${SUMMARY_ROWS[@]}"; do
  printf '%s\n' "$row"
done
printf '====================================================================================================\n'
printf 'Totals: %d/4 phases PASS in %s (Home v1=%s, Field pack=%s, %s Leadville FTS hits)\n' \
  "${#SUMMARY_ROWS[@]}" "$TOTAL_ELAPSED" "$(human_bytes "$HOME_BUNDLE_BYTES")" "$(human_bytes "$FIELD_PACK_BYTES")" "$PACK_PLACES_MATCHED"
printf '====================================================================================================\n'
