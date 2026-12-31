#!/usr/bin/env bash
set -euo pipefail

# Canonical local verification suite for Talus (`bun run check`).
# Runs public-repo hygiene guards, Beads validation, Colorado search recipe
# tests, Go vet & race tests, Bun/Turborepo/Portless build & proxy smoke test,
# Docker Compose v5.8.1 config validation, iOS OpenAPI & pack contract parity,
# Android unit tests, and isolated WAN-blocked headless browser tests.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

GATES="repo-hygiene beads-hygiene bun-workspace search-recipes prep-provenance field-hardware go-suite docker-compose ios-contracts android-unit browser-headless"

usage() {
  echo "Usage: scripts/check-local.sh [--only <gate>]"
  echo "Gates: $GATES"
}

ONLY_GATE=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --only)
      ONLY_GATE="${2:-}"
      # An unknown gate would match nothing and report success.
      case " $GATES " in
        *" ${ONLY_GATE:-<missing>} "*) ;;
        *)
          echo "Unknown or missing gate for --only: '$ONLY_GATE'" >&2
          usage >&2
          exit 2
          ;;
      esac
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      exit 2
      ;;
  esac
done

should_run() {
  [ -z "$ONLY_GATE" ] || [ "$ONLY_GATE" = "$1" ]
}

# Prefer mise-installed Go 1.27.4 and Bun 1.4.5 when present on developer hosts.
if [ -x "$HOME/.local/share/mise/installs/go/1.27.4/bin/go" ]; then
  unset GOROOT
  export PATH="$HOME/.local/share/mise/installs/go/1.27.4/bin:$PATH"
fi
if [ -x "$HOME/.local/share/mise/installs/bun/1.4.5/bin/bun" ]; then
  export PATH="$HOME/.local/share/mise/installs/bun/1.4.5/bin:$PATH"
fi

# Ensure a writable short TMPDIR with >= 512 MiB free (short path avoids Linux 108-byte UNIX sun_path limit in Chrome/Gradle).
if [ -f "$REPO_ROOT/scripts/lib/tmpdir.sh" ]; then
  # shellcheck source=scripts/lib/tmpdir.sh
  . "$REPO_ROOT/scripts/lib/tmpdir.sh"
  TMP_CANDIDATE="$(talus_select_tmp_base 524288 52 "$REPO_ROOT")"
else
  TMP_CANDIDATE="${XDG_CACHE_HOME:-$HOME/.cache}"
  mkdir -p "$TMP_CANDIDATE"
fi
WORK_TMP="$(mktemp -d "$TMP_CANDIDATE/tc.XXXXXX")"
export TMPDIR="$WORK_TMP/t"
mkdir -p "$TMPDIR"

# Gates run in a subshell, so each gate stops the servers it started itself.
BG_PIDS=()
stop_gate_servers() {
  local pid
  for pid in "${BG_PIDS[@]:-}"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      # Waiting on a server that missed or ignores SIGTERM would hang the run.
      for _ in $(seq 1 30); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.1
      done
      kill -9 "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
}
cleanup() {
  rm -rf "$WORK_TMP"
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

SUMMARY_LINES=()
PASS_COUNT=0
SKIP_COUNT=0
FAIL_COUNT=0

record_result() {
  local status="$1"
  local gate="$2"
  local elapsed="$3"
  local detail="$4"
  SUMMARY_LINES+=("$(printf '%-6s  %-22s  %7s  %s' "$status" "$gate" "$elapsed" "$detail")")
  case "$status" in
    PASS) PASS_COUNT=$((PASS_COUNT + 1)) ;;
    SKIP) SKIP_COUNT=$((SKIP_COUNT + 1)) ;;
    FAIL) FAIL_COUNT=$((FAIL_COUNT + 1)) ;;
  esac
}

