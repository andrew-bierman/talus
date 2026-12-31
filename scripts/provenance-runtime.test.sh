#!/bin/sh
# Offline checks for the preparation provenance runtime merge.
#
# Verifies that measured runtime (wall time, bytes received, peak memory, peak
# scratch) is folded into a dataset provenance receipt without disturbing the
# static fields, that an uncounted network interface stays null rather than
# becoming zero, and that a missing receipt or metrics file is a no-op.
set -eu

script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
repo_root=$(dirname "$script_dir")
# shellcheck source=scripts/lib/tmpdir.sh
. "$script_dir/lib/tmpdir.sh"
tmp_base=$(talus_select_tmp_base 524288 52 "$repo_root")
export TMPDIR="$tmp_base"
scratch=$(mktemp -d "$tmp_base/.provenance-test-XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

# shellcheck source=scripts/lib/provenance-runtime.sh
. "$script_dir/lib/provenance-runtime.sh"

cat > "$scratch/provenance.json" <<'JSON'
{"schemaVersion":1,"dataset":"leadville-terrain","vintage":{"demLastModified":"Tue, 03 Dec 2024 00:00:00 GMT"},"artifacts":{"map.pmtiles":{"bytes":10,"sha256":"aa"}}}
JSON
cat > "$scratch/metrics.json" <<'JSON'
{"exitStatus":0,"wallMs":86100,"networkRxBytes":11751988,"peakAnonMemoryBytes":56446195,"peakScratchBytes":36167680}
JSON

talus_merge_provenance_runtime "$scratch/provenance.json" "$scratch/metrics.json"

jq -e '.dataset == "leadville-terrain"
  and .vintage.demLastModified == "Tue, 03 Dec 2024 00:00:00 GMT"
  and .artifacts["map.pmtiles"].bytes == 10
  and .runtime.wallMs == 86100
  and .runtime.networkRxBytes == 11751988
  and .runtime.peakAnonMemoryBytes == 56446195
  and .runtime.peakScratchBytes == 36167680
  and .runtime.exitStatus == 0' "$scratch/provenance.json" >/dev/null

# An uncounted network interface reports null and must stay null, not become 0.
cat > "$scratch/metrics-null.json" <<'JSON'
{"exitStatus":0,"wallMs":10,"networkRxBytes":null,"peakAnonMemoryBytes":1,"peakScratchBytes":2}
JSON
talus_merge_provenance_runtime "$scratch/provenance.json" "$scratch/metrics-null.json"
jq -e '.runtime.networkRxBytes == null' "$scratch/provenance.json" >/dev/null

# Missing inputs are a no-op, not a failure.
before=$(cat "$scratch/provenance.json")
talus_merge_provenance_runtime "$scratch/missing.json" "$scratch/metrics.json"
talus_merge_provenance_runtime "$scratch/provenance.json" "$scratch/missing-metrics.json"
[ "$before" = "$(cat "$scratch/provenance.json")" ]

echo "provenance-runtime.test.sh: provenance runtime merge checks passed"
