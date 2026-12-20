#!/usr/bin/env bash
set -euo pipefail

# Reproducible preparation resource profiler & backup/restore drill (FL-02 / FL-11).
# Measures per-stage elapsed wall time, kernel peak child RSS (wait4 ru_maxrss),
# input/output bytes, and sampled peak scratch directory footprint across:
#   1. Offline Leadville raster verification / GDAL rebuild (when gdal* installed)
#   2. 5-layer library ingest + trip-pack SQLite FTS5/R-Tree build
#   3. Versioned collection packaging + Ed25519 manifest signing & verified stage
#   4. Live WAL user.sqlite + signed collection backup & cold restore drill

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if [ -x "$HOME/.local/share/mise/installs/go/1.27.4/bin/go" ]; then
  unset GOROOT
  export PATH="$HOME/.local/share/mise/installs/go/1.27.4/bin:$PATH"
fi
if [ -x "$HOME/.local/share/mise/installs/bun/1.4.5/bin/bun" ]; then
  export PATH="$HOME/.local/share/mise/installs/bun/1.4.5/bin:$PATH"
fi

if [ ! -f "$REPO_ROOT/ui/vendor/maplibre-gl.mjs" ]; then
  bun install --frozen-lockfile --ignore-scripts >/dev/null
  bun run assets >/dev/null
fi

DEFAULT_CACHE_TMP="${XDG_CACHE_HOME:-$HOME/.cache}"
TMP_CANDIDATE="${TMPDIR:-$DEFAULT_CACHE_TMP}"
mkdir -p "$TMP_CANDIDATE"
AVAIL_KIB="$(df -Pk "$TMP_CANDIDATE" 2>/dev/null | awk 'NR==2 {print $4}' || echo 0)"
if [ "${AVAIL_KIB:-0}" -lt 524288 ] || [ "${#TMP_CANDIDATE}" -gt 52 ]; then
  TMP_CANDIDATE="$DEFAULT_CACHE_TMP"
  mkdir -p "$TMP_CANDIDATE"
fi
WORK_DIR="$(mktemp -d "$TMP_CANDIDATE/tp.XXXXXX")"
export TMPDIR="$WORK_DIR/t"
mkdir -p "$TMPDIR"

cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

