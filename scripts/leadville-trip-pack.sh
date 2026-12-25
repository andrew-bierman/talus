#!/usr/bin/env bash
# Build a bounded, real Leadville trip pack for native offline playback proofs.
#
# Usage:
#   scripts/leadville-trip-pack.sh [--self-test | out-dir]
#
# Fetches (kept for reuse under out-dir, default reference-data/pilot):
#   leadville.pmtiles       Protomaps OSM basemap extract of the Leadville bbox
#   leadville.pmtiles.stamp bbox and maxzoom of that extract
#   basemap-source.txt      The dated Protomaps build the extract came from
#   leadville-pois.geojson  Named OSM points inside the bbox
#   leadville-pois.stamp    bbox and tag filter of that point extract
#   places-source.txt       The OSM extract the points came from
# A file is reused only when its stamp matches. An explicit Protomaps URL or
# a different OSM extract URL fetches again. An unset Protomaps URL keeps the
# saved build.
# Rebuilds on every run with the given talus binary:
#   library/              Talus library holding the imported basemap
#   leadville-trip/       Trip pack (manifest.json, map.pmtiles, search.sqlite)
#
# This is the documented docs/trip-pack.md recipe without the BLM, MVUM and
# Wikivoyage layers, which the native trip pack does not carry.
#
# Environment:
#   TALUS_BIN            talus binary (default: ./talus)
#   PROTOMAPS_BUILD_URL  dated Protomaps build (default: newest listed build)
#   OSM_PBF_URL          OSM extract covering the bbox (default: Geofabrik Colorado)
#
# Requires: curl, python3, and for the fetch phase pmtiles and osmium.
set -euo pipefail

case "${1:-}" in
  -h|--help)
    echo "usage: $0 [--self-test | out-dir]"
    exit 0
    ;;
