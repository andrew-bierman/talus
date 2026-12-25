#!/usr/bin/env bash
set -euo pipefail

# Parameterized global, regional & statewide overlanding dataset builder for Talus.
# Usage:
#   scripts/prepare-region.sh --region <preset|custom> [--bbox w,s,e,n] [--out <dir>] [--skip-aerial] [--no-us-overlays]
#
# Built-in presets (aligned 1:1 with the Talus region catalog):
#   - leadville-central-rockies    (-106.65,38.80,-105.95,39.55)
#   - san-juans-alpine-loop        (-107.95,37.75,-107.25,38.15)
#   - moab-se-utah                 (-109.95,38.30,-109.15,38.90)
#   - colorado-statewide           (-109.06,36.99,-102.04,41.00)
#   - utah-statewide               (-114.05,36.99,-109.04,42.00)
#   - olympic-peninsula-wa         (-124.30,47.60,-123.30,48.20)
#   - queenstown-southern-alps-nz  (168.35,-45.25,169.10,-44.80)
#   - custom                       (requires --bbox west,south,east,north)

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"
# shellcheck source=scripts/lib/tmpdir.sh
. "$REPO_ROOT/scripts/lib/tmpdir.sh"
# shellcheck source=scripts/lib/poi-classes.sh
. "$REPO_ROOT/scripts/lib/poi-classes.sh"

if [ -x "$HOME/.local/share/mise/installs/go/1.27.4/bin/go" ]; then
  unset GOROOT
  export PATH="$HOME/.local/share/mise/installs/go/1.27.4/bin:$PATH"
fi
if [ -x "$HOME/.local/share/mise/installs/bun/1.4.5/bin/bun" ]; then
  export PATH="$HOME/.local/share/mise/installs/bun/1.4.5/bin:$PATH"
fi

usage() {
  cat <<'EOF'
Usage:
  scripts/prepare-region.sh --region <preset|custom> [options]

Presets:
  leadville-central-rockies     Leadville, Twin Lakes, Buena Vista, Mosquito/Weston Pass (-106.65,38.80,-105.95,39.55)
  san-juans-alpine-loop         Ouray, Silverton, Telluride, Engineer/Cinnamon/Imogene Pass (-107.95,37.75,-107.25,38.15)
  moab-se-utah                  Moab, Canyonlands White Rim, Fins & Things, La Sal Mtns (-109.95,38.30,-109.15,38.90)
  colorado-statewide            Colorado Statewide Backcountry (-109.06,36.99,-102.04,41.00)
  utah-statewide                Utah Statewide Backcountry (-114.05,36.99,-109.04,42.00)
  olympic-peninsula-wa          Olympic Peninsula & Hoh Rainforest, WA (-124.30,47.60,-123.30,48.20)
  queenstown-southern-alps-nz   Queenstown & Southern Alps, NZ (168.35,-45.25,169.10,-44.80)
  custom                        User-defined bounding box anywhere on Earth (requires --bbox west,south,east,north)

Options:
  --region <id>               Preset region ID or 'custom' (required unless --list-presets)
  --id <slug>                 Optional collection/pack ID slug override for '--region custom'
  --bbox <w,s,e,n>            Override or supply WGS84 bounding box (-180<=w<e<=180, -85<=s<n<=85)
  --out <dir>                 Output directory (default: .local-tmp/regions/<region>)
  --title <name>              Override human-readable display title
  --osm-pbf <path>            Optional local Geofabrik .osm.pbf extract for offline Osmium POI/routing prep
  --with-routing-pbf          Also export a padded Osmium .osm.pbf crop (routing/<region>.osm.pbf) for Valhalla
  --contour-interval <m>      Contour interval in meters (default: 20, index every 100 m; ~65 ft / 328 ft)
  --skip-aerial               Omit USGS aerial orthoimagery acquisition (faster low-bandwidth prep)
  --no-us-overlays            Skip US-only USGS 3DEP / USGS Aerial / BLM SMA / USFS MVUM stages
  --synthetic                 Build deterministic offline synthetic regional fixtures for automated tests
  --self-test                 Run offline CLI, 4-hemisphere bounds, no-clobber, and library/pack/collection self-tests
  --list-presets              Print supported region presets as JSON and exit
  -h, --help                  Show this help text
EOF
}

REGION_ID=""
CUSTOM_ID_SLUG=""
BBOX_OVERRIDE=""
OUT_DIR=""
TITLE_OVERRIDE=""
OSM_PBF_OVERRIDE=""
WITH_ROUTING_PBF=0
CONTOUR_INTERVAL_M="20"
SKIP_AERIAL=0
NO_US_OVERLAYS=0
SYNTHETIC_MODE="${TALUS_PREP_SYNTHETIC:-0}"
SELF_TEST=0
LIST_PRESETS=0
TEST_TERRARIUM_BBOX=""
TEST_TERRARIUM_DIR=""

decode_terrarium_tiles_to_ehdr() {
  local bbox_csv="$1"
  local raw_dir="$2"
  local base_url="${TALUS_TERRARIUM_URL:-https://s3.amazonaws.com/elevation-tiles-prod/terrarium}"
  python3 - "$bbox_csv" "$raw_dir" "$base_url" <<'PY'
import array, concurrent.futures, json, math, os, struct, sys, time, urllib.error, urllib.request, zlib

bbox_csv, raw_dir, base_url = sys.argv[1:4]
base_url = base_url.rstrip("/")
w, s, e, n = [float(v.strip()) for v in bbox_csv.split(",")]
headers = {"User-Agent": "Talus-Regional-Prep/0.5"}

def lonlat_to_tile(lon, lat, z):
    nt = 1 << z
    tx = int(math.floor((lon + 180.0) / 360.0 * nt))
    tx = max(0, min(nt - 1, tx))
    lat_c = max(-85.05112878, min(85.05112878, lat))
    lat_r = math.radians(lat_c)
    ty = int(math.floor((1.0 - math.asinh(math.tan(lat_r)) / math.pi) / 2.0 * nt))
    ty = max(0, min(nt - 1, ty))
    return tx, ty

chosen_z = 7
tx_min = tx_max = ty_min = ty_max = 0
for cand_z in (11, 10, 9, 8, 7):
    x0, y0 = lonlat_to_tile(w, n, cand_z)
    x1, y1 = lonlat_to_tile(e, s, cand_z)
    if x1 < x0:
        x0, x1 = x1, x0
    if y1 < y0:
        y0, y1 = y1, y0
    if (x1 - x0 + 1) * (y1 - y0 + 1) <= 64 or cand_z == 7:
        chosen_z, tx_min, tx_max, ty_min, ty_max = cand_z, x0, x1, y0, y1
        break

def decode_png_terrarium(data):
    if len(data) < 33 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("invalid PNG header")
    pos = 8
    pw = ph = depth = ctype = interlace = 0
    palette = None
    idat = bytearray()
    while pos + 8 <= len(data):
        length, tag = struct.unpack(">I4s", data[pos:pos + 8])
        chunk = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if tag == b"IHDR":
            pw, ph, depth, ctype, _, _, interlace = struct.unpack(">IIBBBBB", chunk)
        elif tag == b"PLTE":
            palette = chunk
        elif tag == b"IDAT":
            idat.extend(chunk)
        elif tag == b"IEND":
            break
    if pw != 256 or ph != 256 or depth != 8 or interlace != 0 or ctype not in (0, 2, 3, 6):
        raise ValueError(f"unsupported PNG layout {pw}x{ph} depth={depth} color={ctype} interlace={interlace}")
    bpp = {0: 1, 2: 3, 3: 1, 6: 4}[ctype]
    stride = pw * bpp
    raw = zlib.decompress(bytes(idat))
    prev = bytearray(stride)
    cur = bytearray(stride)
    rows = []
    off = 0
    for _ in range(ph):
        ft = raw[off]
        off += 1
        line = raw[off:off + stride]
        off += stride
        if ft == 0:
            cur[:] = line
        elif ft == 1:
            for i in range(stride):
                a = cur[i - bpp] if i >= bpp else 0
                cur[i] = (line[i] + a) & 0xff
        elif ft == 2:
            for i in range(stride):
                cur[i] = (line[i] + prev[i]) & 0xff
        elif ft == 3:
            for i in range(stride):
                a = cur[i - bpp] if i >= bpp else 0
                cur[i] = (line[i] + ((a + prev[i]) >> 1)) & 0xff
        elif ft == 4:
            for i in range(stride):
                a = cur[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                p = a + b - c
                pa = abs(p - a)
                pb = abs(p - b)
                pc = abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                cur[i] = (line[i] + pr) & 0xff
        else:
            raise ValueError(f"unknown PNG filter {ft}")
        prev[:] = cur
        row_arr = array.array("f")
        if ctype == 2:
            for idx in range(0, stride, 3):
                val = (cur[idx] * 256.0 + cur[idx + 1] + cur[idx + 2] / 256.0) - 32768.0
                row_arr.append(0.0 if val < -11000.0 else val)
        elif ctype == 6:
            for idx in range(0, stride, 4):
                val = (cur[idx] * 256.0 + cur[idx + 1] + cur[idx + 2] / 256.0) - 32768.0
                row_arr.append(0.0 if val < -11000.0 else val)
        elif ctype == 3 and palette is not None:
            for idx in range(stride):
                p = cur[idx] * 3
                val = (palette[p] * 256.0 + palette[p + 1] + palette[p + 2] / 256.0) - 32768.0
                row_arr.append(0.0 if val < -11000.0 else val)
        else:
            for idx in range(stride):
                v = cur[idx]
                val = (v * 256.0 + v + v / 256.0) - 32768.0
                row_arr.append(0.0 if val < -11000.0 else val)
        rows.append(row_arr)
    return rows

def fetch_tile(coord):
    tx, ty = coord
    url = f"{base_url}/{chosen_z}/{tx}/{ty}.png"
    last_exc = None
    for attempt in range(2):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=15) as resp:
                if resp.status != 200:
                    raise RuntimeError(f"HTTP {resp.status}")
                body = resp.read()
            return coord, decode_png_terrarium(body)
        except Exception as exc:
            last_exc = exc
            if attempt == 0:
                time.sleep(0.4)
    raise RuntimeError(f"{url}: {last_exc}")

coords = [(tx, ty) for ty in range(ty_min, ty_max + 1) for tx in range(tx_min, tx_max + 1)]
meta_path = os.path.join(raw_dir, "terrarium-meta.json")

try:
    first_coord, first_rows = fetch_tile(coords[0])
    tiles = {first_coord: first_rows}
    if len(coords) > 1:
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            for coord, rows in pool.map(fetch_tile, coords[1:]):
                tiles[coord] = rows
except Exception as exc:
    print(f"==> [Stage 3] Global Terrarium DEM unavailable ({exc}); skipping hillshade & contours cleanly.")
    with open(meta_path, "w", encoding="utf-8") as fh:
        json.dump({"ok": False, "reason": str(exc)}, fh)
    raise SystemExit(0)

ntx = tx_max - tx_min + 1
nty = ty_max - ty_min + 1
total_cols = ntx * 256
total_rows = nty * 256
min_elev = float("inf")
max_elev = float("-inf")

ORIGIN = 20037508.342789244
SPAN = 2.0 * ORIGIN
n_tiles = float(1 << chosen_z)
ulx = -ORIGIN + (tx_min / n_tiles) * SPAN
lrx = -ORIGIN + ((tx_max + 1) / n_tiles) * SPAN
uly = ORIGIN - (ty_min / n_tiles) * SPAN
lry = ORIGIN - ((ty_max + 1) / n_tiles) * SPAN
scale_x = (lrx - ulx) / float(total_cols)
scale_y = (uly - lry) / float(total_rows)

# Write a self-contained single-strip IEEE Float32 GeoTIFF (EPSG:3857) so GDAL needs zero sidecars.
tif_path = os.path.join(raw_dir, "terrarium-dem.tif")
pixel_bytes = total_rows * total_cols * 4
num_tags = 13
ifd_offset = 8
extra_offset = ifd_offset + 2 + (num_tags * 12) + 4
pixel_scale_blob = struct.pack("<3d", scale_x, scale_y, 0.0)
tiepoint_blob = struct.pack("<6d", 0.0, 0.0, 0.0, ulx, uly, 0.0)
geokeys_blob = struct.pack(
    "<16H",
    1, 1, 0, 3,
    1024, 0, 1, 1,     # GTModelTypeGeoKey = Projected
    1025, 0, 1, 1,     # GTRasterTypeGeoKey = PixelIsArea
    3072, 0, 1, 3857,  # ProjectedCSTypeGeoKey = EPSG:3857
)
scale_off = extra_offset
tie_off = scale_off + len(pixel_scale_blob)
geokey_off = tie_off + len(tiepoint_blob)
data_off = geokey_off + len(geokeys_blob)

def ifd_entry(tag, typ, cnt, val_or_off):
    if typ == 3 and cnt == 1:
        return struct.pack("<HHII", tag, typ, cnt, val_or_off & 0xffff)
    return struct.pack("<HHII", tag, typ, cnt, val_or_off)

entries = b"".join([
    ifd_entry(256, 4, 1, total_cols),
    ifd_entry(257, 4, 1, total_rows),
    ifd_entry(258, 3, 1, 32),
    ifd_entry(259, 3, 1, 1),
    ifd_entry(262, 3, 1, 1),
    ifd_entry(273, 4, 1, data_off),
    ifd_entry(277, 3, 1, 1),
    ifd_entry(278, 4, 1, total_rows),
    ifd_entry(279, 4, 1, pixel_bytes),
    ifd_entry(339, 3, 1, 3),
    ifd_entry(33550, 12, 3, scale_off),
    ifd_entry(33922, 12, 6, tie_off),
    ifd_entry(34735, 3, 16, geokey_off),
])

with open(tif_path, "wb") as tif_fh:
    tif_fh.write(b"II" + struct.pack("<HI", 42, ifd_offset))
    tif_fh.write(struct.pack("<H", num_tags) + entries + struct.pack("<I", 0))
    tif_fh.write(pixel_scale_blob + tiepoint_blob + geokeys_blob)
    for ty in range(ty_min, ty_max + 1):
        for py in range(256):
            scan = array.array("f")
            for tx in range(tx_min, tx_max + 1):
                r_slice = tiles[(tx, ty)][py]
                r_min = min(r_slice)
                r_max = max(r_slice)
                if r_min < min_elev:
                    min_elev = r_min
                if r_max > max_elev:
                    max_elev = r_max
                scan.extend(r_slice)
            if sys.byteorder != "little":
                scan.byteswap()
            scan.tofile(tif_fh)

with open(meta_path, "w", encoding="utf-8") as fh:
    json.dump({
        "ok": True,
        "zoom": chosen_z,
        "tileCount": len(coords),
        "cols": total_cols,
        "rows": total_rows,
        "ulx": ulx,
        "uly": uly,
        "lrx": lrx,
        "lry": lry,
        "minElevM": round(float(min_elev), 2),
        "maxElevM": round(float(max_elev), 2),
        "sourceUrl": f"{base_url}/{chosen_z}/{tx_min}/{ty_min}.png",
    }, fh)
PY
}

