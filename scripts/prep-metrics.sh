#!/bin/sh
# Measure a data preparation command inside a throwaway container.
#
# Usage: scripts/prep-metrics.sh <metrics.json> <scratch-dir> -- <command> [args...]
#
# Records wall time, bytes received on the container's network interface
# (payload plus TLS/HTTP overhead), peak anonymous memory of the container
# cgroup (process working set, excluding page cache), and peak bytes under
# <scratch-dir> sampled every 250 ms. Run it as the container entry command;
# it needs cgroup v2. networkRxBytes is null without /sys/class/net/eth0.
#
# Set TALUS_PREP_PROVENANCE to a dataset provenance.json to fold the measured
# runtime into that receipt, so one file records the static provenance and the
# measured wall time, received bytes, peak memory and peak scratch.
set -eu

if [ "$#" -lt 4 ] || [ "$3" != "--" ]; then
  echo "usage: $0 <metrics.json> <scratch-dir> -- <command> [args...]" >&2
  exit 2
fi
metrics=$1
scratch=$2
shift 3

cgroup=/sys/fs/cgroup
net=/sys/class/net/eth0/statistics/rx_bytes
if [ ! -r "$cgroup/memory.stat" ]; then
  echo "Cannot read $cgroup/memory.stat; run inside a cgroup v2 container" >&2
  exit 1
fi
# A container started with --network none has no eth0; report null received bytes.
if [ -r "$net" ]; then rx0=$(cat "$net"); else rx0=""; fi

samples=$(mktemp "$(dirname "$metrics")/.samples-XXXXXX")
trap 'rm -f -- "$samples"' EXIT
start=$(date +%s%N)

(
  while :; do
    anon=$(awk '$1 == "anon" { print $2 }' "$cgroup/memory.stat")
    disk=$(du -sb "$scratch" 2>/dev/null | awk '{ print $1 }')
    printf '%s %s\n' "${anon:-0}" "${disk:-0}" >> "$samples"
    sleep 0.25
  done
) &
sampler=$!

status=0
"$@" || status=$?
kill "$sampler" 2>/dev/null || true
wait "$sampler" 2>/dev/null || true

end=$(date +%s%N)
peak_anon=$(awk 'BEGIN { m = 0 } $1 > m { m = $1 } END { print m }' "$samples")
peak_disk=$(awk 'BEGIN { m = 0 } $2 > m { m = $2 } END { print m }' "$samples")

if [ -n "$rx0" ] && [ -r "$net" ]; then rx=$(( $(cat "$net") - rx0 )); else rx=null; fi
printf '{"exitStatus":%s,"wallMs":%s,"networkRxBytes":%s,"peakAnonMemoryBytes":%s,"peakScratchBytes":%s}\n' \
  "$status" "$(( (end - start) / 1000000 ))" "$rx" "$peak_anon" "$peak_disk" > "$metrics"

# Fold the measured runtime into the dataset receipt when the caller names one.
if [ -n "${TALUS_PREP_PROVENANCE:-}" ]; then
  script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
  # shellcheck source=scripts/lib/provenance-runtime.sh
  . "$script_dir/lib/provenance-runtime.sh"
  talus_merge_provenance_runtime "$TALUS_PREP_PROVENANCE" "$metrics"
fi

cat "$metrics"
exit "$status"