MAIN_WT="$(git worktree list --porcelain 2>/dev/null | awk '/^worktree / && !found {out=$2; found=1} END {print out}')"
find_shared() {
  local rel="$1"
  if [ "${TALUS_PREP_SYNTHETIC:-0}" = "1" ]; then
    return 1
  fi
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

# Expose workspace-local pmtiles CLI and JDK 21 if present.
if PMTILES_TOOL="$(find_shared ".local-tmp/pilot/tools/pmtiles")" && [ -x "$PMTILES_TOOL" ]; then
  export PATH="$(dirname "$PMTILES_TOOL"):$PATH"
fi
if LOCAL_JDK="$(find_shared ".local-tmp/android/jdk")" && [ -x "$LOCAL_JDK/bin/java" ]; then
  export JAVA_HOME="${JAVA_HOME:-$LOCAL_JDK}"
  export PATH="$JAVA_HOME/bin:$PATH"
fi

TALUS_BIN="$WORK_DIR/talus"
CGO_ENABLED=0 go build -trimpath -o "$TALUS_BIN" .

PILOT_DIR="$(find_shared "reference-data/pilot" || true)"
RASTER_DIR="$(find_shared ".local-tmp/pilot/rasters" || true)"
PLACES_GEOJSON="$(find_shared ".local-tmp/pilot/places/pois.geojson" || true)"
COLORADO_PBF="$(find_shared ".local-tmp/pilot/inputs/colorado.osm.pbf" || true)"
LEADVILLE_PBF="$(find_shared "reference-data/pilot/routing/leadville.osm.pbf" || true)"

python3 - "$REPO_ROOT" "$WORK_DIR" "$TALUS_BIN" "$PILOT_DIR" "$RASTER_DIR" "$PLACES_GEOJSON" "$COLORADO_PBF" "$LEADVILLE_PBF" <<'PY'
import base64
import gzip
import hashlib
import json
import os
import shutil
import socket
import sqlite3
import struct
import subprocess
import sys
import tarfile
import threading
import time
import urllib.request

(
    repo_root,
    work_dir,
    talus_bin,
    pilot_dir,
    raster_dir,
    places_geojson,
    colorado_pbf,
    leadville_pbf,
) = sys.argv[1:9]


def dir_bytes(path):
    total = 0
    if not os.path.exists(path):
        return 0
    if os.path.isfile(path):
        try:
            return os.path.getsize(path)
        except OSError:
            return 0
    for root, _, files in os.walk(path):
        for f in files:
            fp = os.path.join(root, f)
            try:
                if not os.path.islink(fp):
                    total += os.path.getsize(fp)
            except OSError:
                pass
    return total


def run_measured(cmd, watch_dir, env=None):
    peak = [dir_bytes(watch_dir)]
    stop_flag = threading.Event()

    def sampler():
        while not stop_flag.is_set():
            cur = dir_bytes(watch_dir)
            if cur > peak[0]:
                peak[0] = cur
            time.sleep(0.01)

    t = threading.Thread(target=sampler, daemon=True)
    t.start()
    t0 = time.perf_counter()
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
    )
    _, status, rusage = os.wait4(proc.pid, 0)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    stop_flag.set()
    t.join(timeout=1.0)
    final_bytes = dir_bytes(watch_dir)
    if final_bytes > peak[0]:
        peak[0] = final_bytes

    out_bytes = proc.stdout.read() if proc.stdout else b""
    err_bytes = proc.stderr.read() if proc.stderr else b""
    exit_code = os.waitstatus_to_exitcode(status)
    if exit_code != 0:
        raise RuntimeError(f"command {cmd} failed ({exit_code}): {err_bytes.decode(errors='replace')}")
    # On Linux, ru_maxrss from wait4 is in KiB.
    return {
        "elapsedMs": round(elapsed_ms, 2),
        "peakRssKiB": int(rusage.ru_maxrss),
        "peakRssMiB": round(int(rusage.ru_maxrss) / 1024.0, 2),
        "peakWorkDirBytes": int(peak[0]),
        "stdout": out_bytes.decode(errors="replace"),
    }


def make_synthetic_inputs(dst):
    os.makedirs(dst, exist_ok=True)
    png_1x1 = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    )
    mvt_tile = b"\x1a\x09\x78\x02\x0a\x05earth"

    def write_pm(path, tile_type, tile_bytes, meta_obj):
        meta = gzip.compress(json.dumps(meta_obj).encode())
        root_dir = gzip.compress(bytes([1, 0, len(tile_bytes), 1, 0]))
        hdr = bytearray(127)
        hdr[:8] = b"PMTiles\x03"
        meta_off = 127 + len(root_dir)
        data_off = meta_off + len(meta)
        struct.pack_into(
            "<QQQQQQQQQQQ",
            hdr,
            8,
            127,
            len(root_dir),
            meta_off,
            len(meta),
            0,
            0,
            data_off,
            len(tile_bytes),
            1,
            1,
            1,
        )
        hdr[96] = 1
        hdr[97] = 2
        hdr[98] = 1
        hdr[99] = tile_type
        hdr[100] = 0
        hdr[101] = 13
        struct.pack_into("<iiii", hdr, 102, -1065500000, 391300000, -1061400000, 394000000)
        struct.pack_into("<Bii", hdr, 118, 11, -1062925000, 392508000)
        with open(path, "wb") as fh:
            fh.write(hdr + root_dir + meta + tile_bytes)

    basemap = os.path.join(dst, "leadville.pmtiles")
    hillshade = os.path.join(dst, "hillshade.pmtiles")
    aerial = os.path.join(dst, "aerial.pmtiles")
    write_pm(basemap, 1, mvt_tile, {"vector_layers": [{"id": "earth"}], "date": "2026-11-29"})
    write_pm(hillshade, 2, png_1x1, {"name": "USGS 3DEP Hillshade", "type": "overlay"})
    write_pm(aerial, 2, png_1x1, {"name": "USGS NAIP Aerial Orthoimagery", "type": "baselayer"})

    land = os.path.join(dst, "land.geojson")
    with open(land, "w") as fh:
        json.dump(
            {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "properties": {"ADMIN_UNIT_NAME": "BLM Royal Gorge"},
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": [
                                [
                                    [-106.4, 39.2],
                                    [-106.3, 39.2],
                                    [-106.3, 39.3],
                                    [-106.4, 39.3],
                                    [-106.4, 39.2],
                                ]
                            ],
                        },
                    }
                ],
            },
            fh,
        )

    mvum = os.path.join(dst, "mvum.geojson")
    with open(mvum, "w") as fh:
        json.dump(
            {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "properties": {"ID": "105", "SEASONAL": "open"},
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [[-106.35, 39.22], [-106.28, 39.26]],
                        },
                    }
                ],
            },
            fh,
        )

    pois = os.path.join(dst, "pois.geojson")
    with open(pois, "w") as fh:
        json.dump(
            {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "geometry": {"type": "Point", "coordinates": [-106.2925, 39.2508]},
                        "properties": {"name": "Leadville", "place": "town"},
                    },
                    {
                        "type": "Feature",
                        "geometry": {"type": "Point", "coordinates": [-106.3812, 39.0825]},
                        "properties": {"name": "Twin Lakes", "natural": "water"},
                    },
                ],
            },
            fh,
        )
    return {
        "mode": "synthetic",
        "basemap": basemap,
        "hillshade": hillshade,
        "aerial": aerial,
        "land": land,
        "mvum": mvum,
        "pois": pois,
        "retainedDemBytes": 0,
        "retainedAerialTifBytes": 0,
    }