require_value() {
  if [ "$2" -lt 2 ]; then
    echo "Error: $1 needs a value." >&2
    exit 2
  fi
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --region)
      require_value "$1" "$#"
      REGION_ID="${2:-}"
      shift 2
      ;;
    --region=*)
      REGION_ID="${1#*=}"
      shift
      ;;
    --id)
      require_value "$1" "$#"
      CUSTOM_ID_SLUG="${2:-}"
      shift 2
      ;;
    --id=*)
      CUSTOM_ID_SLUG="${1#*=}"
      shift
      ;;
    --bbox)
      require_value "$1" "$#"
      BBOX_OVERRIDE="${2:-}"
      shift 2
      ;;
    --bbox=*)
      BBOX_OVERRIDE="${1#*=}"
      shift
      ;;
    --out)
      require_value "$1" "$#"
      OUT_DIR="${2:-}"
      shift 2
      ;;
    --out=*)
      OUT_DIR="${1#*=}"
      shift
      ;;
    --title)
      require_value "$1" "$#"
      TITLE_OVERRIDE="${2:-}"
      shift 2
      ;;
    --title=*)
      TITLE_OVERRIDE="${1#*=}"
      shift
      ;;
    --osm-pbf)
      require_value "$1" "$#"
      OSM_PBF_OVERRIDE="${2:-}"
      shift 2
      ;;
    --osm-pbf=*)
      OSM_PBF_OVERRIDE="${1#*=}"
      shift
      ;;
    --with-routing-pbf)
      WITH_ROUTING_PBF=1
      shift
      ;;
    --contour-interval)
      require_value "$1" "$#"
      CONTOUR_INTERVAL_M="${2:-}"
      shift 2
      ;;
    --contour-interval=*)
      CONTOUR_INTERVAL_M="${1#*=}"
      shift
      ;;
    --skip-aerial)
      SKIP_AERIAL=1
      shift
      ;;
    --no-us-overlays)
      NO_US_OVERLAYS=1
      shift
      ;;
    --synthetic)
      SYNTHETIC_MODE=1
      shift
      ;;
    --self-test)
      SELF_TEST=1
      shift
      ;;
    --list-presets)
      LIST_PRESETS=1
      shift
      ;;
    --test-terrarium-decode)
      TEST_TERRARIUM_BBOX="${2:-}"
      TEST_TERRARIUM_DIR="${3:-}"
      shift 3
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

if [ "$LIST_PRESETS" -eq 1 ]; then
  cat <<'JSON'
[
  {"id":"leadville-central-rockies","title":"Leadville & Central Rockies, CO","bbox":[-106.65,38.80,-105.95,39.55]},
  {"id":"san-juans-alpine-loop","title":"San Juan Mountains & Alpine Loop, CO","bbox":[-107.95,37.75,-107.25,38.15]},
  {"id":"moab-se-utah","title":"Moab & Canyonlands Rim, UT","bbox":[-109.95,38.30,-109.15,38.90]},
  {"id":"colorado-statewide","title":"Colorado Statewide Backcountry","bbox":[-109.06,36.99,-102.04,41.00]},
  {"id":"utah-statewide","title":"Utah Statewide Backcountry","bbox":[-114.05,36.99,-109.04,42.00]},
  {"id":"olympic-peninsula-wa","title":"Olympic Peninsula & Hoh Rainforest, WA","bbox":[-124.30,47.60,-123.30,48.20]},
  {"id":"queenstown-southern-alps-nz","title":"Queenstown & Southern Alps, NZ","bbox":[168.35,-45.25,169.10,-44.80]}
]
JSON
  exit 0
fi

if [ -n "$TEST_TERRARIUM_BBOX" ] && [ -n "$TEST_TERRARIUM_DIR" ]; then
  mkdir -p "$TEST_TERRARIUM_DIR"
  decode_terrarium_tiles_to_ehdr "$TEST_TERRARIUM_BBOX" "$TEST_TERRARIUM_DIR"
  exit 0
fi

if [ "$SELF_TEST" -eq 1 ]; then
  TMP_BASE="$(talus_select_tmp_base 524288 52 "$REPO_ROOT")"
  SCRATCH="$(mktemp -d "$TMP_BASE/talus-prep-selftest.XXXXXX")"
  trap 'rm -rf "$SCRATCH"' EXIT
  SELF_SCRIPT="${BASH_SOURCE[0]}"
  export SELF_SCRIPT_PATH="$SELF_SCRIPT"

  PRESET_IDS="$(bash "$SELF_SCRIPT" --list-presets | jq -r '.[].id' | paste -sd, -)"
  EXPECTED_IDS="leadville-central-rockies,san-juans-alpine-loop,moab-se-utah,colorado-statewide,utah-statewide,olympic-peninsula-wa,queenstown-southern-alps-nz"
  [ "$PRESET_IDS" = "$EXPECTED_IDS" ] || { echo "FAIL: preset IDs mismatch ($PRESET_IDS)" >&2; exit 1; }

  ! bash "$SELF_SCRIPT" --region unknown-preset --out "$SCRATCH/bad1" >/dev/null 2>&1 || { echo "FAIL: accepted unknown preset" >&2; exit 1; }
  ! bash "$SELF_SCRIPT" --region custom --out "$SCRATCH/bad2" >/dev/null 2>&1 || { echo "FAIL: accepted custom without bbox" >&2; exit 1; }
  ! bash "$SELF_SCRIPT" --region custom --bbox "-105.0,39.0,-106.0,40.0" --out "$SCRATCH/bad3" >/dev/null 2>&1 || { echo "FAIL: accepted inverted bbox" >&2; exit 1; }
  ! bash "$SELF_SCRIPT" --region custom --bbox "168.0,-86.0,169.0,-84.0" --out "$SCRATCH/bad4" >/dev/null 2>&1 || { echo "FAIL: accepted latitude below -85" >&2; exit 1; }
  ! bash "$SELF_SCRIPT" --region custom --bbox "-181.0,10.0,-179.0,12.0" --out "$SCRATCH/bad5" >/dev/null 2>&1 || { echo "FAIL: accepted longitude below -180" >&2; exit 1; }
  for bad in bad1 bad2 bad3 bad4 bad5; do
    [ ! -e "$SCRATCH/$bad" ] || { echo "FAIL: rejected region left $bad behind" >&2; exit 1; }
  done

  TALUS_TEST_BIN="$SCRATCH/talus"
  CGO_ENABLED=0 go build -trimpath -o "$TALUS_TEST_BIN" .

  # NW Hemisphere (US): builds full 7-layer US bundle (including elevation-dem.pmtiles) + optional routing PBF extract.
  OUT_CUSTOM="$SCRATCH/uncompahgre"
  bash "$SELF_SCRIPT" --region custom --bbox "-108.50,38.40,-108.10,38.70" \
    --title "Uncompahgre Plateau" --with-routing-pbf --synthetic --out "$OUT_CUSTOM" >/dev/null
  "$TALUS_TEST_BIN" verify -library "$OUT_CUSTOM/library" >/dev/null
  "$TALUS_TEST_BIN" pack verify "$OUT_CUSTOM/trip-pack"
  "$TALUS_TEST_BIN" pack find "$OUT_CUSTOM/trip-pack" "Summit" | jq -e 'length == 1 and .[0].name == "High Summit Pass"' >/dev/null
  [ -s "$OUT_CUSTOM/routing/uncompahgre-plateau.osm.pbf" ] || { echo "FAIL: missing synthetic routing PBF" >&2; exit 1; }
  jq -e '.schemaVersion == 1 and .title == "Uncompahgre Plateau" and (.artifacts | length) >= 14 and ([.artifacts[].role] | index("elevation-dem") != null)' "$OUT_CUSTOM/collection/collection.json" >/dev/null
  jq -e '.usOverlaysIncluded == true and .demSource == "usgs-3dep" and .featureCounts.indexedPlaces == 2 and (.artifactBytes | length) == 7 and (.artifactBytes["elevation-dem.pmtiles"] > 127) and .peakScratchBytes > 0' "$OUT_CUSTOM/prep-metrics.json" >/dev/null

  # NW Hemisphere with --no-us-overlays: skips US-only layers cleanly while retaining global Terrarium hillshade, 3D elevation-dem & 20m contours.
  OUT_NO_US="$SCRATCH/olympic-no-us"
  bash "$SELF_SCRIPT" --region olympic-peninsula-wa --no-us-overlays --synthetic --out "$OUT_NO_US" >/dev/null
  "$TALUS_TEST_BIN" verify -library "$OUT_NO_US/library" >/dev/null
  "$TALUS_TEST_BIN" pack verify "$OUT_NO_US/trip-pack"
  jq -e '.usOverlaysIncluded == false and .demSource == "terrarium" and (.artifactBytes | keys) == ["basemap.pmtiles","contours.pmtiles","elevation-dem.pmtiles","hillshade.pmtiles"]' "$OUT_NO_US/prep-metrics.json" >/dev/null

  # NE (Chamonix), SW (El Chaltén), and SE (Queenstown NZ) Hemispheres: auto-detects non-US bounds and builds verified OSM basemap + Terrarium terrain/elevation-dem/contours + pack + collection.
  for spec in \
    "ne-chamonix|custom|6.70,45.80,7.05,46.05|Chamonix Mont-Blanc" \
    "sw-el-chalten|custom|-73.15,-49.45,-72.75,-49.15|El Chalten Fitz Roy" \
    "se-queenstown|queenstown-southern-alps-nz||Queenstown & Southern Alps, NZ"; do
    IFS='|' read -r slug reg bbox title <<<"$spec"
    out_h="$SCRATCH/$slug"
    if [ -n "$bbox" ]; then
      bash "$SELF_SCRIPT" --region "$reg" --id "$slug" --bbox "$bbox" --title "$title" --synthetic --out "$out_h" >/dev/null
    else
      bash "$SELF_SCRIPT" --region "$reg" --synthetic --out "$out_h" >/dev/null
    fi
    "$TALUS_TEST_BIN" verify -library "$out_h/library" >/dev/null
    "$TALUS_TEST_BIN" pack verify "$out_h/trip-pack"
    jq -e '.usOverlaysIncluded == false and .demSource == "terrarium" and .featureCounts.blmPolygons == 0 and .featureCounts.mvumRoads == 0 and (.artifactBytes | keys) == ["basemap.pmtiles","contours.pmtiles","elevation-dem.pmtiles","hillshade.pmtiles"]' "$out_h/prep-metrics.json" >/dev/null
    jq -e '[.artifacts[].role] | index("elevation-dem") != null' "$out_h/collection/collection.json" >/dev/null
  done

  # Verify real Terrarium PNG -> Float32 DEM decoding math ((R*256 + G + B/256) - 32768) & graceful offline fallback.
  TERR_TEST_DIR="$SCRATCH/terrarium-unit"
  mkdir -p "$TERR_TEST_DIR"
  python3 - "$TERR_TEST_DIR" <<'PY'
import http.server, json, os, socketserver, struct, subprocess, sys, threading, zlib

work = sys.argv[1]