esac
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out=${1:-reference-data/pilot}
talus=${TALUS_BIN:-./talus}
bounds=-106.55,39.13,-106.14,39.40
maxzoom=14
place_tags=(n/amenity n/tourism n/leisure n/place n/shop n/natural n/information)
pbf_url=${OSM_PBF_URL:-https://download.geofabrik.de/north-america/us/colorado-latest.osm.pbf}

# --retry alone gives up on a failed connect (exit 7) or a dropped connection.
# Delays double from 1s, so 7 retries ride out about two minutes of outage, and
# no retry starts after 10 minutes.
curl_opts=(--fail --location --silent --show-error
  --connect-timeout 20 --speed-limit 50000 --speed-time 60
  --retry 7 --retry-all-errors --retry-max-time 600)

fetch() {
  curl "${curl_opts[@]}" "$@"
}

extract_matches() {
  local artifact="$1"
  local source_txt="$2"
  local stamp="$3"
  local expected="$4"
  local requested="${5:-}"
  local recorded have
  [ -s "$artifact" ] || return 1
  [ -s "$source_txt" ] || return 1
  [ -s "$stamp" ] || return 1
  recorded=$(tr -d '[:space:]' < "$source_txt")
  if [ -n "$requested" ] && [ "$requested" != "$recorded" ]; then
    return 1
  fi
  have=$(tr -d '\r' < "$stamp")
  [ "$have" = "$expected" ]
}

run_trip_pack_self_test() {
  local base root artifact source stamp expect other
  # A private directory: checkouts and worktrees can run this at the same time.
  # shellcheck source=scripts/lib/tmpdir.sh
  . "$script_dir/lib/tmpdir.sh"
  base="$(talus_select_tmp_base 1024 0 "$(dirname "$script_dir")")"
  root="$(mktemp -d "$base/talus-trip-pack-test.XXXXXX")"
  # shellcheck disable=SC2064
  trap "$(printf 'rm -rf -- %q' "$root")" EXIT
  artifact="$root/leadville.pmtiles"
  source="$root/basemap-source.txt"
  stamp="$root/leadville.pmtiles.stamp"
  printf 'pmtiles' > "$artifact"
  printf 'https://build.example/20261220.pmtiles\n' > "$source"
  printf 'bounds=%s\nmaxzoom=%s\n' "$bounds" "$maxzoom" > "$stamp"
  expect=$(printf 'bounds=%s\nmaxzoom=%s\n' "$bounds" "$maxzoom")
  extract_matches "$artifact" "$source" "$stamp" "$expect" "" \
    || { echo "leadville trip pack cache self-test failed: matching extract rejected" >&2; exit 1; }
  other=$(printf 'bounds=%s\nmaxzoom=%s\n' "-1,0,1,2" "$maxzoom")
  if extract_matches "$artifact" "$source" "$stamp" "$other" ""; then
    echo "leadville trip pack cache self-test failed: stale bounds accepted" >&2
    exit 1
  fi
  other=$(printf 'bounds=%s\nmaxzoom=%s\n' "$bounds" 12)
  if extract_matches "$artifact" "$source" "$stamp" "$other" ""; then
    echo "leadville trip pack cache self-test failed: stale maxzoom accepted" >&2
    exit 1
  fi
  rm -f "$stamp"
  if extract_matches "$artifact" "$source" "$stamp" "$expect" ""; then
    echo "leadville trip pack cache self-test failed: missing stamp accepted" >&2
    exit 1
  fi
  printf 'bounds=%s\nmaxzoom=%s\n' "$bounds" "$maxzoom" > "$stamp"
  : > "$artifact"
  if extract_matches "$artifact" "$source" "$stamp" "$expect" ""; then
    echo "leadville trip pack cache self-test failed: empty artifact accepted" >&2
    exit 1
  fi
  printf 'pmtiles' > "$artifact"
  if extract_matches "$artifact" "$source" "$stamp" "$expect" "https://build.example/other.pmtiles"; then
    echo "leadville trip pack cache self-test failed: different source url accepted" >&2
    exit 1
  fi
  extract_matches "$artifact" "$source" "$stamp" "$expect" "https://build.example/20261220.pmtiles" \
    || { echo "leadville trip pack cache self-test failed: matching source url rejected" >&2; exit 1; }
  printf 'points' > "$root/leadville-pois.geojson"
  printf 'https://download.example/colorado-latest.osm.pbf\n' > "$root/places-source.txt"
  expect=$(printf 'bounds=%s\nfilter=%s\n' "$bounds" "${place_tags[*]}")
  printf '%s\n' "$expect" > "$root/leadville-pois.stamp"
  extract_matches "$root/leadville-pois.geojson" "$root/places-source.txt" "$root/leadville-pois.stamp" "$expect" "https://download.example/colorado-latest.osm.pbf" \
    || { echo "leadville trip pack cache self-test failed: matching places extract rejected" >&2; exit 1; }
  if extract_matches "$root/leadville-pois.geojson" "$root/places-source.txt" "$root/leadville-pois.stamp" "$(printf 'bounds=%s\nfilter=%s\n' "-1,0,1,2" "${place_tags[*]}")" "https://download.example/colorado-latest.osm.pbf"; then
    echo "leadville trip pack cache self-test failed: stale place bounds accepted" >&2
    exit 1
  fi
  if extract_matches "$root/leadville-pois.geojson" "$root/places-source.txt" "$root/leadville-pois.stamp" "$(printf 'bounds=%s\nfilter=%s\n' "$bounds" "n/other")" "https://download.example/colorado-latest.osm.pbf"; then
    echo "leadville trip pack cache self-test failed: stale place filter accepted" >&2
    exit 1
  fi
  run_fetch_self_test "$root"
  echo "leadville trip pack cache and download self-test passed"
}

# Real curl against a local server that drops its first two connections.
run_fetch_self_test() {
  local root="$1"
  local server_pid port="" got
  python3 - "$root/port" <<'PY' &
import os, socket, sys
s = socket.socket()
s.bind(("127.0.0.1", 0))
s.listen()
s.settimeout(30)
with open(sys.argv[1] + ".part", "w") as f:
    f.write(str(s.getsockname()[1]))
os.rename(sys.argv[1] + ".part", sys.argv[1])
for n in range(3):
    c, _ = s.accept()
    c.recv(4096)
    if n == 2:
        c.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nextract")
    c.close()
PY
  server_pid=$!
  for _ in $(seq 1 100); do
    if [ -s "$root/port" ]; then
      port=$(cat "$root/port")
      break
    fi
    sleep 0.1
  done
  [ -n "$port" ] || { echo "leadville download self-test failed: local server did not start" >&2; exit 1; }
  if ! fetch --noproxy '*' --output "$root/download" "http://127.0.0.1:$port/" 2>/dev/null; then
    kill "$server_pid" 2>/dev/null || true
    echo "leadville download self-test failed: dropped connections were not retried" >&2
    exit 1
  fi
  wait "$server_pid"
  got=$(cat "$root/download")
  [ "$got" = "extract" ] || { echo "leadville download self-test failed: got '$got'" >&2; exit 1; }
  # The server is gone, so its port refuses connections (exit 7, as in CI).
  if fetch --noproxy '*' --retry 1 --output "$root/refused" "http://127.0.0.1:$port/" 2>/dev/null; then
    echo "leadville download self-test failed: refused connection reported success" >&2
    exit 1
  fi
}

if [ "${1:-}" = "--self-test" ]; then
  run_trip_pack_self_test
  exit 0
fi

require() {
  for tool in "$@"; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      echo "ERROR: required tool not found: $tool" >&2
      exit 1
    fi
  done
}
require curl python3 "$talus"

mkdir -p "$out"
stage=$(mktemp -d "$out/.leadville-trip-XXXXXX")
trap 'rm -r -- "$stage"' EXIT

basemap_stamp=$(printf 'bounds=%s\nmaxzoom=%s\n' "$bounds" "$maxzoom")
if ! extract_matches "$out/leadville.pmtiles" "$out/basemap-source.txt" "$out/leadville.pmtiles.stamp" "$basemap_stamp" "${PROTOMAPS_BUILD_URL:-}"; then
  require pmtiles
  build_url=${PROTOMAPS_BUILD_URL:-}
  if [ -z "$build_url" ]; then
    # To a file: a retry after a partial body would corrupt a pipe.
    fetch --max-time 60 --output "$stage/builds.json" https://build-metadata.protomaps.dev/builds.json
    key=$(python3 -c 'import json, sys; print(sorted(b["key"] for b in json.load(sys.stdin))[-1])' < "$stage/builds.json")
    build_url="https://build.protomaps.com/$key"
  fi
  echo "==> Extracting Leadville basemap from $build_url"
  attempt=1
  until timeout 900 pmtiles extract "$build_url" "$stage/leadville.pmtiles" --bbox="$bounds" --maxzoom="$maxzoom"; do
    if [ "$attempt" -ge 3 ]; then
      echo "ERROR: pmtiles extract failed $attempt times" >&2
      exit 1
    fi
    attempt=$((attempt + 1))
    rm -f "$stage/leadville.pmtiles"
    sleep 10
  done
  pmtiles verify "$stage/leadville.pmtiles"
  rm -f "$out/leadville.pmtiles.stamp"
  mv "$stage/leadville.pmtiles" "$out/leadville.pmtiles"
  printf '%s\n' "$build_url" > "$out/basemap-source.txt"
  printf 'bounds=%s\nmaxzoom=%s\n' "$bounds" "$maxzoom" > "$out/leadville.pmtiles.stamp"
fi

places_stamp=$(printf 'bounds=%s\nfilter=%s\n' "$bounds" "${place_tags[*]}")
if ! extract_matches "$out/leadville-pois.geojson" "$out/places-source.txt" "$out/leadville-pois.stamp" "$places_stamp" "$pbf_url"; then
  require osmium
  echo "==> Exporting named OSM points inside the bbox from $pbf_url"
  fetch --max-time 1200 --output "$stage/region.osm.pbf" "$pbf_url"
  osmium extract --bbox="$bounds" "$stage/region.osm.pbf" -o "$stage/leadville.osm.pbf"
  osmium tags-filter --omit-referenced "$stage/leadville.osm.pbf" \
    "${place_tags[@]}" \
    -o "$stage/pois.osm.pbf"
  osmium export --geometry-types=point "$stage/pois.osm.pbf" -o "$stage/pois.geojson"
  rm -f "$out/leadville-pois.stamp"
  mv "$stage/pois.geojson" "$out/leadville-pois.geojson"
  printf '%s\n' "$pbf_url" > "$out/places-source.txt"
  printf '%s\n' "$places_stamp" > "$out/leadville-pois.stamp"
fi

build_url=$(cat "$out/basemap-source.txt")
places_url=$(cat "$out/places-source.txt")

echo "==> Importing basemap and building the trip pack with $talus"
"$talus" import -library "$stage/library" -title 'Leadville, Colorado' \
  -source "$build_url" -attribution '© OpenStreetMap contributors · Protomaps' \
  -license ODbL-1.0 "$out/leadville.pmtiles"
archive=$(sha256sum "$out/leadville.pmtiles" | cut -d' ' -f1)
"$talus" pack build -library "$stage/library" -archive "$archive" \
  -places "$out/leadville-pois.geojson" -out "$stage/leadville-trip" \
  -source "$places_url" -license ODbL-1.0 -attribution '© OpenStreetMap contributors' >/dev/null
"$talus" pack verify "$stage/leadville-trip"

hits=$("$talus" pack find "$stage/leadville-trip" 'Leadville')
printf '%s\n' "$hits" | python3 -c '
import json, sys
hits = json.load(sys.stdin) or []
names = [h.get("name", "") for h in hits]
if not any("Leadville" in n for n in names):
    raise SystemExit(f"ERROR: Leadville search returned no Leadville hit: {names}")
print(f"==> Leadville search: {len(hits)} hits, first={names[0]!r}")
'

rm -rf "$out/library" "$out/leadville-trip"
mv "$stage/library" "$out/library"
mv "$stage/leadville-trip" "$out/leadville-trip"
echo "==> Trip pack ready at $out/leadville-trip"