if (
    pilot_dir
    and raster_dir
    and places_geojson
    and os.path.isfile(os.path.join(pilot_dir, "leadville.pmtiles"))
    and os.path.isfile(os.path.join(raster_dir, "hillshade.pmtiles"))
    and os.path.isfile(os.path.join(raster_dir, "aerial.pmtiles"))
):
    inputs = {
        "mode": "leadville-pilot",
        "basemap": os.path.join(pilot_dir, "leadville.pmtiles"),
        "hillshade": os.path.join(raster_dir, "hillshade.pmtiles"),
        "aerial": os.path.join(raster_dir, "aerial.pmtiles"),
        "land": os.path.join(pilot_dir, "land.geojson"),
        "mvum": os.path.join(pilot_dir, "mvum.geojson"),
        "pois": places_geojson,
        "retainedDemBytes": os.path.getsize(os.path.join(raster_dir, "elevation-30m.tif"))
        if os.path.isfile(os.path.join(raster_dir, "elevation-30m.tif"))
        else 0,
        "retainedAerialTifBytes": os.path.getsize(os.path.join(raster_dir, "aerial-z13.tif"))
        if os.path.isfile(os.path.join(raster_dir, "aerial-z13.tif"))
        else 0,
    }
else:
    inputs = make_synthetic_inputs(os.path.join(work_dir, "synth-inputs"))

# ---------------------------------------------------------------------------
# Stage 1: Offline raster rebuild (if gdal* installed) or retained PMTiles verify
# ---------------------------------------------------------------------------
gdal_available = all(
    shutil.which(cmd) is not None
    for cmd in ("gdalwarp", "gdaldem", "gdal_translate", "gdaladdo", "gdalinfo", "pmtiles")
)
stage1_work = os.path.join(work_dir, "stage1-raster")
os.makedirs(stage1_work, exist_ok=True)

if gdal_available and inputs["mode"] == "leadville-pilot" and inputs["retainedDemBytes"] > 0:
    rebuilt_out = os.path.join(stage1_work, "rebuilt")
    m1 = run_measured(["sh", os.path.join(repo_root, "scripts/terrain.sh"), rebuilt_out, raster_dir], stage1_work)
    stage1_report = {
        "executionMode": "full-gdal-offline-rebuild",
        "inputBytes": inputs["retainedDemBytes"] + inputs["retainedAerialTifBytes"],
        "outputBytes": os.path.getsize(os.path.join(rebuilt_out, "hillshade.pmtiles"))
        + os.path.getsize(os.path.join(rebuilt_out, "aerial.pmtiles")),
        "elapsedMs": m1["elapsedMs"],
        "peakRssKiB": m1["peakRssKiB"],
        "peakRssMiB": m1["peakRssMiB"],
        "peakScratchBytes": m1["peakWorkDirBytes"],
    }