def make_terrarium_png(w=256, h=256):
    def chunk(ctype, body):
        return struct.pack(">I4s", len(body), ctype) + body + struct.pack(">I", zlib.crc32(ctype + body) & 0xffffffff)
    rows = bytearray()
    for y in range(h):
        rows.append(0)  # filter type None
        for x in range(w):
            elev = 310.0 + (x / 255.0) * 1200.0 + (y / 255.0) * 800.0  # 310m .. 2310m
            shifted = elev + 32768.0
            r = int(shifted // 256.0) & 0xff
            rem = shifted - (r * 256.0)
            g = int(rem) & 0xff
            b = int(round((rem - g) * 256.0)) & 0xff
            rows.extend((r, g, b))
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(rows), 1)) + chunk(b"IEND", b"")

tile_png = make_terrarium_png()

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.endswith(".png"):
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(tile_png)))
            self.end_headers()
            self.wfile.write(tile_png)
        else:
            self.send_response(404)
            self.end_headers()
    def log_message(self, *_):
        pass

with socketserver.TCPServer(("127.0.0.1", 0), Handler) as httpd:
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    env = dict(os.environ, TALUS_TERRARIUM_URL=f"http://127.0.0.1:{port}/terrarium")
    subprocess.check_call(
        ["bash", os.environ["SELF_SCRIPT_PATH"], "--test-terrarium-decode", "168.60,-45.10,168.80,-44.95", work],
        env=env,
        stdout=subprocess.DEVNULL,
    )
    meta = json.load(open(os.path.join(work, "terrarium-meta.json")))
    assert meta["ok"] is True and meta["tileCount"] >= 1, meta
    assert 309.0 <= meta["minElevM"] <= 311.5 and 2308.5 <= meta["maxElevM"] <= 2311.5, meta
    httpd.shutdown()

# Also verify offline/unreachable Terrarium endpoint skips gracefully with ok=false and exit 0.
offline_dir = os.path.join(work, "offline")
os.makedirs(offline_dir, exist_ok=True)
env_off = dict(os.environ, TALUS_TERRARIUM_URL="http://127.0.0.1:1/unreachable-terrarium")
subprocess.check_call(
    ["bash", os.environ["SELF_SCRIPT_PATH"], "--test-terrarium-decode", "168.60,-45.10,168.80,-44.95", offline_dir],
    env=env_off,
    stdout=subprocess.DEVNULL,
)
meta_off = json.load(open(os.path.join(offline_dir, "terrarium-meta.json")))
assert meta_off["ok"] is False, meta_off
PY

  ! bash "$SELF_SCRIPT" --region moab-se-utah --synthetic --out "$OUT_CUSTOM" >/dev/null 2>&1 || { echo "FAIL: overwrote existing output dir" >&2; exit 1; }
  [ -z "$(find "$SCRATCH" -maxdepth 1 -name '.prep-*' -print -quit)" ]
  echo "PASS: prepare-region.sh self-test verified 7 presets, all 4 hemispheres, US auto-detection, no-clobber, library, pack, and collection."
  exit 0
fi

if [ -z "$REGION_ID" ]; then
  echo "Error: --region <preset|custom> is required." >&2
  usage >&2
  exit 2
fi

# Reject bad inputs before any download. The interval is first used after the
# DEM stage, and a missing extract would otherwise fall back to Overpass.
if ! [[ "$CONTOUR_INTERVAL_M" =~ ^[1-9][0-9]*$ ]]; then
  echo "Error: --contour-interval must be a whole number of meters above 0, got '$CONTOUR_INTERVAL_M'." >&2
  exit 2
fi
if [ -n "$OSM_PBF_OVERRIDE" ]; then
  if [ ! -f "$OSM_PBF_OVERRIDE" ]; then
    echo "Error: --osm-pbf file not found: $OSM_PBF_OVERRIDE (relative paths start at $REPO_ROOT)" >&2
    exit 2
  fi
  # Docker bind mounts need an absolute path.
  OSM_PBF_OVERRIDE="$(cd "$(dirname "$OSM_PBF_OVERRIDE")" && pwd)/$(basename "$OSM_PBF_OVERRIDE")"
fi

PRESET_BBOX=""
PRESET_TITLE=""
BLM_MODE="national"
OSM_STATE=""
GEOFABRIK_PAGE="https://download.geofabrik.de/north-america/us.html"

case "$REGION_ID" in
  leadville-central-rockies)
    PRESET_BBOX="-106.65,38.80,-105.95,39.55"
    PRESET_TITLE="Leadville & Central Rockies, CO"
    BLM_MODE="colorado"
    OSM_STATE="colorado"
    GEOFABRIK_PAGE="https://download.geofabrik.de/north-america/us/colorado.html"
    ;;
  san-juans-alpine-loop)
    PRESET_BBOX="-107.95,37.75,-107.25,38.15"
    PRESET_TITLE="San Juan Mountains & Alpine Loop, CO"
    BLM_MODE="colorado"
    OSM_STATE="colorado"
    GEOFABRIK_PAGE="https://download.geofabrik.de/north-america/us/colorado.html"
    ;;
  moab-se-utah)
    PRESET_BBOX="-109.95,38.30,-109.15,38.90"
    PRESET_TITLE="Moab & Canyonlands Rim, UT"
    BLM_MODE="national"
    OSM_STATE="utah"
    GEOFABRIK_PAGE="https://download.geofabrik.de/north-america/us/utah.html"
    ;;
  colorado-statewide)
    PRESET_BBOX="-109.06,36.99,-102.04,41.00"
    PRESET_TITLE="Colorado Statewide Backcountry"
    BLM_MODE="colorado"
    OSM_STATE="colorado"
    GEOFABRIK_PAGE="https://download.geofabrik.de/north-america/us/colorado.html"
    ;;
  utah-statewide)
    PRESET_BBOX="-114.05,36.99,-109.04,42.00"
    PRESET_TITLE="Utah Statewide Backcountry"
    BLM_MODE="national"
    OSM_STATE="utah"
    GEOFABRIK_PAGE="https://download.geofabrik.de/north-america/us/utah.html"
    ;;
  olympic-peninsula-wa)
    PRESET_BBOX="-124.30,47.60,-123.30,48.20"
    PRESET_TITLE="Olympic Peninsula & Hoh Rainforest, WA"
    BLM_MODE="national"
    OSM_STATE="washington"
    GEOFABRIK_PAGE="https://download.geofabrik.de/north-america/us/washington.html"
    ;;
  queenstown-southern-alps-nz)
    PRESET_BBOX="168.35,-45.25,169.10,-44.80"
    PRESET_TITLE="Queenstown & Southern Alps, NZ"
    BLM_MODE="none"
    OSM_STATE="new-zealand"
    GEOFABRIK_PAGE="https://download.geofabrik.de/australia-oceania/new-zealand.html"
    ;;
  custom)
    if [ -z "$BBOX_OVERRIDE" ]; then
      echo "Error: --region custom requires --bbox west,south,east,north." >&2
      exit 2
    fi
    PRESET_TITLE="Custom Overland Region"
    GEOFABRIK_PAGE="https://www.openstreetmap.org/copyright"
    ;;
  *)
    echo "Error: unknown --region '$REGION_ID' (expected preset or 'custom')." >&2
    exit 2
    ;;
esac

BBOX="${BBOX_OVERRIDE:-$PRESET_BBOX}"
REGION_TITLE="${TITLE_OVERRIDE:-$PRESET_TITLE}"
if [ -z "$OUT_DIR" ]; then
  OUT_DIR="$REPO_ROOT/.local-tmp/regions/$REGION_ID"
fi

# Validate global WGS84 bounding box across all 4 hemispheres and detect US overlay coverage.
PARSED_META="$(python3 - "$BBOX" "$BLM_MODE" "$REGION_ID" "$OSM_STATE" "$NO_US_OVERLAYS" "$CUSTOM_ID_SLUG" "$REGION_TITLE" <<'PY'
import json, math, re, sys

raw_bbox, blm_mode, region_id, osm_state_arg, no_us_flag, custom_id_slug, region_title = sys.argv[1:8]
parts = raw_bbox.split(",")
if len(parts) != 4:
    raise SystemExit("Error: --bbox must be west,south,east,north in WGS84 degrees.")
try:
    w, s, e, n = [float(p.strip()) for p in parts]
except ValueError:
    raise SystemExit("Error: --bbox coordinates must be valid numbers.")

if not (all(math.isfinite(v) for v in (w, s, e, n)) and -180.0 <= w < e <= 180.0 and -85.0 <= s < n <= 85.0):
    raise SystemExit(f"Error: invalid WGS84 --bbox {raw_bbox} (expected -180 <= w < e <= 180 and -85 <= s < n <= 85).")

def intersects(box_a, box_b):
    aw, as_, ae, an = box_a
    bw, bs, be, bn = box_b
    return max(aw, bw) < min(ae, be) and max(as_, bs) < min(an, bn)

US_COVERAGE_BOXES = [
    (-125.0, 24.3, -66.8, 49.5),   # Contiguous US (CONUS)
    (-179.9, 51.0, -129.9, 71.5),  # Alaska
    (-160.5, 18.8, -154.7, 22.4),  # Hawaii
    (-67.5, 17.6, -64.5, 18.6),    # Puerto Rico & USVI
]
in_us_bounds = any(intersects((w, s, e, n), ub) for ub in US_COVERAGE_BOXES)
use_us_overlays = bool(in_us_bounds and no_us_flag != "1" and blm_mode != "none")

if region_id == "custom":
    if use_us_overlays and -109.06 <= w and e <= -102.04 and 36.99 <= s and n <= 41.01:
        blm_mode = "colorado"
        osm_state = "colorado"
    elif use_us_overlays and -114.05 <= w and e <= -109.04 and 36.99 <= s and n <= 42.01:
        osm_state = "utah"
    elif use_us_overlays and -124.85 <= w and e <= -116.90 and 45.50 <= s and n <= 49.05:
        osm_state = "washington"
    else:
        osm_state = ""
else:
    osm_state = osm_state_arg

dem_urls = []
if use_us_overlays:
    lat_start = math.floor(s)
    lat_end = math.ceil(n) - 1
    lon_start = math.floor(w)
    lon_end = math.ceil(e) - 1
    for lat_f in range(lat_start, lat_end + 1):
        north_edge = lat_f + 1
        ns = f"n{north_edge:02d}" if north_edge >= 0 else f"s{abs(north_edge):02d}"
        for lon_f in range(lon_start, lon_end + 1):
            ew = f"w{abs(lon_f):03d}" if lon_f < 0 else f"e{lon_f:03d}"
            tile_id = f"{ns}{ew}"
            dem_urls.append(
                f"https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1/TIFF/current/{tile_id}/USGS_1_{tile_id}.tif"
            )

id_source = custom_id_slug.strip() or (region_title if region_id == "custom" else region_id)
col_id = re.sub(r"[^a-z0-9._-]+", "-", id_source.lower()).strip("._-")[:60] or "custom-region"
if not col_id[0].isalnum():
    col_id = "r-" + col_id.lstrip("._-")

print(json.dumps({
    "west": w, "south": s, "east": e, "north": n,
    "bboxComma": f"{w},{s},{e},{n}",
    "bboxSpace": f"{w} {s} {e} {n}",
    "blmMode": blm_mode if use_us_overlays else "none",
    "osmState": osm_state,
    "useUsOverlays": use_us_overlays,
    "collectionId": col_id,
    "routingBbox": f"{max(-180.0, round(w - 0.08, 5))},{max(-85.0, round(s - 0.08, 5))},{min(180.0, round(e + 0.08, 5))},{min(85.0, round(n + 0.08, 5))}",
    "demUrls": dem_urls,
}))
PY
)"

WEST="$(printf '%s' "$PARSED_META" | jq -r '.west')"
SOUTH="$(printf '%s' "$PARSED_META" | jq -r '.south')"
EAST="$(printf '%s' "$PARSED_META" | jq -r '.east')"
NORTH="$(printf '%s' "$PARSED_META" | jq -r '.north')"
BBOX="$(printf '%s' "$PARSED_META" | jq -r '.bboxComma')"
BLM_MODE="$(printf '%s' "$PARSED_META" | jq -r '.blmMode')"
OSM_STATE="$(printf '%s' "$PARSED_META" | jq -r '.osmState')"
USE_US_OVERLAYS="$(printf '%s' "$PARSED_META" | jq -r 'if .useUsOverlays then 1 else 0 end')"
ROUTING_BBOX="$(printf '%s' "$PARSED_META" | jq -r '.routingBbox')"
COLLECTION_ID="$(printf '%s' "$PARSED_META" | jq -r '.collectionId')"

# Ensure a writable short-path TMPDIR (>= 1 GiB free for regional GDAL/Tippecanoe scratch).
TMP_CANDIDATE="$(talus_select_tmp_base 1048576 52 "$REPO_ROOT")"

mkdir -p "$(dirname "$OUT_DIR")"
OUT_ABS="$(python3 -c 'import os, sys; print(os.path.abspath(sys.argv[1]))' "$OUT_DIR")"
if [ -e "$OUT_ABS" ]; then
  echo "Error: output directory already exists: $OUT_ABS" >&2
  exit 1
fi

STAGE_DIR="$(mktemp -d "$(dirname "$OUT_ABS")/.prep-${COLLECTION_ID}.XXXXXX")"
WORK_TMP="$(mktemp -d "$TMP_CANDIDATE/tpr.XXXXXX")"
export TMPDIR="$WORK_TMP"

cleanup() {
  rm -rf "$STAGE_DIR" "$WORK_TMP" 2>/dev/null || true
}
trap cleanup EXIT

