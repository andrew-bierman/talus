#!/usr/bin/env bash
set -euo pipefail

# Reproducible local hardware & operational baseline for Talus (FL-04).
# Measures amd64/arm64 binary sizes, cold & warm resident memory (RSS),
# archive scan & cryptographic verify latency, HTTP Range tile read latency,
# SQLite FTS5 + R-Tree search latency, and staged collection disk overhead.
# Never writes artifacts into the tracked working tree.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# Align Go/Bun toolchain if mise installs Go 1.27.4 / Bun 1.4.5 locally.
if [ -x "$HOME/.local/share/mise/installs/go/1.27.4/bin/go" ]; then
  unset GOROOT
  export PATH="$HOME/.local/share/mise/installs/go/1.27.4/bin:$PATH"
fi
if [ -x "$HOME/.local/share/mise/installs/bun/1.4.5/bin/bun" ]; then
  export PATH="$HOME/.local/share/mise/installs/bun/1.4.5/bin:$PATH"
fi

if [ ! -f "$ROOT_DIR/ui/vendor/maplibre-gl.mjs" ]; then
  bun install --frozen-lockfile --ignore-scripts >/dev/null
  bun run assets >/dev/null
fi

DEFAULT_CACHE_TMP="${XDG_CACHE_HOME:-$HOME/.cache}"
BENCH_TMP_BASE="${TMPDIR:-$DEFAULT_CACHE_TMP}"
mkdir -p "$BENCH_TMP_BASE"
AVAIL_KIB="$(df -Pk "$BENCH_TMP_BASE" 2>/dev/null | awk 'NR==2 {print $4}' || echo 0)"
if [ "${AVAIL_KIB:-0}" -lt 524288 ]; then
  BENCH_TMP_BASE="$ROOT_DIR/.local-tmp"
  mkdir -p "$BENCH_TMP_BASE"
fi
WORK_DIR="$(mktemp -d "$BENCH_TMP_BASE/talus-bench.XXXXXX")"
export TMPDIR="$WORK_DIR/gotmp"
mkdir -p "$TMPDIR"
SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

# Locate real Leadville pilot data if present (in repo or main worktree), else synthesize a fixture.
PILOT_DIR="${TALUS_PILOT_DATA:-}"
if [ -z "$PILOT_DIR" ]; then
  if [ -d "$ROOT_DIR/reference-data/pilot/library" ]; then
    PILOT_DIR="$ROOT_DIR/reference-data/pilot"
  else
    MAIN_WT="$(git worktree list --porcelain 2>/dev/null | awk '/^worktree / && !found {out=$2; found=1} END {print out}')"
    if [ -n "$MAIN_WT" ] && [ -d "$MAIN_WT/reference-data/pilot/library" ]; then
      PILOT_DIR="$MAIN_WT/reference-data/pilot"
    fi
  fi
fi

BIN_AMD64="$WORK_DIR/talus-linux-amd64"
BIN_ARM64="$WORK_DIR/talus-linux-arm64"
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o "$BIN_AMD64" .
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -o "$BIN_ARM64" .

AMD64_BYTES="$(stat -c '%s' "$BIN_AMD64")"
ARM64_BYTES="$(stat -c '%s' "$BIN_ARM64")"

DATASET_MODE="leadville-pilot"
SRC_LIBRARY=""
PACK_DIR=""
SEARCH_QUERY="Leadville"

if [ -n "$PILOT_DIR" ] && [ -d "$PILOT_DIR/library" ]; then
  SRC_LIBRARY="$PILOT_DIR/library"
  if [ -d "$PILOT_DIR/leadville-trip" ]; then
    PACK_DIR="$PILOT_DIR/leadville-trip"
  fi
else
  DATASET_MODE="synthetic"
  SRC_LIBRARY="$WORK_DIR/synthetic-lib"
  PACK_DIR="$WORK_DIR/synthetic-pack"
  python3 - "$WORK_DIR" "$BIN_AMD64" "$SRC_LIBRARY" "$PACK_DIR" <<'PY'