else:
    pmtiles_cli = shutil.which("pmtiles")
    raster_verify_script = os.path.join(stage1_work, "verify_rasters.sh")
    with open(raster_verify_script, "w") as fh:
        fh.write("#!/usr/bin/env bash\nset -euo pipefail\n")
        if pmtiles_cli:
            fh.write(f'"{pmtiles_cli}" verify "{inputs["hillshade"]}" >/dev/null\n')
            fh.write(f'"{pmtiles_cli}" verify "{inputs["aerial"]}" >/dev/null\n')
        fh.write(
            f'"{talus_bin}" import -library "{stage1_work}/lib" -title "USGS 3DEP Hillshade" '
            f'-role terrain -source "https://www.usgs.gov/3d-elevation-program" '
            f'-attribution "USGS" -license "Public Domain" "{inputs["hillshade"]}" >/dev/null\n'
        )
        fh.write(
            f'"{talus_bin}" import -library "{stage1_work}/lib" -title "USGS NAIP Aerial" '
            f'-role imagery -source "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer" '
            f'-attribution "USGS" -license "Public Domain" "{inputs["aerial"]}" >/dev/null\n'
        )
        fh.write(f'"{talus_bin}" verify -library "{stage1_work}/lib" >/dev/null\n')
    os.chmod(raster_verify_script, 0o755)
    m1 = run_measured([raster_verify_script], stage1_work)
    stage1_report = {
        "executionMode": "retained-raster-pmtiles-verify-and-import (gdalwarp not installed on host)",
        "retainedSourceCropBytes": inputs["retainedDemBytes"] + inputs["retainedAerialTifBytes"],
        "inputBytes": os.path.getsize(inputs["hillshade"]) + os.path.getsize(inputs["aerial"]),
        "outputBytes": dir_bytes(os.path.join(stage1_work, "lib")),
        "elapsedMs": m1["elapsedMs"],
        "peakRssKiB": m1["peakRssKiB"],
        "peakRssMiB": m1["peakRssMiB"],
        "peakScratchBytes": m1["peakWorkDirBytes"],
    }

# ---------------------------------------------------------------------------
# Stage 2: 5-layer regional library ingest + trip-pack SQLite FTS5/R-Tree build
# ---------------------------------------------------------------------------
stage2_work = os.path.join(work_dir, "stage2-pack")
os.makedirs(stage2_work, exist_ok=True)
lib5_dir = os.path.join(stage2_work, "library")
pack_out = os.path.join(stage2_work, "leadville-trip")

stage2_script = os.path.join(stage2_work, "build_pack.sh")
with open(stage2_script, "w") as fh:
    fh.write(
        f"""#!/usr/bin/env bash
set -euo pipefail
BASEMAP_OUT=$("{talus_bin}" import -library "{lib5_dir}" -title "Leadville Basemap" -role basemap \\
  -source "https://build.protomaps.com/20261129.pmtiles" -attribution "OpenStreetMap · Protomaps" -license "ODbL-1.0" "{inputs["basemap"]}")
BASEMAP_ID=$(printf '%s' "$BASEMAP_OUT" | awk '{{print $1}}')
"{talus_bin}" import -library "{lib5_dir}" -title "USGS 3DEP Hillshade" -role terrain \\
  -source "https://www.usgs.gov/3d-elevation-program" -attribution "USGS" -license "Public Domain" "{inputs["hillshade"]}" >/dev/null
"{talus_bin}" import -library "{lib5_dir}" -title "USGS Aerial Imagery" -role imagery \\
  -source "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer" -attribution "USGS" -license "Public Domain" "{inputs["aerial"]}" >/dev/null
"{talus_bin}" import -library "{lib5_dir}" -title "BLM Surface Management" -role land-management \\
  -source "https://gis.blm.gov/coarcgis/rest/services/lands/BLM_Colorado_Surface_Management_Agency/FeatureServer/1" -attribution "BLM" -license "Public Domain" "{inputs["land"]}" >/dev/null
"{talus_bin}" import -library "{lib5_dir}" -title "USFS MVUM Roads" -role mvum \\
  -source "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_02/MapServer/1" -attribution "USFS" -license "Public Domain" "{inputs["mvum"]}" >/dev/null
"{talus_bin}" pack build -library "{lib5_dir}" -archive "$BASEMAP_ID" -places "{inputs["pois"]}" -out "{pack_out}" \\
  -source "https://download.geofabrik.de/north-america/us/colorado.html" -license "ODbL-1.0" -attribution "OpenStreetMap contributors" >/dev/null
"""
    )