MAIN_WT="$({ git worktree list --porcelain 2>/dev/null || true; } | awk '/^worktree / && !found {out=substr($0, 10); found=1} END {print out}')"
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

if LOCAL_PMTILES="$(find_shared_path ".local-tmp/pilot/tools/pmtiles")" && [ -x "$LOCAL_PMTILES" ]; then
  export PATH="$(dirname "$LOCAL_PMTILES"):$PATH"
fi

# Detect optional local GIS container when host binaries (tippecanoe / gdal* / osmium) are absent.
GIS_CONTAINER="${TALUS_GIS_CONTAINER:-}"
if [ -z "$GIS_CONTAINER" ] && command -v docker >/dev/null 2>&1; then
  for candidate_img in talus-regional-tools:local talus-raster-tools:latest; do
    if docker image inspect "$candidate_img" >/dev/null 2>&1; then
      GIS_CONTAINER="$candidate_img"
      break
    fi
  done
fi

has_gis_tool() {
  local tool="$1"
  if command -v "$tool" >/dev/null 2>&1; then
    return 0
  fi
  if [ -n "$GIS_CONTAINER" ]; then
    docker run --rm "$GIS_CONTAINER" sh -c "command -v '$tool' >/dev/null 2>&1"
    return $?
  fi
  return 1
}

run_gis() {
  local tool="$1"
  if command -v "$tool" >/dev/null 2>&1; then
    "$@"
    return $?
  fi
  if [ -n "$GIS_CONTAINER" ]; then
    local mount_args=(-v "$STAGE_DIR:$STAGE_DIR" -v "$WORK_TMP:$WORK_TMP")
    if [ -n "$OSM_PBF_SOURCE" ] && [ -f "$OSM_PBF_SOURCE" ]; then
      local pbf_dir
      pbf_dir="$(dirname "$OSM_PBF_SOURCE")"
      mount_args+=(-v "$pbf_dir:$pbf_dir:ro")
    fi
    docker run --rm -u "$(id -u):$(id -g)" \
      -e HOME="$WORK_TMP" \
      -e TMPDIR="$WORK_TMP" \
      -e CPL_TMPDIR="$WORK_TMP" \
      -e GDAL_DISABLE_READDIR_ON_OPEN=EMPTY_DIR \
      -e GDAL_HTTP_TIMEOUT=45 \
      -e PROJ_NETWORK=OFF \
      "${mount_args[@]}" \
      "$GIS_CONTAINER" "$@"
    return $?
  fi
  echo "Error: required GIS tool '$tool' is not installed on PATH." >&2
  return 1
}

now_ms() {
  python3 -c 'import time; print(int(round(time.perf_counter() * 1000)))'
}

file_bytes() {
  python3 -c 'import os, sys; print(os.path.getsize(sys.argv[1]) if os.path.exists(sys.argv[1]) else 0)' "$1"
}

dir_bytes() {
  python3 - "$1" <<'PY'
import os, sys
total = 0
for root, _, files in os.walk(sys.argv[1]):
    for f in files:
        fp = os.path.join(root, f)
        if not os.path.islink(fp) and os.path.isfile(fp):
            total += os.path.getsize(fp)
print(total)
PY
}

# Build ./talus binary if needed for library import, pack build, and collection packaging.
if [ ! -f "$REPO_ROOT/ui/vendor/maplibre-gl.mjs" ]; then
  bun install --frozen-lockfile --ignore-scripts >/dev/null
  bun run assets >/dev/null
fi
TALUS_BIN="$WORK_TMP/talus-prep"
CGO_ENABLED=0 go build -trimpath -o "$TALUS_BIN" .

OSM_PBF_SOURCE="$OSM_PBF_OVERRIDE"
if [ -z "$OSM_PBF_SOURCE" ] && [ -n "$OSM_STATE" ]; then
  OSM_PBF_SOURCE="$(find_shared_path ".local-tmp/pilot/inputs/${OSM_STATE}.osm.pbf" || find_shared_path ".local-tmp/pilot/inputs/${OSM_STATE}-latest.osm.pbf" || true)"
fi

PEAK_SCRATCH_BYTES=0
record_peak_scratch() {
  local stage_b work_b cur_b
  stage_b="$(dir_bytes "$STAGE_DIR")"
  work_b="$(dir_bytes "$WORK_TMP")"
  cur_b=$(( stage_b + work_b ))
  if [ "$cur_b" -gt "$PEAK_SCRATCH_BYTES" ]; then
    PEAK_SCRATCH_BYTES="$cur_b"
  fi
}

VINTAGE_DATE="$(date -u '+%Y-%m-%d')"
COLLECTION_VERSION="$(date -u '+%Y.%m.%d')"
mkdir -p "$STAGE_DIR/artifacts" "$STAGE_DIR/raw" "$STAGE_DIR/library"

PREP_START_MS="$(now_ms)"

if [ "$SYNTHETIC_MODE" = "1" ]; then
  printf '==> [Synthetic] Generating deterministic regional vector & terrain fixtures for %s (%s)\n' "$REGION_ID" "$BBOX"
  python3 - "$STAGE_DIR" "$WEST" "$SOUTH" "$EAST" "$NORTH" "$CONTOUR_INTERVAL_M" "$USE_US_OVERLAYS" <<'PY'
import base64, gzip, json, os, struct, sys

stage, w, s, e, n, interval, use_us = (
    sys.argv[1],
    float(sys.argv[2]),
    float(sys.argv[3]),
    float(sys.argv[4]),
    float(sys.argv[5]),
    int(sys.argv[6]),
    sys.argv[7] == "1",
)
cx, cy = (w + e) / 2.0, (s + n) / 2.0
png_1x1 = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

def varint(val):
    out = bytearray()
    while True:
        b = val & 0x7f
        val >>= 7
        if val:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)

def mvt_layer(layer_name):
    name_b = layer_name.encode("utf-8")
    body = b"\x78\x02\x0a" + varint(len(name_b)) + name_b
    return b"\x1a" + varint(len(body)) + body

def write_pmtiles(path, tile_type, tile_bytes, meta_obj, min_z=0, max_z=14):
    meta = gzip.compress(json.dumps(meta_obj).encode("utf-8"))
    raw_dir = varint(1) + varint(0) + varint(len(tile_bytes)) + varint(1) + varint(0)
    root_dir = gzip.compress(raw_dir)
    hdr = bytearray(127)
    hdr[:8] = b"PMTiles\x03"
    meta_off = 127 + len(root_dir)
    data_off = meta_off + len(meta)
    struct.pack_into("<QQQQQQQQQQQ", hdr, 8, 127, len(root_dir), meta_off, len(meta), 0, 0, data_off, len(tile_bytes), 1, 1, 1)
    hdr[96], hdr[97], hdr[98], hdr[99], hdr[100], hdr[101] = 1, 2, 1, tile_type, min_z, max_z
    struct.pack_into("<iiii", hdr, 102, int(round(w * 1e7)), int(round(s * 1e7)), int(round(e * 1e7)), int(round(n * 1e7)))
    struct.pack_into("<Bii", hdr, 118, min(max_z, 11), int(round(cx * 1e7)), int(round(cy * 1e7)))
    with open(path, "wb") as fh:
        fh.write(hdr + root_dir + meta + tile_bytes)

def make_terrarium_256_png(elev_m=1450.25):
    import zlib
    x = max(0.0, min(65535.99609375, elev_m + 32768.0))
    r = int(x // 256.0) & 0xff
    g = int(x) % 256
    b = int((x - int(x)) * 256.0) & 0xff
    row = b"\x00" + (bytes((r, g, b)) * 256)
    raw = row * 256
    def chunk(tag, body):
        return struct.pack(">I4s", len(body), tag) + body + struct.pack(">I", zlib.crc32(tag + body) & 0xffffffff)
    ihdr = struct.pack(">IIBBBBB", 256, 256, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 1)) + chunk(b"IEND", b"")

terrarium_256 = make_terrarium_256_png()
art = os.path.join(stage, "artifacts")
write_pmtiles(os.path.join(art, "basemap.pmtiles"), 1, mvt_layer("earth") + mvt_layer("roads") + mvt_layer("places"),
              {"vector_layers": [{"id": "earth"}, {"id": "roads"}, {"id": "places"}]})
write_pmtiles(os.path.join(art, "contours.pmtiles"), 1, mvt_layer("contours"),
              {"name": f"Topographic Contours ({interval}m)", "vector_layers": [{"id": "contours", "fields": {"ele": "Number", "elev_ft": "Number", "index": "Number"}}]})
write_pmtiles(os.path.join(art, "hillshade.pmtiles"), 2, png_1x1,
              {"name": "USGS 3DEP Hillshade" if use_us else "AWS Mapzen Terrarium Hillshade", "type": "overlay"})
write_pmtiles(os.path.join(art, "elevation-dem.pmtiles"), 2, terrarium_256,
              {"name": "Terrarium RGB 3D Elevation DEM", "encoding": "terrarium", "tileSize": 256, "type": "overlay"}, min_z=9, max_z=11)
if use_us:
    write_pmtiles(os.path.join(art, "blm.pmtiles"), 1, mvt_layer("land"),
                  {"name": "BLM Surface Management", "vector_layers": [{"id": "land", "fields": {"agency": "String", "adm_manage": "String"}}]})
    write_pmtiles(os.path.join(art, "mvum.pmtiles"), 1, mvt_layer("mvum"),
                  {"name": "USFS MVUM Roads", "vector_layers": [{"id": "mvum", "fields": {"id": "String", "seasonal": "String"}}]})
    write_pmtiles(os.path.join(art, "aerial.pmtiles"), 2, png_1x1, {"name": "USGS Aerial Imagery", "type": "baselayer"})

with open(os.path.join(stage, "raw", "pois.geojson"), "w") as fh:
    json.dump({
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(cx, 5), round(cy, 5)]}, "properties": {"name": "Regional Hub", "place": "town"}},
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(cx + (e - w) * 0.1, 5), round(cy + (n - s) * 0.1, 5)]}, "properties": {"name": "High Summit Pass", "natural": "saddle"}},
        ],
    }, fh)
PY

  PROTOMAPS_SOURCE_URL="https://build.protomaps.com/20261130.pmtiles"
  BLM_URL="https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_SMA_Cached_without_PriUnk/MapServer/1"
  MVUM_URL="https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_02/MapServer/1"
  IMAGERY_URL="https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer"

  BASEMAP_FILE="$STAGE_DIR/artifacts/basemap.pmtiles"
  CONTOURS_FILE="$STAGE_DIR/artifacts/contours.pmtiles"
  HILLSHADE_FILE="$STAGE_DIR/artifacts/hillshade.pmtiles"
  ELEVATION_DEM_FILE="$STAGE_DIR/artifacts/elevation-dem.pmtiles"
  POIS_FILE="$STAGE_DIR/raw/pois.geojson"
  POI_SOURCE_MODE="synthetic"
  VECTOR_ENCODER="synthetic-pmtiles-v3"
  STAGE1_MS=10
  if [ "$WITH_ROUTING_PBF" -eq 1 ]; then
    mkdir -p "$STAGE_DIR/routing"
    printf 'SYNTHETIC-OSM-PBF-%s\n' "$COLLECTION_ID" > "$STAGE_DIR/routing/${COLLECTION_ID}.osm.pbf"
  fi
  if [ "$USE_US_OVERLAYS" -eq 1 ]; then
    DEM_SOURCE_KIND="usgs-3dep"
    DEM_PRIMARY_URL="$(printf '%s' "$PARSED_META" | jq -r '.demUrls[0] // empty')"
    DEM_TITLE_SUFFIX="USGS 3DEP Hillshade"
    DEM_LICENSE="Public Domain"
    DEM_ATTRIBUTION="USGS 3DEP"
    BLM_FILE="$STAGE_DIR/artifacts/blm.pmtiles"
    MVUM_FILE="$STAGE_DIR/artifacts/mvum.pmtiles"
    AERIAL_FILE="$STAGE_DIR/artifacts/aerial.pmtiles"
    BLM_FEATURE_COUNT=1
    MVUM_FEATURE_COUNT=1
    CONTOUR_FEATURE_COUNT=1
    STAGE2_MS=10
    STAGE3_MS=10
  else
    printf '==> [Stage 2] Skipping US federal BLM SMA & USFS MVUM overlays (outside US coverage or --no-us-overlays)\n'
    printf '==> [Stage 3] Building global AWS Mapzen Terrarium hillshade and %s m topographic contours\n' "$CONTOUR_INTERVAL_M"
    DEM_SOURCE_KIND="terrarium"
    DEM_PRIMARY_URL="https://registry.opendata.aws/terrain-tiles/"
    DEM_TITLE_SUFFIX="Terrarium Hillshade"
    DEM_LICENSE="ODbL-1.0 / Public Domain"
    DEM_ATTRIBUTION="AWS Mapzen Terrarium · OpenStreetMap · LINZ / SRTM / GMTED"
    BLM_FILE=""
    MVUM_FILE=""
    AERIAL_FILE=""
    BLM_FEATURE_COUNT=0
    MVUM_FEATURE_COUNT=0
    CONTOUR_FEATURE_COUNT=1
    STAGE2_MS=0
    STAGE3_MS=10
  fi
