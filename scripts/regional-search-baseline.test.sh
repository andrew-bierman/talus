#!/bin/sh
# Offline checks for scripts/regional-search-baseline.sh.
# Keeps one named node in each Osmium class, drops a highway node, an empty
# name, and a way, refuses a truncated archive, and refuses a failing pack find.
set -eu

script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
recipe=$script_dir/regional-search-baseline.sh
repo_root=$(dirname "$script_dir")
# shellcheck source=scripts/lib/tmpdir.sh
. "$script_dir/lib/tmpdir.sh"
tmp_base=$(talus_select_tmp_base 65536 52 "$repo_root")
scratch=$(mktemp -d "$tmp_base/.baseline-test-XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

talus=${TALUS_BIN:-$scratch/talus}
if [ ! -x "$talus" ]; then
  (cd "$repo_root" && GOMAXPROCS="${GOMAXPROCS:-4}" go build -o "$talus" .)
fi

node() { # key value name lon lat
  printf '{"object_type":"N","osm_key":"%s","osm_value":"%s","name":{"name":"%s"},"centroid":[%s,%s]}' \
    "$1" "$2" "$3" "$4" "$5"
}

{
  printf '%s\n' '{"type":"NominatimDumpFile","content":{"version":"0.1.0"}}'
  printf '%s\n' '{"type":"CountryInfo","content":[]}'
  printf '%s' '{"type":"Place","content":['
  node place town Leadville -106.2925 39.2508
  printf ','
  node amenity fuel "Fuel Stop" -106.2 39.2
  printf ','
  node tourism viewpoint "Scenic View" -106.3 39.3
  printf ','
  node leisure park "City Park" -106.1 39.1
  printf ','
  node shop convenience "General Store" -106.4 39.4
  printf ','
  node natural peak "Elbert Peak" -106.5 39.1
  printf ','
  node information guidepost "Trail Sign" -106.15 39.22
  printf ','
  node highway primary "Main Street" -106.25 39.24
  printf ','
  node place town "" -106.28 39.26
  printf ','
  printf '%s' '{"object_type":"W","osm_key":"place","osm_value":"town","name":{"name":"Dropped Way"},"centroid":[-106.2,39.2]}'
  printf ']}\n'
} > "$scratch/subset.jsonl"
zstd -q -c "$scratch/subset.jsonl" > "$scratch/subset.jsonl.zst"

# Complete first frame, then a cut second frame. The first frame is a valid
# subset, so ignoring zstd's status still builds a pack and exits 0.
zstd -q -c "$scratch/subset.jsonl" > "$scratch/frame1.zst"
printf '%s\n' '{"type":"Place","content":[{"object_type":"N","osm_key":"place","osm_value":"town","name":{"name":"Tail"},"centroid":[-106.2,39.2]}]}' \
  | zstd -q > "$scratch/frame2.zst"
frame1_bytes=$(wc -c < "$scratch/frame1.zst" | tr -d ' ')
frame2_bytes=$(wc -c < "$scratch/frame2.zst" | tr -d ' ')
# A one-line second frame can be smaller than the cut. Repeat it so 60% lands mid-frame.
i=0
: > "$scratch/frame2.jsonl"
while [ "$i" -lt 40 ]; do
  printf '%s\n' '{"type":"Place","content":[{"object_type":"N","osm_key":"place","osm_value":"town","name":{"name":"Tail"},"centroid":[-106.2,39.2]}]}' >> "$scratch/frame2.jsonl"
  i=$((i + 1))
done
zstd -q -c "$scratch/frame2.jsonl" > "$scratch/frame2.zst"
frame2_bytes=$(wc -c < "$scratch/frame2.zst" | tr -d ' ')
dd if="$scratch/frame1.zst" of="$scratch/trunc.zst" bs="$frame1_bytes" count=1 status=none
dd if="$scratch/frame2.zst" bs=1 count=$((frame2_bytes * 60 / 100)) status=none >> "$scratch/trunc.zst"
if "$recipe" "$scratch/trunc.zst" "$talus" "$scratch/trunc-out"; then
  echo "A truncated archive was accepted" >&2
  exit 1
fi
test ! -e "$scratch/trunc-out"

"$recipe" "$scratch/subset.jsonl.zst" "$talus" "$scratch/out"
places=$(jq -r '.places' "$scratch/out/baseline.json")
if [ "$places" != "7" ]; then
  echo "baseline kept $places places, want 7" >&2
  exit 1
fi
for name in Leadville "Fuel Stop" "Scenic View" "City Park" "General Store" "Elbert Peak" "Trail Sign"; do
  hit=$("$talus" pack find "$scratch/out/pack" "$name" | jq -r '.[0].name // "<none>"')
  if [ "$hit" != "$name" ]; then
    echo "probe '$name' top hit '$hit'" >&2
    exit 1
  fi
done
for name in "Main Street" "Dropped Way"; do
  hit=$("$talus" pack find "$scratch/out/pack" "$name" | jq -r '.[0].name // "<none>"')
  if [ "$hit" != "<none>" ]; then
    echo "probe '$name' kept '$hit'" >&2
    exit 1
  fi
done
leadville=$(awk -F '\t' '$1 == "Leadville" { print $4 }' "$scratch/out/queries.tsv")
if [ "$leadville" != "Leadville" ]; then
  echo "Leadville probe top hit '$leadville', want Leadville" >&2
  exit 1
fi

cat > "$scratch/fail-find" <<'EOF'
#!/bin/sh
if [ "$1" = pack ] && [ "$2" = find ]; then
  echo "pack find forced failure" >&2
  exit 7
fi
exec "$REAL_TALUS" "$@"
EOF
chmod +x "$scratch/fail-find"
if REAL_TALUS="$talus" "$recipe" "$scratch/subset.jsonl.zst" "$scratch/fail-find" "$scratch/find-fail"; then
  echo "A failing pack find was recorded as a result" >&2
  exit 1
fi
test ! -e "$scratch/find-fail"

mkdir -p "$scratch/bin-mv"
cat > "$scratch/bin-mv/mv" <<'EOF'
#!/bin/sh
if [ "$1" = "-T" ] && [ "$2" = "--no-clobber" ] && [ -d "$3" ] && [ -f "$3/baseline.json" ]; then
  mkdir -p "$4"
fi
exec /usr/bin/mv "$@"
EOF
chmod +x "$scratch/bin-mv/mv"
if PATH="$scratch/bin-mv:$PATH" "$recipe" "$scratch/subset.jsonl.zst" "$talus" "$scratch/clobber-out"; then
  echo "Publishing over an output that appeared at the end was accepted" >&2
  exit 1
fi
test ! -e "$scratch/clobber-out/baseline.json"
test -z "$(find "$scratch" -mindepth 1 -maxdepth 1 -name '.baseline-*' -print -quit)"

echo "regional-search-baseline filter test passed"