import os, struct, subprocess, json, sys
work, talus, lib, pack = sys.argv[1:5]
header = bytearray(65536)
header[:8] = b"PMTiles\x03"
struct.pack_into("<iiii", header, 102, -1065500000, 391300000, -1061400000, 394000000)
for i in range(127, len(header)):
    header[i] = i & 0xff
pm_path = os.path.join(work, "synth.pmtiles")
with open(pm_path, "wb") as f:
    f.write(header)
subprocess.check_call([
    talus, "import", "-library", lib, "-title", "Synthetic Leadville",
    "-source", "https://example.org/synth.pmtiles",
    "-attribution", "OpenStreetMap", "-license", "ODbL-1.0", pm_path
], stdout=subprocess.DEVNULL)
entries = [d for d in os.listdir(lib) if len(d) == 64]
pts_path = os.path.join(work, "places.geojson")
with open(pts_path, "w") as f:
    json.dump({"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-106.2925, 39.2508]}, "properties": {"name": "Leadville", "place": "town"}}
    ]}, f)
subprocess.check_call([
    talus, "pack", "build", "-library", lib, "-archive", entries[0],
    "-places", pts_path, "-out", pack, "-source", "https://example.org/places",
    "-license", "ODbL-1.0", "-attribution", "OpenStreetMap"
], stdout=subprocess.DEVNULL)
PY
fi

# Build two versioned collection bundles (v1 and v2) to measure real staging & rollback overhead.
BUNDLE_V1="$WORK_DIR/bundle-v1"
BUNDLE_V2="$WORK_DIR/bundle-v2"
PACK_ARGS=()
if [ -n "$PACK_DIR" ]; then
  PACK_ARGS=(-pack "$PACK_DIR")
fi

"$BIN_AMD64" collection build \
  -from-library "$SRC_LIBRARY" "${PACK_ARGS[@]}" \
  -id leadville -version 2026.11.01 -title "Leadville v1" \
  -vintage 2026-11-01 -source "https://build.protomaps.com/20261129.pmtiles" \
  -license "ODbL-1.0 / CC-BY-4.0" -attribution "OpenStreetMap, Protomaps, BLM, USFS" \
  -out "$BUNDLE_V1" >/dev/null

# Mutate one metadata description in v2 so v2 is a distinct versioned collection of the same corridor.
"$BIN_AMD64" collection build \
  -from-library "$SRC_LIBRARY" "${PACK_ARGS[@]}" \
  -id leadville -version 2026.11.29 -title "Leadville v2" \
  -description "Updated corridor snapshot" \
  -vintage 2026-11-29 -source "https://build.protomaps.com/20261129.pmtiles" \
  -license "ODbL-1.0 / CC-BY-4.0" -attribution "OpenStreetMap, Protomaps, BLM, USFS" \
  -out "$BUNDLE_V2" >/dev/null

FIELD_LIB="$WORK_DIR/field-library"
STATE_DIR="$WORK_DIR/state"

"$BIN_AMD64" collection sync -library "$FIELD_LIB" -state "$STATE_DIR" -activate "$BUNDLE_V1" >/dev/null
BYTES_ACTIVE_ONLY="$(du -sb "$FIELD_LIB" | awk '{print $1}')"

"$BIN_AMD64" collection sync -library "$FIELD_LIB" -state "$STATE_DIR" "$BUNDLE_V2" >/dev/null
BYTES_PEAK_STAGED="$(du -sb "$FIELD_LIB" | awk '{print $1}')"

"$BIN_AMD64" collection activate -library "$FIELD_LIB" -state "$STATE_DIR" "leadville@2026.11.29" >/dev/null
BYTES_POST_ACTIVATE_WITH_ROLLBACK="$(du -sb "$FIELD_LIB" | awk '{print $1}')"

# Start Talus server on an ephemeral loopback port to measure RSS, /api/library scan, and HTTP Range reads.
PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
SERVE_ARGS=(serve -library "$FIELD_LIB" -state "$STATE_DIR" -listen "127.0.0.1:$PORT")
if [ -n "$PACK_DIR" ]; then
  SERVE_ARGS+=(-pack "$PACK_DIR")