else
  # ===========================================================================
  # Stage 1 — Protomaps OSM Vector Basemap Extraction (`basemap.pmtiles`)
  # ===========================================================================
  S1_T0="$(now_ms)"
  PROTOMAPS_SOURCE_URL="${PROTOMAPS_BUILD_URL:-}"
  if [ -z "$PROTOMAPS_SOURCE_URL" ]; then
    LATEST_KEY="$(curl -fsSL --connect-timeout 10 --max-time 20 "https://build-metadata.protomaps.dev/builds.json" | jq -r '.[-1].key')"
    PROTOMAPS_SOURCE_URL="https://build.protomaps.com/$LATEST_KEY"
  fi
  printf '==> [Stage 1] Extracting Protomaps basemap (%s) for bbox %s\n' "$PROTOMAPS_SOURCE_URL" "$BBOX"

  BASEMAP_FILE="$STAGE_DIR/artifacts/basemap.pmtiles"
  run_gis pmtiles extract "$PROTOMAPS_SOURCE_URL" "$BASEMAP_FILE" --bbox="$BBOX" --maxzoom=14
  run_gis pmtiles verify "$BASEMAP_FILE"
  printf '%s\n' "$PROTOMAPS_SOURCE_URL" > "$STAGE_DIR/raw/basemap-source.txt"
  STAGE1_MS=$(( $(now_ms) - S1_T0 ))

  BLM_FILE=""
  MVUM_FILE=""
  HILLSHADE_FILE=""
  ELEVATION_DEM_FILE=""
  CONTOURS_FILE=""
  AERIAL_FILE=""
  BLM_FEATURE_COUNT=0
  MVUM_FEATURE_COUNT=0
  CONTOUR_FEATURE_COUNT=0
  STAGE2_MS=0
  STAGE3_MS=0
  VECTOR_ENCODER="none"
  BLM_URL="https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_SMA_Cached_without_PriUnk/MapServer/1"
  MVUM_URL="https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_02/MapServer/1"
  DEM_SOURCE_KIND="none"
  DEM_PRIMARY_URL=""
  DEM_TITLE_SUFFIX="Hillshade"
  DEM_LICENSE="Public Domain"
  DEM_ATTRIBUTION="USGS 3DEP"
  IMAGERY_URL="https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer"

  # Callers test this function with `if`, which switches off set -e inside it, so
  # each command checks its own status. On failure the caller keeps the GeoJSON.
  encoder_failed() {
    printf 'WARNING: %s could not build the %s layer; importing GeoJSON instead. Last output:\n' "$1" "$2" >&2
    tail -n 5 "$3" >&2
    rm -f "$4" "$4-journal"
  }

  encode_vector_pmtiles() {
    local encode_log="$WORK_TMP/encode.log"
    local src_geojson="$1"
    local dst_pmtiles="$2"
    local layer_name="$3"
    local min_z="$4"
    local max_z="$5"
    local extra_mode="$6"

    if has_gis_tool tippecanoe; then
      local tip_flags=(
        -f
        -n "$REGION_TITLE ($layer_name)"
        -l "$layer_name"
        "--minimum-zoom=$min_z"
        "--maximum-zoom=$max_z"
        "--clip-bounding-box=$BBOX"
      )
      if [ "$extra_mode" = "polygons" ]; then
        tip_flags+=(--coalesce-densest-as-needed --extend-zooms-if-still-dropping)
      else
        tip_flags+=(--drop-densest-as-needed --extend-zooms-if-still-dropping)
      fi
      if ! run_gis tippecanoe "${tip_flags[@]}" -o "$dst_pmtiles" "$src_geojson" >"$encode_log" 2>&1 ||
        ! run_gis pmtiles verify "$dst_pmtiles" >"$encode_log" 2>&1; then
        encoder_failed tippecanoe "$layer_name" "$encode_log" "$dst_pmtiles"
        return 1
      fi
      VECTOR_ENCODER="tippecanoe"
      return 0
    fi

    if has_gis_tool ogr2ogr && has_gis_tool pmtiles; then
      local tmp_mbt="$WORK_TMP/${layer_name}.mbtiles"
      rm -f "$tmp_mbt"
      if ! run_gis ogr2ogr -f MBTiles "$tmp_mbt" "$src_geojson" \
        -nln "$layer_name" -dsco "MINZOOM=$min_z" -dsco "MAXZOOM=$max_z" \
        -spat "$WEST" "$SOUTH" "$EAST" "$NORTH" -clipsrc "$WEST" "$SOUTH" "$EAST" "$NORTH" >"$encode_log" 2>&1 ||
        ! run_gis pmtiles convert "$tmp_mbt" "$dst_pmtiles" --tmpdir="$WORK_TMP" >"$encode_log" 2>&1 ||
        ! run_gis pmtiles verify "$dst_pmtiles" >"$encode_log" 2>&1; then
        encoder_failed ogr2ogr "$layer_name" "$encode_log" "$dst_pmtiles"
        return 1
      fi
      rm -f "$tmp_mbt"
      VECTOR_ENCODER="ogr2ogr-mvt+pmtiles"
      return 0
    fi

    return 1
  }

  build_elevation_dem_pmtiles_from_dem() {
    local dem_3857_tif="$1"
    # Plan exact Web Mercator 256x256 XYZ tile grids for z9..z11 so each zoom is warped in IEEE Float32
    # elevation space first (avoiding 256 m RGB-averaging cliffs across Terrarium R-channel boundaries).
    local grid_plan
    grid_plan="$(python3 - "$WEST" "$SOUTH" "$EAST" "$NORTH" <<'PY'
import json, math, sys
w, s, e, n = [float(x) for x in sys.argv[1:5]]
ORIGIN = 20037508.342789244
SPAN = 2.0 * ORIGIN

def lonlat_to_tile(lon, lat, z):
    nt = 1 << z
    tx = max(0, min(nt - 1, int(math.floor((lon + 180.0) / 360.0 * nt))))
    lat_c = max(-85.05112878, min(85.05112878, lat))
    lat_r = math.radians(lat_c)
    ty = max(0, min(nt - 1, int(math.floor((1.0 - math.asinh(math.tan(lat_r)) / math.pi) / 2.0 * nt))))
    return tx, ty

levels = []
for z in (9, 10, 11):
    x0, y0 = lonlat_to_tile(w, n, z)
    x1, y1 = lonlat_to_tile(e, s, z)
    if x1 < x0:
        x0, x1 = x1, x0
    if y1 < y0:
        y0, y1 = y1, y0
    nt = float(1 << z)
    ulx = -ORIGIN + (x0 / nt) * SPAN
    lrx = -ORIGIN + ((x1 + 1) / nt) * SPAN
    uly = ORIGIN - (y0 / nt) * SPAN
    lry = ORIGIN - ((y1 + 1) / nt) * SPAN
    levels.append({
        "z": z,
        "txMin": x0, "txMax": x1,
        "tyMin": y0, "tyMax": y1,
        "cols": (x1 - x0 + 1) * 256,
        "rows": (y1 - y0 + 1) * 256,
        "ulx": ulx, "lry": lry, "lrx": lrx, "uly": uly,
    })
print(json.dumps(levels))
PY
)"
    printf '%s' "$grid_plan" > "$STAGE_DIR/raw/dem-levels.json"

    local idx level_count z cols rows ulx lry lrx uly
    level_count="$(printf '%s' "$grid_plan" | jq 'length')"
    for (( idx = 0; idx < level_count; idx++ )); do
      z="$(printf '%s' "$grid_plan" | jq -r ".[$idx].z")"
      cols="$(printf '%s' "$grid_plan" | jq -r ".[$idx].cols")"
      rows="$(printf '%s' "$grid_plan" | jq -r ".[$idx].rows")"
      ulx="$(printf '%s' "$grid_plan" | jq -r ".[$idx].ulx")"
      lry="$(printf '%s' "$grid_plan" | jq -r ".[$idx].lry")"
      lrx="$(printf '%s' "$grid_plan" | jq -r ".[$idx].lrx")"
      uly="$(printf '%s' "$grid_plan" | jq -r ".[$idx].uly")"
      run_gis gdalwarp -q -of GTiff -ot Float32 \
        -co COMPRESS=NONE -co TILED=NO \
        -te "$ulx" "$lry" "$lrx" "$uly" -te_srs EPSG:3857 -t_srs EPSG:3857 \
        -ts "$cols" "$rows" -r bilinear -dstnodata 0 \
        "$dem_3857_tif" "$STAGE_DIR/raw/dem-z${z}.tif"
    done

    python3 - "$STAGE_DIR/raw" "$WEST" "$SOUTH" "$EAST" "$NORTH" "$REGION_TITLE" <<'PY'
import array, json, math, os, sqlite3, struct, sys, zlib

def read_uncompressed_float32_tiff(path, expected_cols, expected_rows):
    with open(path, "rb") as fh:
        data = fh.read()
    endian = "<" if data[:2] == b"II" else (">" if data[:2] == b"MM" else None)
    if endian is None:
        raise RuntimeError(f"Not a TIFF file: {path}")
    magic, ifd_off = struct.unpack_from(endian + "HI", data, 2)
    if magic != 42:
        raise RuntimeError(f"Unsupported BigTIFF/magic {magic} in {path}")
    num_entries = struct.unpack_from(endian + "H", data, ifd_off)[0]
    type_sizes = {1: 1, 3: 2, 4: 4, 8: 2, 9: 4, 16: 8}
    type_codes = {1: "B", 3: "H", 4: "I", 8: "h", 9: "i", 16: "Q"}
    tags = {}
    pos = ifd_off + 2
    for _ in range(num_entries):
        tag, typ, cnt = struct.unpack_from(endian + "HHI", data, pos)
        val_raw = data[pos + 8:pos + 12]
        pos += 12
        if typ in type_sizes:
            nbytes = type_sizes[typ] * cnt
            src = val_raw[:nbytes] if nbytes <= 4 else data[struct.unpack_from(endian + "I", val_raw, 0)[0]:][:nbytes]
            tags[tag] = struct.unpack(endian + str(cnt) + type_codes[typ], src)
    w, h = tags.get(256, (0,))[0], tags.get(257, (0,))[0]
    if (w, h) != (expected_cols, expected_rows):
        raise RuntimeError(f"TIFF dimensions {(w, h)} != {(expected_cols, expected_rows)}")
    offsets = tags[273]
    counts = tags[279]
    raw_floats = bytearray()
    for off, bc in zip(offsets, counts):
        raw_floats.extend(data[off:off + bc])
    expected_bytes = expected_cols * expected_rows * 4
    if len(raw_floats) < expected_bytes:
        raise RuntimeError(f"Short float32 strip payload: {len(raw_floats)} < {expected_bytes}")
    grid = array.array("f")
    grid.frombytes(bytes(raw_floats[:expected_bytes]))
    if (endian == "<" and sys.byteorder != "little") or (endian == ">" and sys.byteorder != "big"):
        grid.byteswap()
    return grid

raw_dir, w_s, s_s, e_s, n_s, title = sys.argv[1:7]
w, s, e, n = float(w_s), float(s_s), float(e_s), float(n_s)
levels = json.load(open(os.path.join(raw_dir, "dem-levels.json"), encoding="utf-8"))
mbt_path = os.path.join(raw_dir, "elevation-dem.mbtiles")
if os.path.exists(mbt_path):
    os.remove(mbt_path)

ihdr_body = struct.pack(">IIBBBBB", 256, 256, 8, 2, 0, 0, 0)
ihdr_chunk = struct.pack(">I4s", 13, b"IHDR") + ihdr_body + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr_body) & 0xffffffff)
iend_chunk = struct.pack(">I4s", 0, b"IEND") + struct.pack(">I", zlib.crc32(b"IEND") & 0xffffffff)
png_prefix = b"\x89PNG\r\n\x1a\n" + ihdr_chunk

conn = sqlite3.connect(mbt_path)
cur = conn.cursor()
cur.executescript("""
CREATE TABLE metadata (name text, value text);
CREATE TABLE tiles (zoom_level integer, tile_column integer, tile_row integer, tile_data blob);
CREATE UNIQUE INDEX tile_index on tiles (zoom_level, tile_column, tile_row);
""")
cx, cy = (w + e) * 0.5, (s + n) * 0.5
cur.executemany("INSERT INTO metadata (name, value) VALUES (?, ?)", [
    ("name", f"{title} 3D Elevation DEM"),
    ("description", "Terrarium RGB 256x256 elevation-dem (z9-z11)"),
    ("format", "png"),
    ("type", "overlay"),
    ("version", "1"),
    ("minzoom", "9"),
    ("maxzoom", "11"),
    ("bounds", f"{w},{s},{e},{n}"),
    ("center", f"{cx:.6f},{cy:.6f},10"),
])

floor = math.floor
isfinite = math.isfinite

