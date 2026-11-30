#!/usr/bin/env bash
set -euo pipefail

# Constrained-appliance & fault-injection baseline drill for Talus (FL-04).
# Exercises:
#   1. Resource-constrained serving (GOMAXPROCS=2, GOMEMLIMIT=128MiB + systemd
#      user cgroup MemoryMax=256M CPUQuota=200% when available) under concurrent
#      tile Range + SQLite FTS5/R-Tree search load.
#   2. Sudden power-cut (SIGKILL / kill -9) mid-stage & mid-serve recovery.
#   3. Surprise storage disconnect & live re-attach recovery (503 -> 200).
#   4. Storage write exhaustion (kernel EFBIG via ulimit -f + read-only staging)
#      leaving active collection intact and recording a failed job in jobs.json.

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

TMP_CANDIDATE="${TMPDIR:-/tmp}"
AVAIL_KIB="$(df -Pk "$TMP_CANDIDATE" 2>/dev/null | awk 'NR==2 {print $4}' || echo 0)"
if [ "${AVAIL_KIB:-0}" -lt 524288 ]; then
  TMP_CANDIDATE="$REPO_ROOT/.local-tmp/drill-tmp"
  mkdir -p "$TMP_CANDIDATE"
fi
WORK_DIR="$(mktemp -d "$TMP_CANDIDATE/talus-drill.XXXXXX")"
export TMPDIR="$WORK_DIR/tmp"
mkdir -p "$TMPDIR"

PIDS=()
cleanup() {
  for pid in "${PIDS[@]:-}"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill -9 "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  chmod -R u+rwX "$WORK_DIR" 2>/dev/null || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

MAIN_WT="$(git worktree list --porcelain 2>/dev/null | awk '/^worktree / && !found {out=$2; found=1} END {print out}')"
PILOT_DIR="${TALUS_PILOT_DATA:-}"
if [ -z "$PILOT_DIR" ]; then
  if [ -d "$REPO_ROOT/reference-data/pilot/library" ]; then
    PILOT_DIR="$REPO_ROOT/reference-data/pilot"
  elif [ -n "$MAIN_WT" ] && [ -d "$MAIN_WT/reference-data/pilot/library" ]; then
    PILOT_DIR="$MAIN_WT/reference-data/pilot"
  fi
fi

TALUS_BIN="$WORK_DIR/talus"
CGO_ENABLED=0 go build -trimpath -o "$TALUS_BIN" .

DATASET="leadville-pilot"
SRC_LIB=""
PACK_DIR=""
if [ -n "$PILOT_DIR" ] && [ -d "$PILOT_DIR/library" ] && [ -d "$PILOT_DIR/leadville-trip" ]; then
  SRC_LIB="$PILOT_DIR/library"
  PACK_DIR="$PILOT_DIR/leadville-trip"
else
  DATASET="synthetic"
  SRC_LIB="$WORK_DIR/synth-lib"
  PACK_DIR="$WORK_DIR/synth-pack"
  python3 - "$WORK_DIR" "$TALUS_BIN" "$SRC_LIB" "$PACK_DIR" <<'PY'
import json, os, struct, subprocess, sys
work, talus, lib, pack = sys.argv[1:5]
header = bytearray(524288)
header[:8] = b"PMTiles\x03"
struct.pack_into("<iiii", header, 102, -1065500000, 391300000, -1061400000, 394000000)
for i in range(127, len(header)):
    header[i] = (i * 31) & 0xff
pm = os.path.join(work, "synth.pmtiles")
with open(pm, "wb") as f:
    f.write(header)
subprocess.check_call([
    talus, "import", "-library", lib, "-title", "Synthetic Leadville",
    "-source", "https://example.org/synth.pmtiles",
    "-attribution", "OpenStreetMap", "-license", "ODbL-1.0", pm
], stdout=subprocess.DEVNULL)
arc_id = [d for d in os.listdir(lib) if len(d) == 64][0]
pts = os.path.join(work, "places.geojson")
with open(pts, "w") as f:
    json.dump({"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-106.2925, 39.2508]}, "properties": {"name": "Leadville", "place": "town"}}
    ]}, f)
subprocess.check_call([
    talus, "pack", "build", "-library", lib, "-archive", arc_id,
    "-places", pts, "-out", pack, "-source", "https://example.org/places",
    "-license", "ODbL-1.0", "-attribution", "OpenStreetMap"
], stdout=subprocess.DEVNULL)
PY
fi