fi

TALUS_OPERATOR_TOKEN="bench-operator-token" "$BIN_AMD64" "${SERVE_ARGS[@]}" >/dev/null 2>&1 &
SERVER_PID="$!"

for _ in $(seq 1 50); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.05
done

COLD_RSS_KIB="$(awk '/^VmRSS:/ {print $2}' "/proc/$SERVER_PID/status")"

# Measure cryptographic verify CLI latency, /api/library scan latency, HTTP Range read latency, and CLI search latency via Python high-res timer.
METRICS_JSON="$(python3 - "$BIN_AMD64" "$FIELD_LIB" "$PACK_DIR" "$PORT" "$SEARCH_QUERY" <<'PY'
import json, statistics, subprocess, time, urllib.request, sys

talus, field_lib, pack_dir, port, query = sys.argv[1:6]
base = f"http://127.0.0.1:{port}"

with urllib.request.urlopen(f"{base}/api/library") as resp:
    inv = json.loads(resp.read().decode())

pmtiles_entry = next(e for e in inv["entries"] if e.get("format", "") == "")
arc_id = pmtiles_entry["id"]
arc_bytes = pmtiles_entry["bytes"]
range_end = min(16383, arc_bytes - 1)
tile_start = min(16384, max(0, arc_bytes - 4096))
tile_end = min(tile_start + 32767, arc_bytes - 1)

def pct(vals, p):
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, int(round((p / 100.0) * (len(s) - 1)))))
    return round(s[idx], 3)

# 1. Verify latency (10 runs)
verify_ms = []
for _ in range(10):
    t0 = time.perf_counter()
    subprocess.check_call([talus, "verify", "-library", field_lib], stdout=subprocess.DEVNULL)
    verify_ms.append((time.perf_counter() - t0) * 1000.0)

# 2. /api/library scan latency (100 runs)
scan_ms = []
for _ in range(100):
    t0 = time.perf_counter()
    with urllib.request.urlopen(f"{base}/api/library") as r:
        _ = r.read()
    scan_ms.append((time.perf_counter() - t0) * 1000.0)

# 3. PMTiles header HTTP Range read (200 runs) + tile payload Range read (200 runs)
header_range_ms = []
for _ in range(200):
    req = urllib.request.Request(f"{base}/archives/{arc_id}", headers={"Range": f"bytes=0-{range_end}"})
    t0 = time.perf_counter()
    with urllib.request.urlopen(req) as r:
        data = r.read()
        assert r.status == 206 and len(data) == (range_end + 1)
    header_range_ms.append((time.perf_counter() - t0) * 1000.0)

tile_range_ms = []
for _ in range(200):
    req = urllib.request.Request(f"{base}/archives/{arc_id}", headers={"Range": f"bytes={tile_start}-{tile_end}"})
    t0 = time.perf_counter()
    with urllib.request.urlopen(req) as r:
        data = r.read()
        assert r.status == 206 and len(data) == (tile_end - tile_start + 1)
    tile_range_ms.append((time.perf_counter() - t0) * 1000.0)

# 4. Cold CLI SQLite FTS5 + R-Tree search latency (20 runs)
cli_search_ms = []
if pack_dir:
    for _ in range(20):
        t0 = time.perf_counter()
        subprocess.check_call(
            [talus, "pack", "find", "-bbox", "-106.55,39.13,-106.14,39.40", pack_dir, query],
            stdout=subprocess.DEVNULL,
        )
        cli_search_ms.append((time.perf_counter() - t0) * 1000.0)

print(json.dumps({
    "archiveCount": len(inv["entries"]),
    "basemapBytes": arc_bytes,
    "verifyMs": {"p50": pct(verify_ms, 50), "p95": pct(verify_ms, 95), "mean": round(statistics.mean(verify_ms), 3)},
    "libraryScanMs": {"p50": pct(scan_ms, 50), "p95": pct(scan_ms, 95), "mean": round(statistics.mean(scan_ms), 3)},
    "pmtilesHeaderRangeMs": {"p50": pct(header_range_ms, 50), "p95": pct(header_range_ms, 95), "mean": round(statistics.mean(header_range_ms), 3)},
    "pmtilesTileRangeMs": {"p50": pct(tile_range_ms, 50), "p95": pct(tile_range_ms, 95), "mean": round(statistics.mean(tile_range_ms), 3)},
    "cliSearchMs": {"p50": pct(cli_search_ms, 50), "p95": pct(cli_search_ms, 95), "mean": round(statistics.mean(cli_search_ms), 3)} if cli_search_ms else None,
}))
PY
)"