for lvl in levels:
    z = int(lvl["z"])
    tx_min, tx_max = int(lvl["txMin"]), int(lvl["txMax"])
    ty_min, ty_max = int(lvl["tyMin"]), int(lvl["tyMax"])
    cols, rows = int(lvl["cols"]), int(lvl["rows"])
    tif_path = os.path.join(raw_dir, f"dem-z{z}.tif")
    grid = read_uncompressed_float32_tiff(tif_path, cols, rows)

    tms_flip = (1 << z) - 1
    batch = []
    for ty_idx, ty in enumerate(range(ty_min, ty_max + 1)):
        base_y = ty_idx * 256
        tms_row = tms_flip - ty
        for tx_idx, tx in enumerate(range(tx_min, tx_max + 1)):
            base_x = tx_idx * 256
            raw_scanlines = bytearray()
            for py in range(256):
                row_off = (base_y + py) * cols + base_x
                raw_scanlines.append(0)  # PNG filter 0 (None)
                for v in grid[row_off:row_off + 256]:
                    # Encode (v + 32768) -> R=floor(x/256), G=floor(x)%256, B=floor((x-floor(x))*256)
                    x = 32768.0 if (not isfinite(v) or v < -11000.0) else (v + 32768.0)
                    if x <= 0.0:
                        raw_scanlines.extend(b"\x00\x00\x00")
                    elif x >= 65535.99609375:
                        raw_scanlines.extend(b"\xff\xff\xff")
                    else:
                        x256 = int(floor(x * 256.0))
                        raw_scanlines.extend(x256.to_bytes(3, "big"))
            comp = zlib.compress(bytes(raw_scanlines), 4)
            idat = struct.pack(">I4s", len(comp), b"IDAT") + comp + struct.pack(">I", zlib.crc32(b"IDAT" + comp) & 0xffffffff)
            batch.append((z, tx, tms_row, png_prefix + idat + iend_chunk))
    cur.executemany("INSERT INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)", batch)
    conn.commit()
    if os.path.exists(tif_path):
        os.remove(tif_path)

conn.close()
PY

    ELEVATION_DEM_FILE="$STAGE_DIR/artifacts/elevation-dem.pmtiles"
    run_gis pmtiles convert "$STAGE_DIR/raw/elevation-dem.mbtiles" "$ELEVATION_DEM_FILE" --tmpdir="$WORK_TMP"
    run_gis pmtiles verify "$ELEVATION_DEM_FILE"
  }

  build_hillshade_and_contours_from_dem() {
    local dem_3857_tif="$1"
    run_gis gdaldem hillshade -q -multidirectional -compute_edges \
      "$dem_3857_tif" "$STAGE_DIR/raw/hillshade.tif"

    local zoom12_res="38.21851414258813"
    run_gis gdalwarp -q \
      -te "$WEST" "$SOUTH" "$EAST" "$NORTH" -te_srs EPSG:4326 \
      -t_srs EPSG:3857 -tr "$zoom12_res" "$zoom12_res" -r bilinear \
      -of MBTiles -co "NAME=$REGION_TITLE hillshade" -co TILE_FORMAT=PNG \
      "$STAGE_DIR/raw/hillshade.tif" "$STAGE_DIR/raw/hillshade.mbtiles"
    run_gis gdaladdo -q -r average "$STAGE_DIR/raw/hillshade.mbtiles" 2 4 8

    HILLSHADE_FILE="$STAGE_DIR/artifacts/hillshade.pmtiles"
    run_gis pmtiles convert "$STAGE_DIR/raw/hillshade.mbtiles" "$HILLSHADE_FILE" --tmpdir="$WORK_TMP"
    run_gis pmtiles verify "$HILLSHADE_FILE"

    build_elevation_dem_pmtiles_from_dem "$dem_3857_tif"

    run_gis gdalwarp -q \
      -te "$WEST" "$SOUTH" "$EAST" "$NORTH" -te_srs EPSG:4326 \
      -t_srs EPSG:4326 -r bilinear -ot Float32 -co COMPRESS=DEFLATE \
      "$dem_3857_tif" "$STAGE_DIR/raw/elevation-wgs84.tif"

    run_gis gdal_contour -q \
      -a elev_m -i "$CONTOUR_INTERVAL_M" -f GeoJSON \
      "$STAGE_DIR/raw/elevation-wgs84.tif" "$STAGE_DIR/raw/contours-raw.geojson"

    CONTOUR_FEATURE_COUNT="$(python3 - "$STAGE_DIR/raw/contours-raw.geojson" "$STAGE_DIR/raw/contours.geojson" "$CONTOUR_INTERVAL_M" <<'PY'
import json, sys

src_path, dst_path, interval_s = sys.argv[1:4]
index_step = int(interval_s) * 5
doc = json.load(open(src_path, encoding="utf-8"))
features = doc.get("features") or []
for feat in features:
    props = feat.setdefault("properties", {})
    elev_m = int(round(float(props.get("elev_m", 0.0))))
    elev_ft = int(round(elev_m * 3.280839895))
    is_index = 1 if (elev_m % index_step == 0) else 0
    props["elev_m"] = elev_m
    props["ele"] = elev_m
    props["elev_ft"] = elev_ft
    props["index"] = is_index
    props["nth_line"] = 5 if is_index else 1
    props["label"] = f"{elev_ft:,} ft ({elev_m:,} m)"

with open(dst_path, "w", encoding="utf-8") as fh:
    json.dump({"type": "FeatureCollection", "features": features}, fh, separators=(",", ":"))
print(len(features))
PY
)"

    if [ "$CONTOUR_FEATURE_COUNT" -gt 0 ]; then
      if encode_vector_pmtiles "$STAGE_DIR/raw/contours.geojson" "$STAGE_DIR/artifacts/contours.pmtiles" "contours" 9 14 "lines"; then
        CONTOURS_FILE="$STAGE_DIR/artifacts/contours.pmtiles"
      else
        cp "$STAGE_DIR/raw/contours.geojson" "$STAGE_DIR/artifacts/contours.geojson"
        CONTOURS_FILE="$STAGE_DIR/artifacts/contours.geojson"
      fi
    fi
  }

  run_terrarium_terrain_stage() {
    if ! has_gis_tool gdalwarp || ! has_gis_tool gdaldem || ! has_gis_tool gdal_contour; then
      printf '==> [Stage 3] Skipping global Terrarium hillshade & contours (GDAL raster tools unavailable)\n'
      return 0
    fi
    decode_terrarium_tiles_to_ehdr "$BBOX" "$STAGE_DIR/raw"
    if [ ! -f "$STAGE_DIR/raw/terrarium-meta.json" ] || [ "$(jq -r '.ok' "$STAGE_DIR/raw/terrarium-meta.json")" != "true" ]; then
      return 0
    fi
    local t_zoom t_tiles
    t_zoom="$(jq -r '.zoom' "$STAGE_DIR/raw/terrarium-meta.json")"
    t_tiles="$(jq -r '.tileCount' "$STAGE_DIR/raw/terrarium-meta.json")"
    printf '==> [Stage 3] Building global AWS Mapzen Terrarium hillshade and %s m topographic contours (%s z%s DEM tiles)\n' "$CONTOUR_INTERVAL_M" "$t_tiles" "$t_zoom"

    run_gis gdalwarp -q \
      -te "$WEST" "$SOUTH" "$EAST" "$NORTH" -te_srs EPSG:4326 \
      -t_srs EPSG:3857 -tr 30 30 -r cubicspline \
      -ot Float32 -co COMPRESS=DEFLATE -co PREDICTOR=3 \
      "$STAGE_DIR/raw/terrarium-dem.tif" "$STAGE_DIR/raw/elevation-30m.tif"
    rm -f "$STAGE_DIR/raw/terrarium-dem.tif"

    DEM_SOURCE_KIND="terrarium"
    DEM_PRIMARY_URL="https://registry.opendata.aws/terrain-tiles/"
    DEM_TITLE_SUFFIX="Terrarium Hillshade"
    DEM_LICENSE="ODbL-1.0 / Public Domain"
    DEM_ATTRIBUTION="AWS Mapzen Terrarium · OpenStreetMap · LINZ / SRTM / GMTED"
    build_hillshade_and_contours_from_dem "$STAGE_DIR/raw/elevation-30m.tif"
  }

  if [ "$USE_US_OVERLAYS" -eq 0 ]; then
    printf '==> [Stage 2] Skipping US federal BLM SMA & USFS MVUM overlays (outside US coverage or --no-us-overlays)\n'
    S3_T0="$(now_ms)"
    run_terrarium_terrain_stage
    record_peak_scratch
    rm -f "$STAGE_DIR/raw/"*.mbtiles "$STAGE_DIR/raw/hillshade.tif" "$STAGE_DIR/raw/elevation-wgs84.tif" \
          "$STAGE_DIR/raw/contours-raw.geojson"
    STAGE3_MS=$(( $(now_ms) - S3_T0 ))
  else
    # ===========================================================================
    # Stage 2 — BLM Surface Management & USFS MVUM -> Vector PMTiles (Tippecanoe)
    # ===========================================================================
    S2_T0="$(now_ms)"
    if [ "$BLM_MODE" = "colorado" ]; then
      BLM_URL="https://gis.blm.gov/coarcgis/rest/services/lands/BLM_Colorado_Surface_Management_Agency/FeatureServer/1"
    else
      BLM_URL="https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_SMA_Cached_without_PriUnk/MapServer/1"
    fi

    printf '==> [Stage 2] Acquiring intersecting BLM surface management & USFS MVUM roads\n'
    python3 - "$BLM_URL" "$MVUM_URL" "$BBOX" "$STAGE_DIR/raw" "$BLM_MODE" <<'PY'
import json, os, sys, time, urllib.error, urllib.parse, urllib.request

blm_url, mvum_url, bbox, raw_dir, blm_mode = sys.argv[1:6]
headers = {"User-Agent": "Talus-Regional-Prep/0.4"}

def fetch_json(url, params, retries=3):
    data = urllib.parse.urlencode(params).encode("utf-8")
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, data=data, headers=headers)
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            last_err = exc
            if attempt + 1 < retries:
                time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"Failed request to {url}: {last_err}")

def normalize_agency(props):
    raw = str(
        props.get("adm_manage")
        or props.get("adm_code")
        or props.get("ADMIN_AGENCY_CODE")
        or props.get("AGBUR")
        or props.get("LAND_MNGR")
        or ""
    ).strip().upper()
    mapping = {
        "BLM": "BLM",
        "USFS": "USFS",
        "FS": "USFS",
        "NPS": "NPS",
        "USFWS": "USFWS",
        "USFW": "USFWS",
        "FWS": "USFWS",
        "USBR": "USBR",
        "BOR": "USBR",
        "DOD": "DOD",
        "BIA": "TRIBAL",
        "TRIBAL": "TRIBAL",
        "STATE": "STATE",
        "ST": "STATE",
        "STA": "STATE",
        "STB": "STATE",
        "SLB": "STATE",
        "SITLA": "STATE",
        "LG": "LOCAL",
        "LOC": "LOCAL",
        "LOCAL": "LOCAL",
        "OTHFE": "FEDERAL",
        "OTHER FEDERAL": "FEDERAL",
        "PRI": "PRIVATE",
        "PVT": "PRIVATE",
        "PRIVATE": "PRIVATE",
    }
    return mapping.get(raw, raw or "OTHER")

AGENCY_LABELS = {
    "BLM": "Bureau of Land Management",
    "USFS": "U.S. Forest Service",
    "NPS": "National Park Service",
    "USFWS": "U.S. Fish & Wildlife Service",
    "USBR": "Bureau of Reclamation",
    "DOD": "Department of Defense",
    "TRIBAL": "Tribal / BIA Lands",
    "STATE": "State Trust Lands",
    "LOCAL": "Local / County Open Space",
    "FEDERAL": "Other Federal Lands",
    "PRIVATE": "Private Land",
}

def fetch_feature_batch(service_url, batch, max_offset=None):
    params = {
        "objectIds": ",".join(str(x) for x in batch),
        "outSR": "4326",
        "outFields": "*",
        "f": "geojson",
    }
    if max_offset is not None:
        params["maxAllowableOffset"] = str(max_offset)
    try:
        fc = fetch_json(f"{service_url}/query", params, retries=2 if len(batch) > 1 else 3)
    except RuntimeError:
        if len(batch) <= 1:
            raise
        mid = len(batch) // 2
        return fetch_feature_batch(service_url, batch[:mid], max_offset) + fetch_feature_batch(service_url, batch[mid:], max_offset)
    if fc.get("type") == "FeatureCollection" and fc.get("exceededTransferLimit") is not True:
        return fc.get("features") or []
    if len(batch) <= 1:
        raise RuntimeError(f"Truncated or invalid single-object response from {service_url}: {batch}")
    mid = len(batch) // 2
    return fetch_feature_batch(service_url, batch[:mid], max_offset) + fetch_feature_batch(service_url, batch[mid:], max_offset)