run_gate() {
  local gate="$1"
  local label="$2"
  shift 2
  if ! should_run "$gate"; then
    return 0
  fi
  printf '\n==> [%s] %s\n' "$gate" "$label"
  local skip_file="$WORK_TMP/skip-$gate"
  rm -f "$skip_file"
  local t0
  t0="$(python3 -c 'import time; print(time.perf_counter())')"
  local rc=0
  # `( ... ) || rc=$?` would switch off set -e inside the gate, and every
  # failure except the last command's would pass. Read the status separately.
  set +e
  (
    set -euo pipefail
    trap stop_gate_servers EXIT
    GATE_SKIP_FILE="$skip_file" "$@"
  )
  rc=$?
  set -e
  local elapsed
  elapsed="$(python3 -c "import time; print(f'{time.perf_counter() - $t0:.2f}s')")"
  if [ "$rc" -eq 0 ]; then
    record_result "PASS" "$gate" "$elapsed" "$label"
  elif [ "$rc" -eq 99 ]; then
    local reason="prerequisite unavailable"
    if [ -f "$skip_file" ]; then
      reason="$(cat "$skip_file")"
    fi
    record_result "SKIP" "$gate" "$elapsed" "$reason"
  else
    record_result "FAIL" "$gate" "$elapsed" "$label (exit $rc)"
  fi
}

skip_with() {
  if [ -n "${GATE_SKIP_FILE:-}" ]; then
    printf '%s' "$1" > "$GATE_SKIP_FILE"
  fi
  exit 99
}