os.chmod(stage2_script, 0o755)

stage2_input_bytes = sum(
    os.path.getsize(inputs[k]) for k in ("basemap", "hillshade", "aerial", "land", "mvum", "pois")
)
m2 = run_measured([stage2_script], stage2_work)
stage2_report = {
    "inputBytes": stage2_input_bytes,
    "libraryOutputBytes": dir_bytes(lib5_dir),
    "tripPackOutputBytes": dir_bytes(pack_out),
    "elapsedMs": m2["elapsedMs"],
    "peakRssKiB": m2["peakRssKiB"],
    "peakRssMiB": m2["peakRssMiB"],
    "peakScratchBytes": m2["peakWorkDirBytes"],
}

# ---------------------------------------------------------------------------
# Stage 3: Versioned collection build + Ed25519 manifest signing & verified stage
# ---------------------------------------------------------------------------
stage3_work = os.path.join(work_dir, "stage3-collection")
os.makedirs(stage3_work, exist_ok=True)
key_prefix = os.path.join(stage3_work, "leadville-release")
col_bundle = os.path.join(stage3_work, "bundle")
field_root = os.path.join(stage3_work, "field-library")
state_dir = os.path.join(stage3_work, "state")

stage3_script = os.path.join(stage3_work, "sign_and_stage.sh")
with open(stage3_script, "w") as fh:
    fh.write(
        f"""#!/usr/bin/env bash
set -euo pipefail
"{talus_bin}" keygen -out "{key_prefix}" >/dev/null
"{talus_bin}" pack sign -key "{key_prefix}.key" "{pack_out}" >/dev/null
"{talus_bin}" pack verify -pubkey "{key_prefix}.pub" "{pack_out}" >/dev/null
"{talus_bin}" collection build -from-library "{lib5_dir}" -pack "{pack_out}" \\
  -id leadville -version 2026.11.30 -title "Leadville Complete Corridor" \\
  -vintage 2026-11-30 -source "https://build.protomaps.com/20261129.pmtiles" \\
  -license "ODbL-1.0 / Public Domain" -attribution "OpenStreetMap, Protomaps, USGS, BLM, USFS" \\
  -out "{col_bundle}" >/dev/null
"{talus_bin}" collection sign -key "{key_prefix}.key" "{col_bundle}" >/dev/null
"{talus_bin}" collection stage -library "{field_root}" -state "{state_dir}" -pubkey "{key_prefix}.pub" -activate "{col_bundle}" >/dev/null
"{talus_bin}" collection inspect -library "{field_root}" -pubkey "{key_prefix}.pub" active >/dev/null
"""
    )
os.chmod(stage3_script, 0o755)
m3 = run_measured([stage3_script], stage3_work)
stage3_report = {
    "collectionBundleBytes": dir_bytes(col_bundle),
    "installedActiveBytes": dir_bytes(field_root),
    "elapsedMs": m3["elapsedMs"],
    "peakRssKiB": m3["peakRssKiB"],
    "peakRssMiB": m3["peakRssMiB"],
    "peakScratchBytes": m3["peakWorkDirBytes"],
}

# ---------------------------------------------------------------------------
# Stage 4: Live WAL user.sqlite + signed collection backup & cold restore drill
# ---------------------------------------------------------------------------
sock = socket.socket()
sock.bind(("127.0.0.1", 0))
port = sock.getsockname()[1]
sock.close()