def acquire_arcgis_geojson(service_url, out_path, enrich_agency=False, initial_batch=200, max_offset=None):
    ids_payload = fetch_json(f"{service_url}/query", {
        "where": "1=1",
        "geometry": bbox,
        "geometryType": "esriGeometryEnvelope",
        "inSR": "4326",
        "spatialRel": "esriSpatialRelIntersects",
        "returnIdsOnly": "true",
        "f": "json",
    })
    obj_ids = sorted(ids_payload.get("objectIds") or [])
    id_field = ids_payload.get("objectIdFieldName") or "OBJECTID"
    if not obj_ids:
        print(f"  [Stage 2] No intersecting features in {service_url} for bbox {bbox}; skipping overlay.")
        return 0

    features = []
    for idx in range(0, len(obj_ids), initial_batch):
        batch = obj_ids[idx:idx + initial_batch]
        for feat in fetch_feature_batch(service_url, batch, max_offset=max_offset):
            if not feat.get("geometry"):
                continue
            props = feat.setdefault("properties", {})
            if enrich_agency:
                agency = normalize_agency(props)
                props["agency"] = agency
                props["adm_manage"] = agency
                if not str(props.get("ADMIN_UNIT_NAME") or "").strip():
                    st = str(props.get("ADMIN_ST") or "").strip().upper()
                    base_label = AGENCY_LABELS.get(agency, agency)
                    props["ADMIN_UNIT_NAME"] = f"{base_label} ({st})" if (st and agency != "PRIVATE") else base_label
            features.append(feat)

    got_ids = sorted(f["properties"][id_field] for f in features if id_field in f.get("properties", {}))
    if len(features) == len(obj_ids) and got_ids != obj_ids:
        raise RuntimeError(f"Object ID mismatch on {service_url}: expected {len(obj_ids)}, got {len(got_ids)}")

    if not features:
        return 0
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump({"type": "FeatureCollection", "features": features}, fh, separators=(",", ":"))
    return len(features)

blm_batch = 3 if blm_mode != "colorado" else 200
blm_offset = "0.00005" if blm_mode != "colorado" else None
blm_n = acquire_arcgis_geojson(blm_url, os.path.join(raw_dir, "land.geojson"), enrich_agency=True, initial_batch=blm_batch, max_offset=blm_offset)
mvum_n = acquire_arcgis_geojson(mvum_url, os.path.join(raw_dir, "mvum.geojson"), enrich_agency=False, initial_batch=200)
with open(os.path.join(raw_dir, "overlay-counts.json"), "w") as fh:
    json.dump({"blmFeatures": blm_n, "mvumFeatures": mvum_n}, fh)
PY

    if [ -f "$STAGE_DIR/raw/land.geojson" ] && [ "$BLM_MODE" != "colorado" ] && has_gis_tool ogr2ogr; then
      run_gis ogr2ogr -f GeoJSON "$STAGE_DIR/raw/land-clipped.geojson" "$STAGE_DIR/raw/land.geojson" \
        -spat "$WEST" "$SOUTH" "$EAST" "$NORTH" \
        -clipsrc "$WEST" "$SOUTH" "$EAST" "$NORTH" \
        -explodecollections -skipfailures >/dev/null 2>&1
      python3 - "$STAGE_DIR/raw/land-clipped.geojson" "$STAGE_DIR/raw/land.geojson" "$STAGE_DIR/raw/overlay-counts.json" <<'PY'
import json, sys
clipped_path, dst_path, counts_path = sys.argv[1:4]
doc = json.load(open(clipped_path, encoding="utf-8"))
polys = [
    f for f in (doc.get("features") or [])
    if (f.get("geometry") or {}).get("type") in ("Polygon", "MultiPolygon")
    and (f.get("geometry") or {}).get("coordinates")
]
if polys:
    with open(dst_path, "w", encoding="utf-8") as fh:
        json.dump({"type": "FeatureCollection", "features": polys}, fh, separators=(",", ":"))
    counts = json.load(open(counts_path, encoding="utf-8"))
    counts["blmRawMultiPolygons"] = counts.get("blmFeatures", len(polys))
    counts["blmFeatures"] = len(polys)
    with open(counts_path, "w", encoding="utf-8") as fh:
        json.dump(counts, fh)
PY
      rm -f "$STAGE_DIR/raw/land-clipped.geojson"
    fi

    BLM_FEATURE_COUNT="$(jq -r '.blmFeatures' "$STAGE_DIR/raw/overlay-counts.json")"
    MVUM_FEATURE_COUNT="$(jq -r '.mvumFeatures' "$STAGE_DIR/raw/overlay-counts.json")"

    VECTOR_ENCODER="geojson-fallback"
    if [ -f "$STAGE_DIR/raw/land.geojson" ] && [ "$BLM_FEATURE_COUNT" -gt 0 ]; then
      if encode_vector_pmtiles "$STAGE_DIR/raw/land.geojson" "$STAGE_DIR/artifacts/blm.pmtiles" "land" 5 14 "polygons"; then
        BLM_FILE="$STAGE_DIR/artifacts/blm.pmtiles"
      else
        cp "$STAGE_DIR/raw/land.geojson" "$STAGE_DIR/artifacts/blm.geojson"
        BLM_FILE="$STAGE_DIR/artifacts/blm.geojson"
      fi
    fi

    if [ -f "$STAGE_DIR/raw/mvum.geojson" ] && [ "$MVUM_FEATURE_COUNT" -gt 0 ]; then
      if encode_vector_pmtiles "$STAGE_DIR/raw/mvum.geojson" "$STAGE_DIR/artifacts/mvum.pmtiles" "mvum" 7 14 "lines"; then
        MVUM_FILE="$STAGE_DIR/artifacts/mvum.pmtiles"
      else
        cp "$STAGE_DIR/raw/mvum.geojson" "$STAGE_DIR/artifacts/mvum.geojson"
        MVUM_FILE="$STAGE_DIR/artifacts/mvum.geojson"
      fi
    fi
    STAGE2_MS=$(( $(now_ms) - S2_T0 ))

    # ===========================================================================
    # Stage 3 — USGS 3DEP DEM -> Hillshade (`hillshade.pmtiles`) + Contours (`contours.pmtiles`)
    # ===========================================================================
    S3_T0="$(now_ms)"
    AVAILABLE_DEM_URLS="$(python3 - "$PARSED_META" <<'PY'
import json, sys, urllib.error, urllib.request
meta = json.loads(sys.argv[1])
valid = []
for u in meta.get("demUrls") or []:
    req = urllib.request.Request(u, method="HEAD", headers={"User-Agent": "Talus-Regional-Prep/0.4"})
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            if 200 <= resp.status < 300:
                valid.append(u)
    except (urllib.error.URLError, TimeoutError):
        continue
print(json.dumps(valid))
PY
)"
    DEM_COUNT="$(printf '%s' "$AVAILABLE_DEM_URLS" | jq 'length')"
    if [ "$DEM_COUNT" -gt 0 ]; then
      printf '==> [Stage 3] Building USGS 3DEP hillshade and %s m topographic contours (%s DEM tiles)\n' "$CONTOUR_INTERVAL_M" "$DEM_COUNT"
      DEM_SOURCE_KIND="usgs-3dep"
      DEM_PRIMARY_URL="$(printf '%s' "$AVAILABLE_DEM_URLS" | jq -r '.[0]')"
      DEM_TITLE_SUFFIX="USGS 3DEP Hillshade"
      DEM_LICENSE="Public Domain"
      DEM_ATTRIBUTION="USGS 3DEP"
      mapfile -t DEM_VSICURLS < <(printf '%s' "$AVAILABLE_DEM_URLS" | jq -r '.[] | "/vsicurl/" + .')

      run_gis gdalwarp -q \
        -te "$WEST" "$SOUTH" "$EAST" "$NORTH" -te_srs EPSG:4326 \
        -t_srs EPSG:3857 -tr 30 30 -r bilinear \
        -ot Float32 -co COMPRESS=DEFLATE -co PREDICTOR=3 \
        "${DEM_VSICURLS[@]}" "$STAGE_DIR/raw/elevation-30m.tif"

      build_hillshade_and_contours_from_dem "$STAGE_DIR/raw/elevation-30m.tif"
    else
      printf '==> [Stage 3] No published USGS 1-arc-second DEM tiles for bbox; falling back to global AWS Mapzen Terrarium DEM\n'
      run_terrarium_terrain_stage
    fi

    if [ "$SKIP_AERIAL" -eq 0 ]; then
      printf '==> [Stage 3b] Acquiring USGS aerial orthoimagery (`aerial.pmtiles`)\n'
      cat > "$STAGE_DIR/raw/imagery.xml" <<'XML'
<GDAL_WMS>
  <Service name="TMS">
    <ServerUrl>https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}</ServerUrl>
  </Service>
  <DataWindow>
    <UpperLeftX>-20037508.342789244</UpperLeftX>
    <UpperLeftY>20037508.342789244</UpperLeftY>
    <LowerRightX>20037508.342789244</LowerRightX>
    <LowerRightY>-20037508.342789244</LowerRightY>
    <TileLevel>13</TileLevel>
    <TileCountX>1</TileCountX>
    <TileCountY>1</TileCountY>
    <YOrigin>top</YOrigin>
  </DataWindow>
  <Projection>EPSG:3857</Projection>
  <BlockSizeX>256</BlockSizeX>
  <BlockSizeY>256</BlockSizeY>
  <BandsCount>3</BandsCount>
  <MaxConnections>4</MaxConnections>
  <Timeout>25</Timeout>
</GDAL_WMS>
XML
      ZOOM13_RES="19.109257071294063"
      run_gis gdalwarp -q \
        -te "$WEST" "$SOUTH" "$EAST" "$NORTH" -te_srs EPSG:4326 \
        -t_srs EPSG:3857 -tr "$ZOOM13_RES" "$ZOOM13_RES" -r bilinear \
        -co COMPRESS=DEFLATE "$STAGE_DIR/raw/imagery.xml" "$STAGE_DIR/raw/aerial-z13.tif"
      run_gis gdal_translate -q -of MBTiles \
        -co "NAME=$REGION_TITLE aerial imagery" -co TILE_FORMAT=JPEG -co QUALITY=85 \
        "$STAGE_DIR/raw/aerial-z13.tif" "$STAGE_DIR/raw/aerial.mbtiles"
      run_gis gdaladdo -q -r average "$STAGE_DIR/raw/aerial.mbtiles" 2 4 8 16
      AERIAL_FILE="$STAGE_DIR/artifacts/aerial.pmtiles"
      run_gis pmtiles convert "$STAGE_DIR/raw/aerial.mbtiles" "$AERIAL_FILE" --tmpdir="$WORK_TMP"
      run_gis pmtiles verify "$AERIAL_FILE"
    fi

    record_peak_scratch
    rm -f "$STAGE_DIR/raw/"*.mbtiles "$STAGE_DIR/raw/hillshade.tif" "$STAGE_DIR/raw/elevation-wgs84.tif" \
          "$STAGE_DIR/raw/contours-raw.geojson" "$STAGE_DIR/raw/imagery.xml"
    STAGE3_MS=$(( $(now_ms) - S3_T0 ))
  fi

  # ===========================================================================
  # Stage 4a — Regional POI Extraction (`pois.geojson`) & Optional Routing Crop
  # ===========================================================================
  POIS_FILE="$STAGE_DIR/raw/pois.geojson"
  if [ -n "$OSM_PBF_SOURCE" ] && [ -f "$OSM_PBF_SOURCE" ] && has_gis_tool osmium; then
    printf '==> [Stage 4] Extracting regional POIs from %s with Osmium\n' "$(basename "$OSM_PBF_SOURCE")"
    POI_SOURCE_MODE="osmium-local-pbf"
    run_gis osmium extract --overwrite --bbox="$BBOX" "$OSM_PBF_SOURCE" -o "$STAGE_DIR/raw/region.osm.pbf"
    osmium_node_filters=""
    for poi_key in $TALUS_OSMIUM_NODE_KEYS; do
      osmium_node_filters="$osmium_node_filters n/$poi_key"
    done
    # shellcheck disable=SC2086
    run_gis osmium tags-filter --overwrite --omit-referenced "$STAGE_DIR/raw/region.osm.pbf" \
      $osmium_node_filters \
      -o "$STAGE_DIR/raw/pois.osm.pbf"
    run_gis osmium export --overwrite --geometry-types=point "$STAGE_DIR/raw/pois.osm.pbf" -o "$POIS_FILE"
    rm -f "$STAGE_DIR/raw/pois.osm.pbf"
    if [ "$WITH_ROUTING_PBF" -eq 1 ]; then
      mkdir -p "$STAGE_DIR/routing"
      run_gis osmium extract --overwrite --bbox="$ROUTING_BBOX" "$OSM_PBF_SOURCE" \
        -o "$STAGE_DIR/routing/${COLLECTION_ID}.osm.pbf"
    fi
  else
    printf '==> [Stage 4] Querying regional named POIs via Overpass API\n'
    POI_SOURCE_MODE="overpass-api"
    python3 - "$SOUTH" "$WEST" "$NORTH" "$EAST" "$POIS_FILE" <<'PY'
import json, sys, time, urllib.error, urllib.parse, urllib.request
s, w, n, e, out_path = sys.argv[1:6]
ql = f"""[out:json][timeout:60];
(
  node["name"]["place"]({s},{w},{n},{e});
  node["name"]["natural"~"peak|saddle|spring|hot_spring|arch|cliff|rock|cape|gorge|glacier|waterfall|bay|beach"]({s},{w},{n},{e});
  node["name"]["waterway"="waterfall"]({s},{w},{n},{e});
  node["name"]["tourism"]({s},{w},{n},{e});
  node["name"]["amenity"]({s},{w},{n},{e});
  node["name"]["shop"]({s},{w},{n},{e});
  node["name"]["information"]({s},{w},{n},{e});
  node["name"]["leisure"]({s},{w},{n},{e});
);
out body;"""
endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
payload = None
last_err = None
for ep in endpoints:
    try:
        req = urllib.request.Request(
            ep,
            data=urllib.parse.urlencode({"data": ql}).encode("utf-8"),
            headers={"User-Agent": "Talus-Regional-Prep/0.3"},
        )
        with urllib.request.urlopen(req, timeout=70) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
            break
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        last_err = exc
        time.sleep(1.5)
