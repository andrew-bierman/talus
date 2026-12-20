#!/bin/sh
# Regional Photon search trial for the Colorado pilot.
#
# Usage: scripts/photon-region.sh <photon-dump.jsonl.zst> <photon.jar> <output-directory>
#
# Filters a Photon country JSON dump to places inside Colorado, imports them
# into an embedded Photon database, serves it on loopback, and records the
# filtered document count, database size and results for the pilot probes.
# Run it under scripts/prep-metrics.sh in a JRE container to capture wall time,
# peak memory and peak scratch (pass the output's parent as the scratch dir).
# Nothing here reaches the network.
#
# Environment:
#   PHOTON_HEAP         JVM heap for import and serve (default 2g)
#   PHOTON_PORT         loopback port (default 2322)
#   PHOTON_FILTER_ONLY  set to 1 to write only <output>/colorado.jsonl and stop;
#                       used by scripts/photon-region.test.sh
set -eu

if [ "$#" -ne 3 ]; then
  echo "usage: $0 <photon-dump.jsonl.zst> <photon.jar> <output-directory>" >&2
  exit 2
fi
dump=$1
jar=$2
output=$3
if [ -e "$output" ]; then
  echo "Photon output already exists: $output" >&2
  exit 1
fi
filter_only=${PHOTON_FILTER_ONLY:-0}
tools="zstd awk"
[ "$filter_only" = 1 ] || tools="$tools java curl"
for tool in $tools; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing required tool on PATH: $tool" >&2
    exit 1
  fi
done

# Colorado is almost exactly this rectangle, so the centroid decides. A place
# that names another state in its address is dropped; one with no state (many
# natural features) is kept.
west=-109.0603 south=36.9924 east=-102.0415 north=41.0034
heap=${PHOTON_HEAP:-2g}
port=${PHOTON_PORT:-2322}
min_places=${PHOTON_MIN_PLACES:-1000}

mkdir -p "$(dirname "$output")"
stage=$(mktemp -d "$(dirname "$output")/.photon-XXXXXX")
server=""
cleanup() {
  if [ -n "$server" ]; then kill "$server" 2>/dev/null || true; fi
  rm -rf -- "$stage"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# The first two lines (dump header, country names) are kept verbatim; Photon
# requires them. Dump lines may carry a leading space.
zstd -dc "$dump" | awk -v w="$west" -v s="$south" -v e="$east" -v n="$north" '
  NR <= 2 { print; next }
  {
    i = index($0, "\"centroid\":[")
    if (i == 0) next
    split(substr($0, i + 12), c, /[],]/)
    if (c[1] + 0 < w || c[1] + 0 > e || c[2] + 0 < s || c[2] + 0 > n) next
    j = index($0, "\"state\":\"")
    if (j > 0 && substr($0, j + 9, 9) != "Colorado\"") next
    print
  }' > "$stage/colorado.jsonl"
places=$(( $(wc -l < "$stage/colorado.jsonl") - 2 ))
if [ "$places" -lt "$min_places" ]; then
  echo "Only $places Colorado places found (minimum $min_places); is this the USA dump?" >&2
  exit 1
fi
filtered_bytes=$(wc -c < "$stage/colorado.jsonl")

if [ "$filter_only" = 1 ]; then
  mv -T --no-clobber "$stage/colorado.jsonl" "$stage/colorado.keep"
  mkdir "$output"
  mv "$stage/colorado.keep" "$output/colorado.jsonl"
  exit 0
fi

# Keep the small compressed subset so baselines can reuse it without
# rescanning the country dump.
zstd -q -3 -c "$stage/colorado.jsonl" > "$stage/colorado.jsonl.zst"

mkdir "$stage/jtmp"
import_start=$(date +%s%N)
if ! java -Xmx"$heap" -Djava.io.tmpdir="$stage/jtmp" -jar "$jar" import \
  -j 2 -import-file "$stage/colorado.jsonl" -data-dir "$stage" -languages en \
  > "$stage/import.log" 2>&1; then
  echo "Photon import failed:" >&2
  tail -n 40 "$stage/import.log" >&2
  exit 1
fi
import_ms=$(( ($(date +%s%N) - import_start) / 1000000 ))
rm "$stage/colorado.jsonl"
db_bytes=$(du -sb "$stage/photon_data" | awk '{ print $1 }')

java -Xmx"$heap" -Djava.io.tmpdir="$stage/jtmp" -jar "$jar" serve \
  -data-dir "$stage" -listen-ip 127.0.0.1 -listen-port "$port" -default-language en \
  > "$stage/serve.log" 2>&1 &
server=$!
ready=0
for _ in $(seq 1 180); do
  if curl -fsS "http://127.0.0.1:$port/status" >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  echo "Photon did not become ready" >&2
  tail -n 40 "$stage/serve.log" >&2
  exit 1
fi

# Pilot probes, biased toward Leadville so local results rank first. Each probe
# runs once cold and five more times warm; the table records the cold time, the
# warm median and the names of the top three hits.
millis() { echo $(( ($(date +%s%N) - $1) / 1000000 )); }
printf 'query\tcold_ms\twarm_median_ms\ttop_hit\ttop3\n' > "$stage/queries.tsv"
for q in Leadville 'Mount Elbert' 'Turquoise Lake' 'Mineral Belt Trail' 'Independence Pass' \
  'Tennessee Pass' 'Twin Lakes' 'Harrison Avenue' 'Leadvile' 'Ouray'; do
  enc=$(printf '%s' "$q" | sed 's/ /%20/g')
  url="http://127.0.0.1:$port/api?q=$enc&lat=39.2508&lon=-106.2925&limit=3"
  start=$(date +%s%N)
  body=$(curl -fsS "$url")
  cold=$(millis "$start")
  warm=""
  for _ in 1 2 3 4 5; do
    start=$(date +%s%N)
    curl -fsS "$url" > /dev/null
    warm="$warm $(millis "$start")"
  done
  median=$(printf '%s\n' $warm | sort -n | sed -n 3p)
  names=$(printf '%s' "$body" | grep -o '"name":"[^"]*"' | cut -d'"' -f4 | paste -sd'|' -)
  first=${names%%|*}
  printf '%s\t%s\t%s\t%s\t%s\n' "$q" "$cold" "$median" "${first:-<none>}" "${names:-<none>}" >> "$stage/queries.tsv"
done
kill "$server"
wait "$server" 2>/dev/null || true
server=""

printf '{"places":%s,"filteredBytes":%s,"importMs":%s,"databaseBytes":%s,"heap":"%s"}\n' \
  "$places" "$filtered_bytes" "$import_ms" "$db_bytes" "$heap" > "$stage/photon-trial.json"
rm -rf "$stage/jtmp"
cat "$stage/photon-trial.json"
cat "$stage/queries.tsv"
mv -T --no-clobber "$stage" "$output"
trap - EXIT