WARM_RSS_KIB="$(awk '/^VmRSS:/ {print $2}' "/proc/$SERVER_PID/status")"

# Run in-process Go benchmark for SQLite FTS5 + R-Tree search latency.
SEARCH_DB=""
if [ -n "$PACK_DIR" ] && [ -f "$PACK_DIR/search.sqlite" ]; then
  SEARCH_DB="$PACK_DIR/search.sqlite"
fi
GO_BENCH_LINE="$(TALUS_BENCH_SEARCH_DB="$SEARCH_DB" TALUS_BENCH_SEARCH_QUERY="$SEARCH_QUERY" \
  go test -run='^$' -bench='^BenchmarkLeadvillePackSearch$' -benchmem -benchtime=200x ./internal/server | awk '/^BenchmarkLeadvillePackSearch/ && !found {out=$0; found=1} END {print out}')"

CPU_MODEL="$(awk -F': ' '/^model name/ && !found {out=$2; found=1} END {print out}' /proc/cpuinfo || uname -p)"
MEM_TOTAL_GIB="$(awk '/^MemTotal:/ {printf "%.1f", $2 / 1048576}' /proc/meminfo)"
KERNEL_VER="$(uname -sr)"
ARCH="$(uname -m)"
GO_VER="$(go version | awk '{print $3}')"

python3 - "$DATASET_MODE" "$ARCH" "$CPU_MODEL" "$MEM_TOTAL_GIB" "$KERNEL_VER" "$GO_VER" \
  "$AMD64_BYTES" "$ARM64_BYTES" "$COLD_RSS_KIB" "$WARM_RSS_KIB" \
  "$BYTES_ACTIVE_ONLY" "$BYTES_PEAK_STAGED" "$BYTES_POST_ACTIVATE_WITH_ROLLBACK" \
  "$GO_BENCH_LINE" "$METRICS_JSON" <<'PY'
import json, sys

(
    dataset, arch, cpu, mem_gib, kernel, go_ver,
    amd64_b, arm64_b, cold_rss, warm_rss,
    disk_active, disk_peak, disk_rollback,
    go_bench, metrics_raw
) = sys.argv[1:16]

metrics = json.loads(metrics_raw)
active_i = int(disk_active)
peak_i = int(disk_peak)
rollback_i = int(disk_rollback)

summary = {
    "dataset": dataset,
    "host": {
        "arch": arch,
        "cpu": cpu,
        "memoryGiB": float(mem_gib),
        "kernel": kernel,
        "goVersion": go_ver,
    },
    "binaryBytes": {
        "linuxAmd64": int(amd64_b),
        "linuxAmd64MiB": round(int(amd64_b) / (1024 * 1024), 2),
        "linuxArm64": int(arm64_b),
        "linuxArm64MiB": round(int(arm64_b) / (1024 * 1024), 2),
    },
    "serverRSS": {
        "coldKiB": int(cold_rss),
        "coldMiB": round(int(cold_rss) / 1024.0, 2),
        "warmKiB": int(warm_rss),
        "warmMiB": round(int(warm_rss) / 1024.0, 2),
    },
    "latency": metrics,
    "inProcessSearchBenchmark": go_bench,
    "collectionDiskBytes": {
        "activeOnly": active_i,
        "peakDuringStaging": peak_i,
        "peakStagingMultiplier": round(peak_i / active_i, 2) if active_i else 0,
        "activePlusRollbackRetained": rollback_i,
        "retainedMultiplier": round(rollback_i / active_i, 2) if active_i else 0,
    },
}
print(json.dumps(summary, indent=2))
PY