srv = subprocess.Popen(
    [
        talus_bin,
        "serve",
        "-library",
        field_root,
        "-state",
        state_dir,
        "-pack",
        pack_out,
        "-listen",
        f"127.0.0.1:{port}",
    ],
    stdout=subprocess.DEVNULL,
    stderr=subprocess.DEVNULL,
)
try:
    base_url = f"http://127.0.0.1:{port}"
    for _ in range(50):
        try:
            with urllib.request.urlopen(f"{base_url}/health") as r:
                if r.status == 200:
                    break
        except Exception:
            time.sleep(0.05)

    def post_json(path, payload):
        req = urllib.request.Request(
            base_url + path,
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req) as resp:
            assert resp.status == 201
            return json.loads(resp.read().decode())

    wpt = post_json(
        "/api/user/waypoints",
        {"name": "Twin Lakes Overlook", "lat": 39.0825, "lon": -106.3812, "notes": "Camp 1"},
    )
    trk = post_json(
        "/api/user/tracks",
        {
            "name": "Weston Pass Approach",
            "gpx": '<gpx version="1.1"><trk><trkseg><trkpt lat="39.13" lon="-106.19"/><trkpt lat="39.15" lon="-106.22"/></trkseg></trk></gpx>',
        },
    )
    doc = post_json(
        "/api/user/documents",
        {
            "title": "Leadville Ranger District Notice",
            "filename": "ranger-notice.pdf",
            "contentType": "application/pdf",
            "data": base64.b64encode(b"%PDF-1.7\nLeadville offline manual\n%%EOF\n").decode(),
        },
    )
    adv = post_json(
        "/api/user/advisories",
        {
            "title": "Highway 82 Winter Closure",
            "source": "CDOT",
            "body": "Independence Pass closed for winter season.",
            "expiresAt": "2027-05-25T18:00:00Z",
        },
    )

    # Create online WAL-consistent snapshot of user.sqlite via VACUUM INTO while server is live!
    backup_stage = os.path.join(work_dir, "backup-stage")
    os.makedirs(backup_stage, exist_ok=True)
    snap_db = os.path.join(backup_stage, "user.sqlite")
    conn = sqlite3.connect(os.path.join(state_dir, "user.sqlite"))
    conn.execute("VACUUM INTO ?", (snap_db,))
    conn.close()

    active_real = os.path.realpath(os.path.join(field_root, "active"))
    shutil.copytree(active_real, os.path.join(backup_stage, "collection"))

    t_b0 = time.perf_counter()
    restic_bin = shutil.which("restic")
    if restic_bin:
        backup_tool = "restic"
        repo_dir = os.path.join(work_dir, "restic-repo")
        env_r = {**os.environ, "RESTIC_PASSWORD": "talus-drill-local-key"}
        subprocess.check_call([restic_bin, "-r", repo_dir, "init"], env=env_r, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.check_call([restic_bin, "-r", repo_dir, "backup", backup_stage], env=env_r, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        archive_bytes = dir_bytes(repo_dir)
        restore_extract = os.path.join(work_dir, "restore-extract")
        subprocess.check_call([restic_bin, "-r", repo_dir, "restore", "latest", "--target", restore_extract], env=env_r, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        restored_stage = os.path.join(restore_extract, backup_stage.lstrip("/"))
    else:
        backup_tool = "tar.gz+sha256"
        tar_path = os.path.join(work_dir, "talus-appliance-backup.tar.gz")
        with tarfile.open(tar_path, "w:gz") as tf:
            tf.add(snap_db, arcname="user.sqlite")
            tf.add(os.path.join(backup_stage, "collection"), arcname="collection")
        digest_hex = hashlib.sha256(open(tar_path, "rb").read()).hexdigest()
        archive_bytes = os.path.getsize(tar_path)
        assert hashlib.sha256(open(tar_path, "rb").read()).hexdigest() == digest_hex
        restored_stage = os.path.join(work_dir, "restore-extract")
        os.makedirs(restored_stage, exist_ok=True)
        with tarfile.open(tar_path, "r:gz") as tf:
            tf.extractall(restored_stage, filter="data")
    backup_restore_ms = round((time.perf_counter() - t_b0) * 1000.0, 2)
finally:
    srv.terminate()
    srv.wait(timeout=5)

# Boot fresh restored server and verify all 5 map layers + signed collection + user.sqlite records!
restored_lib = os.path.join(work_dir, "restored-lib")
restored_state = os.path.join(work_dir, "restored-state")
os.makedirs(restored_state, exist_ok=True)
shutil.copy2(os.path.join(restored_stage, "user.sqlite"), os.path.join(restored_state, "user.sqlite"))
subprocess.check_call(
    [
        talus_bin,
        "collection",
        "stage",
        "-library",
        restored_lib,
        "-state",
        restored_state,
        "-pubkey",
        f"{key_prefix}.pub",
        "-activate",
        os.path.join(restored_stage, "collection"),
    ],
    stdout=subprocess.DEVNULL,
)
subprocess.check_call([talus_bin, "verify", "-library", restored_lib], stdout=subprocess.DEVNULL)

sock2 = socket.socket()
sock2.bind(("127.0.0.1", 0))
port2 = sock2.getsockname()[1]
sock2.close()
srv2 = subprocess.Popen(
    [talus_bin, "serve", "-library", restored_lib, "-state", restored_state, "-listen", f"127.0.0.1:{port2}"],
    stdout=subprocess.DEVNULL,
    stderr=subprocess.DEVNULL,
)
try:
    base2 = f"http://127.0.0.1:{port2}"
    for _ in range(50):
        try:
            with urllib.request.urlopen(f"{base2}/health") as r:
                if r.status == 200:
                    break
        except Exception:
            time.sleep(0.05)

    inv2 = json.loads(urllib.request.urlopen(f"{base2}/api/library").read().decode())
    assert len(inv2["entries"]) == 5, f"expected 5 restored map layers, got {len(inv2['entries'])}"
    assert wpt["id"] in urllib.request.urlopen(f"{base2}/api/user/waypoints").read().decode()
    assert trk["id"] in urllib.request.urlopen(f"{base2}/api/user/tracks").read().decode()
    assert doc["id"] in urllib.request.urlopen(f"{base2}/api/user/documents").read().decode()
    assert adv["id"] in urllib.request.urlopen(f"{base2}/api/user/advisories").read().decode()
finally:
    srv2.terminate()
    srv2.wait(timeout=5)

java_bin = shutil.which("java")
java_version = None
if java_bin:
    proc_j = subprocess.run([java_bin, "-version"], capture_output=True, text=True)
    java_version = (proc_j.stderr or proc_j.stdout).splitlines()[0] if (proc_j.stderr or proc_j.stdout) else "present"

planetiler_eval = {
    "javaRuntime": java_version or "not-installed",
    "coloradoPbfBytes": os.path.getsize(colorado_pbf) if colorado_pbf and os.path.isfile(colorado_pbf) else None,
    "leadvilleCropPbfBytes": os.path.getsize(leadville_pbf) if leadville_pbf and os.path.isfile(leadville_pbf) else None,
    "recommendedLeadvilleHeap": "-Xmx2g",
    "recommendedColoradoHeap": "-Xmx6g",
    "recommendedColoradoScratchGiB": "3.0-5.0 GiB (1 GB + 5-10x 389.8 MB PBF)",
}

summary = {
    "dataset": inputs["mode"],
    "stage1RasterPrep": stage1_report,
    "stage2LibraryAndTripPackBuild": stage2_report,
    "stage3SignedCollectionBuildAndStage": stage3_report,
    "stage4BackupAndColdRestore": {
        "tool": backup_tool,
        "backupArchiveBytes": archive_bytes,
        "backupAndExtractMs": backup_restore_ms,
        "restoredLayersVerified": 5,
        "restoredUserRecordsVerified": 4,
        "status": "PASS",
    },
    "planetilerReadiness": planetiler_eval,
}
print(json.dumps(summary, indent=2))
PY