BUNDLE_V1="$WORK_DIR/bundle-v1"
BUNDLE_V2="$WORK_DIR/bundle-v2"
"$TALUS_BIN" collection build \
  -from-library "$SRC_LIB" -pack "$PACK_DIR" \
  -id leadville -version 2026.11.01 -title "Leadville Drill v1" \
  -vintage 2026-11-01 -source "https://build.protomaps.com/20261129.pmtiles" \
  -license "ODbL-1.0" -attribution "OpenStreetMap, BLM, USFS" \
  -out "$BUNDLE_V1" >/dev/null

# Add a larger payload in v2 so mid-transfer SIGKILL and ulimit -f exhaustion hit active file writes.
V2_SRC_LIB="$WORK_DIR/v2-src-lib"
cp -a "$SRC_LIB" "$V2_SRC_LIB"
python3 - "$WORK_DIR" "$TALUS_BIN" "$V2_SRC_LIB" <<'PY'
import os, struct, subprocess, sys
work, talus, lib = sys.argv[1:4]
blob = bytearray(8 * 1024 * 1024)
blob[:8] = b"PMTiles\x03"
struct.pack_into("<iiii", blob, 102, -1065500000, 391300000, -1061000000, 394200000)
pm = os.path.join(work, "v2-extra.pmtiles")
with open(pm, "wb") as f:
    f.write(blob)
subprocess.check_call([
    talus, "import", "-library", lib, "-title", "Leadville Corridor Expanded",
    "-source", "https://example.org/expanded.pmtiles",
    "-attribution", "OpenStreetMap", "-license", "ODbL-1.0", pm
], stdout=subprocess.DEVNULL)
PY

"$TALUS_BIN" collection build \
  -from-library "$V2_SRC_LIB" -pack "$PACK_DIR" \
  -id leadville -version 2026.11.29 -title "Leadville Drill v2" \
  -vintage 2026-11-29 -source "https://build.protomaps.com/20261129.pmtiles" \
  -license "ODbL-1.0" -attribution "OpenStreetMap, BLM, USFS" \
  -out "$BUNDLE_V2" >/dev/null

FIELD_VOL="$WORK_DIR/usb-ssd"
MOUNT_LINK="$WORK_DIR/mountpoint"
STATE_DIR="$WORK_DIR/state"
mkdir -p "$FIELD_VOL" "$STATE_DIR"
ln -s "$FIELD_VOL" "$MOUNT_LINK"

"$TALUS_BIN" collection sync -library "$MOUNT_LINK" -state "$STATE_DIR" -activate "$BUNDLE_V1" >/dev/null

# -----------------------------------------------------------------------------
# Drill 1: Constrained low-power appliance profile under concurrent load
# -----------------------------------------------------------------------------
CGROUP_MODE="go-runtime-limits-only"
LAUNCH_PREFIX=()
if command -v systemd-run >/dev/null 2>&1 && systemd-run --user --scope -p MemoryMax=256M -p CPUQuota=200% true >/dev/null 2>&1; then
  CGROUP_MODE="systemd-cgroup-v2(MemoryMax=256M,CPUQuota=200%)+GOMAXPROCS=2,GOMEMLIMIT=128MiB"
  LAUNCH_PREFIX=(systemd-run --user --quiet --scope -p MemoryMax=256M -p CPUQuota=200%)
fi

PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
OPERATOR_TOKEN="drill-operator-secret"

GOMAXPROCS=2 GOMEMLIMIT=128MiB TALUS_OPERATOR_TOKEN="$OPERATOR_TOKEN" \
  "${LAUNCH_PREFIX[@]}" "$TALUS_BIN" serve \
  -library "$MOUNT_LINK" -state "$STATE_DIR" -pack "$PACK_DIR" -listen "127.0.0.1:$PORT" >/dev/null 2>&1 &
WRAPPER_PID=$!
PIDS+=("$WRAPPER_PID")

for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.05
done

# Locate actual talus child PID if wrapped by systemd-run.
SERVE_PID="$(pgrep -f "$TALUS_BIN serve -library $MOUNT_LINK" | head -n1 || echo "$WRAPPER_PID")"
COLD_RSS_KIB="$(awk '/^VmRSS:/ {print $2}' "/proc/$SERVE_PID/status")"