if payload is None:
    raise RuntimeError(f"Overpass query failed across mirrors: {last_err}")
features = []
for el in payload.get("elements") or []:
    if el.get("type") == "node" and "lon" in el and "lat" in el:
        tags = el.get("tags") or {}
        if tags.get("name"):
            features.append({
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [el["lon"], el["lat"]]},
                "properties": tags,
            })
if not features:
    raise RuntimeError("Overpass returned zero named POI nodes for bbox")
with open(out_path, "w", encoding="utf-8") as fh:
    json.dump({"type": "FeatureCollection", "features": features}, fh)
PY
    if [ "$WITH_ROUTING_PBF" -eq 1 ]; then
      if has_gis_tool osmium && python3 - "$ROUTING_BBOX" "$STAGE_DIR/raw/routing.osm" <<'PY'
import sys, urllib.error, urllib.parse, urllib.request
w, s, e, n = [float(x) for x in sys.argv[1].split(",")]
out_osm = sys.argv[2]
if (e - w) * (n - s) > 1.5:
    raise SystemExit(1)
ql = f'[out:xml][timeout:60];(way["highway"]({s},{w},{n},{e});>;);out meta;'
for ep in ("https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"):
    try:
        req = urllib.request.Request(
            ep,
            data=urllib.parse.urlencode({"data": ql}).encode("utf-8"),
            headers={"User-Agent": "Talus-Regional-Prep/0.5"},
        )
        with urllib.request.urlopen(req, timeout=65) as resp:
            xml_bytes = resp.read()
        if b"<osm" in xml_bytes and b"<way" in xml_bytes:
            with open(out_osm, "wb") as fh:
                fh.write(xml_bytes)
            raise SystemExit(0)
    except Exception:
        continue
raise SystemExit(1)
PY
      then
        mkdir -p "$STAGE_DIR/routing"
        if run_gis osmium sort --overwrite "$STAGE_DIR/raw/routing.osm" -o "$STAGE_DIR/routing/${COLLECTION_ID}.osm.pbf" >/dev/null 2>&1 || \
           run_gis osmium cat --overwrite "$STAGE_DIR/raw/routing.osm" -o "$STAGE_DIR/routing/${COLLECTION_ID}.osm.pbf" >/dev/null 2>&1; then
          printf '==> [Stage 4] Exported Overpass highway routing graph -> routing/%s.osm.pbf\n' "$COLLECTION_ID"
        else
          rm -rf "$STAGE_DIR/routing"
          printf '==> [Stage 4] Note: osmium routing PBF conversion skipped (map & search unaffected)\n'
        fi
        rm -f "$STAGE_DIR/raw/routing.osm"
      else
        printf '==> [Stage 4] Note: --with-routing-pbf skipped (supply --osm-pbf <extract> for large-area offline routing prep)\n'
      fi
    fi
  fi
fi

# =============================================================================
# Stage 4b — Talus Library Import, Trip-Pack SQLite Index & Versioned Collection
# =============================================================================
S4_T0="$(now_ms)"
printf '==> [Stage 4b] Importing layers into Talus library, building search.sqlite trip pack & collection\n'

BASEMAP_OUT="$("$TALUS_BIN" import -library "$STAGE_DIR/library" \
  -title "$REGION_TITLE Basemap" \
  -role basemap \
  -vintage "$VINTAGE_DATE" \
  -source "$PROTOMAPS_SOURCE_URL" \
  -license "ODbL-1.0" \
  -attribution "© OpenStreetMap contributors · Protomaps" \
  "$BASEMAP_FILE")"
BASEMAP_ARCHIVE_ID="$(printf '%s' "$BASEMAP_OUT" | awk '{print $1}')"

if [ -n "${BLM_FILE:-}" ] && [ -f "$BLM_FILE" ]; then
  "$TALUS_BIN" import -library "$STAGE_DIR/library" \
    -title "$REGION_TITLE BLM Surface Management" \
    -role land-management \
    -vintage "$VINTAGE_DATE" \
    -source "$BLM_URL" \
    -license "Public Domain" \
    -attribution "U.S. Bureau of Land Management" \
    "$BLM_FILE" >/dev/null
fi

if [ -n "${MVUM_FILE:-}" ] && [ -f "$MVUM_FILE" ]; then
  "$TALUS_BIN" import -library "$STAGE_DIR/library" \
    -title "$REGION_TITLE USFS MVUM Roads" \
    -role mvum \
    -vintage "$VINTAGE_DATE" \
    -source "$MVUM_URL" \
    -license "Public Domain" \
    -attribution "U.S. Forest Service" \
    "$MVUM_FILE" >/dev/null
fi

if [ -n "${HILLSHADE_FILE:-}" ] && [ -f "$HILLSHADE_FILE" ]; then
  "$TALUS_BIN" import -library "$STAGE_DIR/library" \
    -title "$REGION_TITLE ${DEM_TITLE_SUFFIX:-Hillshade}" \
    -role terrain \
    -vintage "$VINTAGE_DATE" \
    -source "${DEM_PRIMARY_URL:-https://registry.opendata.aws/terrain-tiles/}" \
    -license "${DEM_LICENSE:-Public Domain}" \
    -attribution "${DEM_ATTRIBUTION:-AWS Mapzen Terrarium}" \
    "$HILLSHADE_FILE" >/dev/null
fi

if [ -n "${ELEVATION_DEM_FILE:-}" ] && [ -f "$ELEVATION_DEM_FILE" ]; then
  "$TALUS_BIN" import -library "$STAGE_DIR/library" \
    -title "$REGION_TITLE 3D Elevation DEM" \
    -role elevation-dem \
    -vintage "$VINTAGE_DATE" \
    -source "${DEM_PRIMARY_URL:-https://registry.opendata.aws/terrain-tiles/}" \
    -license "${DEM_LICENSE:-Public Domain}" \
    -attribution "${DEM_ATTRIBUTION:-AWS Mapzen Terrarium}" \
    "$ELEVATION_DEM_FILE" >/dev/null
fi

if [ -n "${CONTOURS_FILE:-}" ] && [ -f "$CONTOURS_FILE" ]; then
  # Use `-role contours` when supported by the binary, falling back cleanly to `-role overlay`.
  if ! "$TALUS_BIN" import -library "$STAGE_DIR/library" \
    -title "$REGION_TITLE Contours (${CONTOUR_INTERVAL_M} m)" \
    -role contours \
    -vintage "$VINTAGE_DATE" \
    -source "${DEM_PRIMARY_URL:-https://registry.opendata.aws/terrain-tiles/}" \
    -license "${DEM_LICENSE:-Public Domain}" \
    -attribution "${DEM_ATTRIBUTION:-AWS Mapzen Terrarium}" \
    "$CONTOURS_FILE" >/dev/null 2>&1; then
    "$TALUS_BIN" import -library "$STAGE_DIR/library" \
      -title "$REGION_TITLE Contours (${CONTOUR_INTERVAL_M} m)" \
      -role overlay \
      -vintage "$VINTAGE_DATE" \
      -source "${DEM_PRIMARY_URL:-https://registry.opendata.aws/terrain-tiles/}" \
      -license "${DEM_LICENSE:-Public Domain}" \
      -attribution "${DEM_ATTRIBUTION:-AWS Mapzen Terrarium}" \
      "$CONTOURS_FILE" >/dev/null
  fi
fi

if [ -n "${AERIAL_FILE:-}" ] && [ -f "$AERIAL_FILE" ]; then
  "$TALUS_BIN" import -library "$STAGE_DIR/library" \
    -title "$REGION_TITLE USGS Aerial Orthoimagery" \
    -role imagery \
    -vintage "$VINTAGE_DATE" \
    -source "$IMAGERY_URL" \
    -license "Public Domain" \
    -attribution "USGS The National Map" \
    "$AERIAL_FILE" >/dev/null
fi

"$TALUS_BIN" verify -library "$STAGE_DIR/library" >/dev/null

"$TALUS_BIN" pack build \
  -library "$STAGE_DIR/library" \
  -archive "$BASEMAP_ARCHIVE_ID" \
  -places "$POIS_FILE" \
  -out "$STAGE_DIR/trip-pack" \
  -source "$GEOFABRIK_PAGE" \
  -license "ODbL-1.0" \
  -attribution "© OpenStreetMap contributors" >/dev/null
"$TALUS_BIN" pack verify "$STAGE_DIR/trip-pack"

if [ "$USE_US_OVERLAYS" -eq 1 ]; then
  COL_LICENSE="ODbL-1.0 / Public Domain"
  COL_ATTRIBUTION="© OpenStreetMap contributors · Protomaps · USGS 3DEP · BLM · USFS"
elif [ "${DEM_SOURCE_KIND:-none}" = "terrarium" ]; then
  COL_LICENSE="ODbL-1.0 / Public Domain"
  COL_ATTRIBUTION="© OpenStreetMap contributors · Protomaps · AWS Mapzen Terrarium"
else
  COL_LICENSE="ODbL-1.0"
  COL_ATTRIBUTION="© OpenStreetMap contributors · Protomaps"
fi

"$TALUS_BIN" collection build \
  -from-library "$STAGE_DIR/library" \
  -pack "$STAGE_DIR/trip-pack" \
  -id "$COLLECTION_ID" \
  -version "$COLLECTION_VERSION" \
  -title "$REGION_TITLE" \
  -vintage "$VINTAGE_DATE" \
  -source "$PROTOMAPS_SOURCE_URL" \
  -license "$COL_LICENSE" \
  -attribution "$COL_ATTRIBUTION" \
  -out "$STAGE_DIR/collection" >/dev/null

record_peak_scratch
# Remove raw GeoJSON / intermediate DEM duplicates now that verified library + collection + pack exist.
rm -rf "$STAGE_DIR/raw"

STAGE4_MS=$(( $(now_ms) - S4_T0 ))
TOTAL_MS=$(( $(now_ms) - PREP_START_MS ))

python3 - "$STAGE_DIR" "$REGION_ID" "$REGION_TITLE" "$BBOX" "$VECTOR_ENCODER" "$POI_SOURCE_MODE" \
  "$BLM_FEATURE_COUNT" "$MVUM_FEATURE_COUNT" "$CONTOUR_FEATURE_COUNT" \
  "$STAGE1_MS" "$STAGE2_MS" "$STAGE3_MS" "$STAGE4_MS" "$TOTAL_MS" "$PEAK_SCRATCH_BYTES" "$USE_US_OVERLAYS" "${DEM_SOURCE_KIND:-none}" <<'PY'
import json, os, sys

(
    stage, region_id, title, bbox_str, vec_enc, poi_mode,
    blm_cnt, mvum_cnt, contour_cnt,
    s1_ms, s2_ms, s3_ms, s4_ms, total_ms, peak_scratch, use_us_s, dem_source,
) = sys.argv[1:18]

art_dir = os.path.join(stage, "artifacts")
artifact_sizes = {
    name: os.path.getsize(os.path.join(art_dir, name))
    for name in sorted(os.listdir(art_dir))
    if os.path.isfile(os.path.join(art_dir, name))
}
pack_manifest = json.load(open(os.path.join(stage, "trip-pack", "manifest.json")))
col_manifest = json.load(open(os.path.join(stage, "collection", "collection.json")))

metrics = {
    "regionId": region_id,
    "title": title,
    "bbox": [float(x) for x in bbox_str.split(",")],
    "usOverlaysIncluded": use_us_s == "1",
    "demSource": dem_source,
    "vectorEncoder": vec_enc,
    "poiSourceMode": poi_mode,
    "featureCounts": {
        "blmPolygons": int(blm_cnt),
        "mvumRoads": int(mvum_cnt),
        "contourLines": int(contour_cnt),
        "indexedPlaces": pack_manifest["places"]["count"],
    },
    "artifactBytes": artifact_sizes,
    "tripPackBytes": sum(f["bytes"] for f in pack_manifest["files"]),
    "collectionTotalBytes": col_manifest["totalBytes"],
    "peakScratchBytes": int(peak_scratch),
    "collectionKey": f"{col_manifest['id']}@{col_manifest['version']}",
    "timingsMs": {
        "stage1BasemapMs": int(s1_ms),
        "stage2AgencyOverlaysMs": int(s2_ms),
        "stage3TerrainAndContoursMs": int(s3_ms),
        "stage4PackAndCollectionMs": int(s4_ms),
        "totalElapsedMs": int(total_ms),
    },
}
with open(os.path.join(stage, "prep-metrics.json"), "w", encoding="utf-8") as fh:
    json.dump(metrics, fh, indent=2)
    fh.write("\n")
print(json.dumps(metrics, indent=2))
PY

chmod 0755 "$STAGE_DIR"
mv -T "$STAGE_DIR" "$OUT_ABS"
printf '==> Completed %s in %.2fs -> %s\n' "$REGION_TITLE" "$(python3 -c "print($TOTAL_MS / 1000.0)")" "$OUT_ABS"