gate_repo_hygiene() {
  # 1. Machine-specific user home path leaks in tracked files.
  local p_home="/""home/"
  local p_users="/""Users/"
  local leak_regex="(${p_home}[A-Za-z0-9._-]+|${p_users}[A-Za-z0-9._-]+)"
  local leaks
  leaks="$(git grep -nIE "$leak_regex" || true)"
  if [ -n "$leaks" ]; then
    echo "FAIL: Tracked files contain machine-specific home directory paths:" >&2
    echo "$leaks" >&2
    return 1
  fi

  # 2. Sole lockfile policy (bun.lock only; no npm/yarn/pnpm lockfiles).
  if [ ! -f "$REPO_ROOT/bun.lock" ]; then
    echo "FAIL: Missing root bun.lock" >&2
    return 1
  fi
  local bad_locks
  bad_locks="$(find "$REPO_ROOT" -maxdepth 4 \( -name package-lock.json -o -name yarn.lock -o -name pnpm-lock.yaml \) \
    -not -path "$REPO_ROOT/node_modules/*" -not -path "$REPO_ROOT/.local-tmp/*")"
  if [ -n "$bad_locks" ]; then
    echo "FAIL: Non-Bun lockfile(s) present:" >&2
    echo "$bad_locks" >&2
    return 1
  fi

  # 3. Strict zero-host-Docker-socket policy across Compose, Dockerfile, and runtime Go files.
  local sock_hits
  sock_hits="$(git grep -niE '(docker\.sock|/var/run/docker)' -- 'Dockerfile' 'compose*.yaml' '*.go' ':!*_test.go' || true)"
  if [ -n "$sock_hits" ]; then
    echo "FAIL: Host Docker socket reference detected in runtime/deployment files:" >&2
    echo "$sock_hits" >&2
    return 1
  fi

  # 4. Tracked file size, dataset/binary exclusion, & zero-handwritten-JS guard.
  python3 - <<'PY'
import os, re, subprocess, sys

raw = subprocess.check_output(["git", "ls-files", "-z"])
files = [f.decode("utf-8", "surrogateescape") for f in raw.split(b"\0") if f]
forbidden_ext = (".pmtiles", ".sqlite", ".sqlite3", ".zim", ".pbf", ".apk", ".aab", ".ipa")
js_ext = (".js", ".mjs", ".cjs")
allowed_compiled_js = re.compile(r"^(ui/app\.js|ui/sw\.js|ui/chunks/[^/]+\.js|ui/vendor/.+)$")
bad = []

for path in files:
    if not os.path.exists(path):
        continue
    lower = path.lower()
    if lower.endswith(forbidden_ext):
        bad.append(f"{path}: forbidden dataset/binary extension tracked in git")
        continue
    if lower.endswith(js_ext) and not allowed_compiled_js.match(path):
        bad.append(f"{path}: hand-written JS/MJS/CJS file tracked in git (use TypeScript .ts/.tsx)")
        continue
    size = os.path.getsize(path)
    limit = 4 * 1024 * 1024 if path.startswith(("docs/assets/", "docs/app-store/screenshots/")) else 512 * 1024
    if size > limit:
        bad.append(f"{path}: {size} bytes exceeds limit ({limit} bytes)")

if bad:
    for line in bad:
        print("FAIL:", line, file=sys.stderr)
    sys.exit(1)
print(f"Audited {len(files)} tracked files: zero path leaks, clean lockfiles, zero handwritten JS, zero docker.sock mounts, all sizes within limits.")
PY
}

gate_beads_hygiene() {
  if [ ! -f "$REPO_ROOT/.beads/issues.jsonl" ]; then
    echo "FAIL: Missing .beads/issues.jsonl" >&2
    return 1
  fi
  python3 - "$REPO_ROOT/.beads/issues.jsonl" <<'PY'
import json, sys

path = sys.argv[1]
seen = set()
count = 0
with open(path, "r", encoding="utf-8") as fh:
    for lineno, raw in enumerate(fh, 1):
        line = raw.strip()
        if not line:
            continue
        obj = json.loads(line)
        if not isinstance(obj, dict) or not obj.get("id") or not obj.get("title"):
            raise SystemExit(f"FAIL: {path}:{lineno} missing required id/title fields")
        if obj["id"] in seen:
            raise SystemExit(f"FAIL: {path}:{lineno} duplicate issue id {obj['id']}")
        seen.add(obj["id"])
        count += 1
if count == 0:
    raise SystemExit(f"FAIL: {path} contains zero issue records")
print(f"Validated {count} JSONL issue records in .beads/issues.jsonl.")
PY
}

ensure_web_assets() {
  if [ ! -f "$REPO_ROOT/ui/vendor/maplibre-gl.mjs" ] || [ ! -f "$REPO_ROOT/ui/vendor/glyphs/Noto Sans Regular/0-255.pbf" ]; then
    bun install --frozen-lockfile --ignore-scripts
    bun run assets
  fi
}

gate_bun_workspace() {
  bun install --frozen-lockfile --ignore-scripts
  bun run --cwd apps/web typecheck
  bun run --cwd apps/web test
  bun run build
  bun test packages/web-assets/glyphs.test.ts
  bun test ./scripts/visual-qa-web.test.ts
  bun run test:dev
  bash scripts/check-local.test.sh
  sh scripts/demo.test.sh
  bash scripts/prepare-region.test.sh
  bash scripts/prepare-region.sh --self-test
}

gate_search_recipes() {
  for tool in zstd jq go python3; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      skip_with "search recipe tests need $tool"
    fi
  done
  sh "$REPO_ROOT/scripts/photon-region.test.sh"
  sh "$REPO_ROOT/scripts/regional-search-baseline.test.sh"
}

gate_prep_provenance() {
  for tool in jq; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      skip_with "prep provenance tests need $tool"
    fi
  done
  sh "$REPO_ROOT/scripts/provenance-runtime.test.sh"
}

gate_field_hardware() {
  for tool in jq awk; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      skip_with "field hardware guard needs $tool"
    fi
  done
  sh "$REPO_ROOT/scripts/field-power-thermal.test.sh"
}

gate_go_suite() {
  ensure_web_assets
  go vet ./...
  go test -race ./...
}

gate_docker_compose() {
  local compose_cmd=()
  local local_plugin=""
  if local_plugin="$(find_shared_path ".local-tmp/toolchains/docker/cli-plugins/docker-compose")"; then
    compose_cmd=("$local_plugin")
  elif command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    compose_cmd=(docker compose)
  else
    skip_with "docker compose CLI plugin not installed on host"
  fi

  "${compose_cmd[@]}" version
  local stub="$WORK_TMP/compose-fixture"
  mkdir -p "$stub/library" "$stub/pilot/library" "$stub/pilot/zim" "$stub/pilot/routing" "$stub/pilot/leadville-trip"
  : > "$stub/pilot/leadville.pmtiles"

  TALUS_DATA="$stub/library" "${compose_cmd[@]}" -f compose.yaml config -q
  TALUS_PILOT_DATA="$stub/pilot" "${compose_cmd[@]}" -f compose.yaml -f compose.pilot.yaml config -q
  TALUS_DATA="$stub/library" TALUS_PACK_DATA="$stub/pilot/leadville-trip" "${compose_cmd[@]}" -f compose.yaml -f compose.pack.yaml config -q
  TALUS_PILOT_DATA="$stub/pilot" "${compose_cmd[@]}" -f compose.yaml -f compose.pilot.yaml --profile routing config -q
  echo "Validated compose.yaml, compose.pilot.yaml, compose.pack.yaml, and routing profile."
}

gate_ios_contracts() {
  ensure_web_assets
  local pack_args=()
  local pilot_pack=""
  if [ "${TALUS_CHECK_SYNTHETIC:-0}" != "1" ] && pilot_pack="$(find_shared_path "reference-data/pilot/leadville-trip")" && [ -f "$pilot_pack/manifest.json" ]; then
    pack_args=(--pack "$pilot_pack")
  fi
  bun apps/ios/scripts/verify-contracts.ts ${pack_args[@]+"${pack_args[@]}"}
  bash apps/ios/scripts/verify-offline-playback.sh --self-test
  bun test ./apps/ios/scripts/
}

gate_android_unit() {
  bash apps/android/scripts/verify-offline-playback.sh --self-test
  bash scripts/leadville-trip-pack.sh --self-test
  local sdk_dir="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
  if [ -z "$sdk_dir" ]; then
    sdk_dir="$(find_shared_path ".local-tmp/android/sdk" || true)"
  fi
  if [ -z "$sdk_dir" ] || [ ! -d "$sdk_dir" ]; then
    skip_with "ANDROID_HOME / Android SDK not installed"
  fi

  local java_home="${JAVA_HOME:-}"
  if [ -z "$java_home" ]; then
    java_home="$(find_shared_path ".local-tmp/android/jdk" || true)"
  fi
  local java_bin="java"
  if [ -n "$java_home" ] && [ -x "$java_home/bin/java" ]; then
    java_bin="$java_home/bin/java"
  elif ! command -v java >/dev/null 2>&1; then
    skip_with "JDK 21+ not installed"
  fi

  local java_major
  java_major="$("$java_bin" -version 2>&1 | awk -F '[\".]' '/version/ && !found {if ($2 == "1") print $3; else print $2; found=1}')"
  if [ -z "$java_major" ] || [ "$java_major" -lt 21 ]; then
    skip_with "JDK 21+ required (found Java ${java_major:-unknown})"
  fi

  local gradle_home="${GRADLE_USER_HOME:-}"
  if [ -z "$gradle_home" ]; then
    gradle_home="$(find_shared_path ".local-tmp/android/gradle-cache" || true)"
  fi
  local pilot_pack=""
  pilot_pack="$(find_shared_path "reference-data/pilot/leadville-trip" || true)"

  (
    cd "$REPO_ROOT/apps/android"
    export ANDROID_HOME="$sdk_dir"
    if [ -n "$java_home" ]; then
      export JAVA_HOME="$java_home"
      export PATH="$java_home/bin:$PATH"
    fi
    if [ -n "$gradle_home" ]; then
      export GRADLE_USER_HOME="$gradle_home"
    fi
    if [ -n "$pilot_pack" ] && [ -f "$pilot_pack/manifest.json" ]; then
      export TALUS_PILOT_PACK_DIR="$pilot_pack"
    fi
    export JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$TMPDIR -XX:+PerfDisableSharedMem"
    ./gradlew --no-daemon :app:testDebugUnitTest :app:testReleaseUnitTest
  )
}

gate_browser_headless() {
  local browser_bin=""
  for candidate in google-chrome-stable chromium chromium-browser google-chrome; do
    if command -v "$candidate" >/dev/null 2>&1; then
      browser_bin="$(command -v "$candidate")"
      break
    fi
  done
  if [ -z "$browser_bin" ]; then
    skip_with "Headless Chromium/Chrome binary not installed"
  fi

  ensure_web_assets
  local talus_bin="$WORK_TMP/talus-browser-bin"
  CGO_ENABLED=0 go build -trimpath -o "$talus_bin" .

  # Prepare Florence single-archive library (use existing verified archive unless TALUS_CHECK_SYNTHETIC=1, else synthesize fixture).
  local florence_lib=""
  if [ "${TALUS_CHECK_SYNTHETIC:-0}" != "1" ] && florence_lib="$(find_shared_path "library")" && [ -n "$(ls -A "$florence_lib" 2>/dev/null || true)" ]; then
    :
  else
    florence_lib="$WORK_TMP/florence-lib"
    python3 - "$WORK_TMP" "$talus_bin" "$florence_lib" <<'PY'
import gzip, json, os, struct, subprocess, sys
work, talus, out_lib = sys.argv[1:4]
meta = gzip.compress(json.dumps({"vector_layers": [{"id": "earth"}]}).encode())
# Spec-valid Mapbox Vector Tile v2 protobuf (Layer version=2, name="earth")
tile_data = b"\x1a\x09\x78\x02\x0a\x05earth"
# PMTiles v3 directory: 1 entry (tile_id=0, run_length=1, length=len(tile_data), offset=0)
raw_dir = bytes([1, 0, len(tile_data), 1, 0])
root_dir = gzip.compress(raw_dir)
header = bytearray(127)
header[:8] = b"PMTiles\x03"
meta_off = 127 + len(root_dir)
data_off = meta_off + len(meta)
struct.pack_into("<QQQQQQQQQQQ", header, 8,
    127, len(root_dir), meta_off, len(meta), 0, 0, data_off, len(tile_data), 1, 1, 1)
header[96] = 1   # clustered
header[97] = 2   # internal_compression = gzip
header[98] = 1   # tile_compression = none
header[99] = 1   # tile_type = MVT
header[100] = 0  # min_zoom
header[101] = 14 # max_zoom
struct.pack_into("<iiii", header, 102, 112400000, 437600000, 112600000, 437800000)
struct.pack_into("<Bii", header, 118, 12, 112500000, 437700000)
pm = os.path.join(work, "florence.pmtiles")
with open(pm, "wb") as f:
    f.write(header + root_dir + meta + tile_data)
subprocess.check_call([
    talus, "import", "-library", out_lib, "-title", "Florence Fixture",
    "-source", "https://example.org/florence.pmtiles",
    "-attribution", "OpenStreetMap", "-license", "ODbL-1.0", pm
], stdout=subprocess.DEVNULL)
PY
  fi

  # Prepare 5-layer Leadville field library + trip pack (use real pilot data unless TALUS_CHECK_SYNTHETIC=1, else synthesize).
  local field_lib=""
  local field_pack=""
  if [ "${TALUS_CHECK_SYNTHETIC:-0}" != "1" ] && \
     field_lib="$(find_shared_path ".local-tmp/pilot/field-library")" && \
     field_pack="$(find_shared_path "reference-data/pilot/leadville-trip")" && \
     [ -f "$field_pack/manifest.json" ]; then
    :
  else
    field_lib="$WORK_TMP/field-lib"
    field_pack="$WORK_TMP/field-pack"
    python3 - "$WORK_TMP" "$talus_bin" "$field_lib" "$field_pack" <<'PY'
import base64, gzip, json, os, struct, subprocess, sys
work, talus, out_lib, out_pack = sys.argv[1:5]

png_1x1 = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
mvt_tile = b"\x1a\x09\x78\x02\x0a\x05earth"

def write_pmtiles(path, tile_type, tile_bytes, meta_obj):
    meta = gzip.compress(json.dumps(meta_obj).encode())
    root_dir = gzip.compress(bytes([1, 0, len(tile_bytes), 1, 0]))
    header = bytearray(127)
    header[:8] = b"PMTiles\x03"
    meta_off = 127 + len(root_dir)
    data_off = meta_off + len(meta)
    struct.pack_into("<QQQQQQQQQQQ", header, 8,
        127, len(root_dir), meta_off, len(meta), 0, 0, data_off, len(tile_bytes), 1, 1, 1)
    header[96] = 1          # clustered
    header[97] = 2          # internal_compression = gzip
    header[98] = 1          # tile_compression = none
    header[99] = tile_type  # 1=MVT, 2=PNG, 3=JPEG
    header[100] = 0         # min_zoom
    header[101] = 13        # max_zoom
    struct.pack_into("<iiii", header, 102, -1065500000, 391300000, -1061400000, 394000000)
    struct.pack_into("<Bii", header, 118, 11, -1062925000, 392508000)
    with open(path, "wb") as f:
        f.write(header + root_dir + meta + tile_bytes)

basemap_pm = os.path.join(work, "leadville.pmtiles")
write_pmtiles(basemap_pm, 1, mvt_tile, {"vector_layers": [{"id": "earth"}]})
terrain_pm = os.path.join(work, "hillshade.pmtiles")
write_pmtiles(terrain_pm, 2, png_1x1, {"name": "USGS 3DEP Hillshade", "type": "overlay"})
imagery_pm = os.path.join(work, "ortho.pmtiles")
write_pmtiles(imagery_pm, 2, png_1x1, {"name": "USGS NAIP Aerial Orthoimagery", "type": "baselayer"})

for title, src, lic, attr, path in [
    ("Leadville Basemap", "https://build.protomaps.com/20261129.pmtiles", "ODbL-1.0", "OpenStreetMap", basemap_pm),
    ("USGS 3DEP Hillshade", "https://apps.nationalmap.gov/3dep", "Public Domain", "USGS", terrain_pm),
    ("USGS Aerial Imagery", "https://apps.nationalmap.gov/imagery", "Public Domain", "USGS", imagery_pm),
]:
    subprocess.check_call([
        talus, "import", "-library", out_lib, "-title", title,
        "-source", src, "-license", lic, "-attribution", attr, path
    ], stdout=subprocess.DEVNULL)

blm_path = os.path.join(work, "blm.geojson")
with open(blm_path, "w") as f:
    json.dump({"type": "FeatureCollection", "features": [{
        "type": "Feature", "properties": {"ADMIN_UNIT_NAME": "BLM Royal Gorge"},
        "geometry": {"type": "Polygon", "coordinates": [[[-106.4, 39.2], [-106.3, 39.2], [-106.3, 39.3], [-106.4, 39.3], [-106.4, 39.2]]]}
    }]}, f)
mvum_path = os.path.join(work, "mvum.geojson")
with open(mvum_path, "w") as f:
    json.dump({"type": "FeatureCollection", "features": [{
        "type": "Feature", "properties": {"ID": "105", "SEASONAL": "open"},
        "geometry": {"type": "LineString", "coordinates": [[-106.35, 39.22], [-106.28, 39.26]]}
    }]}, f)

subprocess.check_call([
    talus, "import", "-library", out_lib, "-title", "BLM Surface Management",
    "-source", "https://gis.blm.gov/arcgis", "-license", "Public Domain", "-attribution", "BLM", blm_path
], stdout=subprocess.DEVNULL)
subprocess.check_call([
    talus, "import", "-library", out_lib, "-title", "USFS MVUM Roads",
    "-source", "https://apps.fs.usda.gov/arcx", "-license", "Public Domain", "-attribution", "USFS", mvum_path
], stdout=subprocess.DEVNULL)

# Find basemap archive id for pack build
basemap_id = None
for d in os.listdir(out_lib):
    if len(d) == 64:
        m = json.load(open(os.path.join(out_lib, d, "manifest.json")))
        if m["title"] == "Leadville Basemap":
            basemap_id = d
            break

pts_path = os.path.join(work, "places.geojson")
with open(pts_path, "w") as f:
    json.dump({"type": "FeatureCollection", "features": [{
        "type": "Feature", "geometry": {"type": "Point", "coordinates": [-106.2925, 39.2508]},
        "properties": {"name": "Leadville", "place": "town"}
    }]}, f)

subprocess.check_call([
    talus, "pack", "build", "-library", out_lib, "-archive", basemap_id,
    "-places", pts_path, "-out", out_pack, "-source", "https://download.geofabrik.de/colorado",
    "-license", "ODbL-1.0", "-attribution", "OpenStreetMap contributors"
], stdout=subprocess.DEVNULL)
PY
  fi

  read -r PORT_FLORENCE PORT_FIELD PORT_CDP < <(python3 - <<'PY'
import socket
socks = []
for _ in range(3):
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    socks.append(s)
print(" ".join(str(s.getsockname()[1]) for s in socks))
for s in socks:
    s.close()
PY
)

  "$talus_bin" serve -library "$florence_lib" -state "$WORK_TMP/florence-state" -listen "127.0.0.1:$PORT_FLORENCE" >/dev/null 2>&1 &
  local pid_florence=$!
  BG_PIDS+=("$pid_florence")

  "$talus_bin" serve -library "$field_lib" -state "$WORK_TMP/field-state" -pack "$field_pack" -listen "127.0.0.1:$PORT_FIELD" >/dev/null 2>&1 &
  local pid_field=$!
  BG_PIDS+=("$pid_field")

  local chrome_profile="$WORK_TMP/cp"
  local chrome_xdg="$WORK_TMP/xdg"
  mkdir -p "$chrome_profile" "$chrome_xdg"
  XDG_CONFIG_HOME="$chrome_xdg" env -u DISPLAY -u WAYLAND_DISPLAY "$browser_bin" \
    --headless=new \
    --ozone-platform=headless \
    --use-gl=angle \
    --use-angle=swiftshader \
    --no-sandbox \
    --disable-dev-shm-usage \
    --no-first-run \
    --no-default-browser-check \
    --user-data-dir="$chrome_profile" \
    --remote-debugging-address=127.0.0.1 \
    --remote-debugging-port="$PORT_CDP" \
    --remote-allow-origins='*' \
    --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost" \
    about:blank >/dev/null 2>&1 &
  local pid_chrome=$!
  BG_PIDS+=("$pid_chrome")

  local ready=0
  for _ in $(seq 1 80); do
    if curl -fsS "http://127.0.0.1:$PORT_FLORENCE/health" >/dev/null 2>&1 && \
       curl -fsS "http://127.0.0.1:$PORT_FIELD/health" >/dev/null 2>&1 && \
       curl -fsS "http://127.0.0.1:$PORT_CDP/json/version" >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 0.1
  done
  if [ "$ready" -ne 1 ]; then
    kill "$pid_chrome" "$pid_field" "$pid_florence" 2>/dev/null || true
    echo "FAIL: Headless browser or local Talus servers failed readiness check" >&2
    return 1
  fi

  local test_rc=0
  env -u DISPLAY -u WAYLAND_DISPLAY \
    TALUS_BROWSER_TEST_URL="http://127.0.0.1:$PORT_FLORENCE/" \
    TALUS_FIELD_TEST_URL="http://127.0.0.1:$PORT_FIELD/" \
    TALUS_BROWSER_DEBUG_URL="http://127.0.0.1:$PORT_CDP" \
    bun test tests/integration/explorer.test.ts || test_rc=$?

  kill "$pid_chrome" "$pid_field" "$pid_florence" 2>/dev/null || true
  wait "$pid_chrome" "$pid_field" "$pid_florence" 2>/dev/null || true
  return "$test_rc"
}

run_gate "repo-hygiene"     "Public-readiness path, lockfile, size & docker.sock guard" gate_repo_hygiene
run_gate "beads-hygiene"    "Beads .beads/issues.jsonl schema & uniqueness check"       gate_beads_hygiene
run_gate "bun-workspace"    "Bun frozen install, Turborepo compile & Portless dev test" gate_bun_workspace
run_gate "search-recipes"   "Colorado Photon and FTS5 recipe guards"                    gate_search_recipes
run_gate "prep-provenance"   "Preparation provenance receipt runtime merge guard"             gate_prep_provenance
run_gate "field-hardware"    "Field rig power rail and thermal receipt guard"                   gate_field_hardware
run_gate "go-suite"         "Go vet and full race-detector test suite"                  gate_go_suite
run_gate "docker-compose"   "Docker Compose v5.8.1 config validation (all profiles)"    gate_docker_compose
run_gate "ios-contracts"    "iOS Swift 6 hygiene & OpenAPI / Leadville pack parity"     gate_ios_contracts
run_gate "android-unit"     "Android Gradle unit tests (debug and release)"             gate_android_unit
run_gate "browser-headless" "Isolated WAN-blocked headless browser explorer suite"      gate_browser_headless

printf '\n========================================================================\n'
printf 'Talus Local Verification Summary\n'
printf '========================================================================\n'
for line in "${SUMMARY_LINES[@]}"; do
  printf '%s\n' "$line"
done
printf '========================================================================\n'
printf 'Totals: %d PASS, %d SKIP, %d FAIL\n' "$PASS_COUNT" "$SKIP_COUNT" "$FAIL_COUNT"
printf '========================================================================\n'

if [ "$FAIL_COUNT" -gt 0 ]; then
  exit 1
fi