CONCURRENT_JSON="$(python3 - "$PORT" <<'PY'
import concurrent.futures, json, statistics, time, urllib.request, sys

port = sys.argv[1]
base = f"http://127.0.0.1:{port}"
with urllib.request.urlopen(f"{base}/api/library") as r:
    inv = json.loads(r.read().decode())
pm = next(e for e in inv["entries"] if e.get("format", "") == "")
arc_id = pm["id"]
end_byte = min(32767, pm["bytes"] - 1)

def pct(vals, p):
    s = sorted(vals)
    return round(s[min(len(s) - 1, int(round((p / 100.0) * (len(s) - 1))))], 3)

def do_tile(_):
    req = urllib.request.Request(f"{base}/archives/{arc_id}", headers={"Range": f"bytes=0-{end_byte}"})
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=5) as r:
        body = r.read()
        assert r.status == 206 and len(body) == end_byte + 1
    return (time.perf_counter() - t0) * 1000.0

def do_search(_):
    url = f"{base}/api/search?q=Leadville&bbox=-106.55,39.13,-106.14,39.40"
    t0 = time.perf_counter()
    with urllib.request.urlopen(url, timeout=5) as r:
        data = json.loads(r.read().decode())
        assert r.status == 200 and len(data.get("results", [])) > 0
    return (time.perf_counter() - t0) * 1000.0

with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
    tile_futs = [pool.submit(do_tile, i) for i in range(400)]
    search_futs = [pool.submit(do_search, i) for i in range(160)]
    tile_ms = [f.result() for f in tile_futs]
    search_ms = [f.result() for f in search_futs]

print(json.dumps({
    "workers": 8,
    "tileRangeRequests": len(tile_ms),
    "tileRangeMs": {"p50": pct(tile_ms, 50), "p95": pct(tile_ms, 95), "mean": round(statistics.mean(tile_ms), 3)},
    "searchRequests": len(search_ms),
    "searchApiMs": {"p50": pct(search_ms, 50), "p95": pct(search_ms, 95), "mean": round(statistics.mean(search_ms), 3)},
}))
PY
)"

WARM_RSS_KIB="$(awk '/^VmRSS:/ {print $2}' "/proc/$SERVE_PID/status")"

# -----------------------------------------------------------------------------
# Drill 2: Surprise storage disconnect & live re-attach recovery (503 -> 200)
# -----------------------------------------------------------------------------
rm "$MOUNT_LINK"
HTTP_WHILE_DETACHED="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/health")"
LIB_WHILE_DETACHED="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/library")"
OP_HEALTH_DETACHED="$(curl -fsS -H "Authorization: Bearer $OPERATOR_TOKEN" "http://127.0.0.1:$PORT/api/operator/services/health")"

if [ "$HTTP_WHILE_DETACHED" != "503" ] || [ "$LIB_WHILE_DETACHED" != "503" ]; then
  echo "FAIL: Expected 503 during storage disconnect, got /health=$HTTP_WHILE_DETACHED /api/library=$LIB_WHILE_DETACHED" >&2
  exit 1
fi
python3 -c 'import json, sys; d=json.loads(sys.argv[1]); assert d["status"]=="unavailable" and d["libraryReady"] is False' "$OP_HEALTH_DETACHED"

# Re-attach storage volume without restarting server -> must recover to 200 ready immediately.
ln -s "$FIELD_VOL" "$MOUNT_LINK"
HTTP_AFTER_REATTACH="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/health")"
if [ "$HTTP_AFTER_REATTACH" != "200" ]; then
  echo "FAIL: Expected immediate 200 recovery on storage re-attach, got $HTTP_AFTER_REATTACH" >&2
  exit 1
fi

# -----------------------------------------------------------------------------
# Drill 3: Storage write exhaustion mid-stage (ulimit -f EFBIG)
# -----------------------------------------------------------------------------
set +e
(
  ulimit -f 64 # Cap file writes to 64 KiB blocks so multi-MB archive copy fails mid-write with EFBIG
  exec "$TALUS_BIN" collection stage -library "$MOUNT_LINK" -state "$STATE_DIR" "$BUNDLE_V2"
) >/dev/null 2>&1
EXHAUST_RC=$?
set -e
if [ "$EXHAUST_RC" -eq 0 ]; then
  echo "FAIL: Expected collection stage to fail under file-size exhaustion" >&2
  exit 1
fi
"$TALUS_BIN" verify -library "$MOUNT_LINK" >/dev/null

# -----------------------------------------------------------------------------
# Drill 4: Sudden power-cut (SIGKILL) mid-stage & mid-serve + cold restart
# -----------------------------------------------------------------------------
"$TALUS_BIN" collection sync -library "$MOUNT_LINK" -state "$STATE_DIR" -method copy "$BUNDLE_V2" >/dev/null 2>&1 &
SYNC_PID=$!
sleep 0.01
disown "$SYNC_PID" "$WRAPPER_PID" 2>/dev/null || true
kill -9 "$SYNC_PID" 2>/dev/null || true
kill -9 "$SERVE_PID" "$WRAPPER_PID" 2>/dev/null || true
wait "$SYNC_PID" 2>/dev/null || true
wait "$WRAPPER_PID" 2>/dev/null || true

# Cold restart server after SIGKILL power-cut: v1 must remain active & verified, and v2 retry must resume cleanly.
PORT2="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
GOMAXPROCS=2 GOMEMLIMIT=128MiB TALUS_OPERATOR_TOKEN="$OPERATOR_TOKEN" \
  "$TALUS_BIN" serve -library "$MOUNT_LINK" -state "$STATE_DIR" -pack "$PACK_DIR" -listen "127.0.0.1:$PORT2" >/dev/null 2>&1 &
RESTART_PID=$!
PIDS+=("$RESTART_PID")

for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$PORT2/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.05
done

ACTIVE_AFTER_CRASH="$(curl -fsS "http://127.0.0.1:$PORT2/api/collections")"
python3 -c 'import json, sys; d=json.loads(sys.argv[1]); assert d["active"]["key"] == "leadville@2026.11.01", d' "$ACTIVE_AFTER_CRASH"
"$TALUS_BIN" verify -library "$MOUNT_LINK" >/dev/null

# Resume and activate v2 after recovery, then verify v2 serves cleanly.
"$TALUS_BIN" collection sync -library "$MOUNT_LINK" -state "$STATE_DIR" -method copy -activate "$BUNDLE_V2" >/dev/null
ACTIVE_AFTER_RESUME="$(curl -fsS "http://127.0.0.1:$PORT2/api/collections")"
python3 -c 'import json, sys; d=json.loads(sys.argv[1]); assert d["active"]["key"] == "leadville@2026.11.29", d' "$ACTIVE_AFTER_RESUME"

JOBS_PAYLOAD="$(curl -fsS -H "Authorization: Bearer $OPERATOR_TOKEN" "http://127.0.0.1:$PORT2/api/operator/jobs")"
kill "$RESTART_PID" 2>/dev/null || true

python3 - "$DATASET" "$CGROUP_MODE" "$COLD_RSS_KIB" "$WARM_RSS_KIB" "$CONCURRENT_JSON" "$JOBS_PAYLOAD" <<'PY'
import json, sys

dataset, cgroup_mode, cold_kib, warm_kib, conc_raw, jobs_raw = sys.argv[1:7]
conc = json.loads(conc_raw)
jobs = json.loads(jobs_raw)["jobs"]
statuses = [j["status"] for j in jobs]
assert "failed" in statuses and "succeeded" in statuses, f"expected failed and succeeded jobs in ledger: {statuses}"

report = {
    "dataset": dataset,
    "constraintProfile": cgroup_mode,
    "constrainedRSS": {
        "coldKiB": int(cold_kib),
        "coldMiB": round(int(cold_kib) / 1024.0, 2),
        "warmUnder8WorkersKiB": int(warm_kib),
        "warmUnder8WorkersMiB": round(int(warm_kib) / 1024.0, 2),
    },
    "concurrentLoad": conc,
    "faultDrills": {
        "storageDisconnect503AndLiveReattach200": "PASS",
        "writeExhaustionMidStageKeepsActiveIntact": "PASS",
        "sigkillMidSyncAndServeColdRestartRecovery": "PASS",
        "resumableSyncAfterSigkillPromotesV2": "PASS",
        "recordedJobsCount": len(jobs),
    },
}
print(json.dumps(report, indent=2))
PY
