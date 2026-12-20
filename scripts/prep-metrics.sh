#!/bin/sh
# Measure a data preparation command inside a throwaway container.
#
# Usage: scripts/prep-metrics.sh <metrics.json> <scratch-dir> -- <command> [args...]
#
# Records wall time, bytes received on the container's network interface
# (payload plus TLS/HTTP overhead), peak anonymous memory of the container
# cgroup (process working set, excluding page cache), and peak bytes under
# <scratch-dir> sampled every 250 ms. Run it as the container entry command;
# it needs cgroup v2 and /sys/class/net/eth0.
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
for f in "$cgroup/memory.stat" "$net"; do
  if [ ! -r "$f" ]; then
    echo "Cannot read $f; run inside a cgroup v2 container with a network interface" >&2
    exit 1
  fi
done

samples=$(mktemp "$(dirname "$metrics")/.samples-XXXXXX")
trap 'rm -f -- "$samples"' EXIT
rx0=$(cat "$net")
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
rx1=$(cat "$net")
peak_anon=$(awk 'BEGIN { m = 0 } $1 > m { m = $1 } END { print m }' "$samples")
peak_disk=$(awk 'BEGIN { m = 0 } $2 > m { m = $2 } END { print m }' "$samples")

printf '{"exitStatus":%s,"wallMs":%s,"networkRxBytes":%s,"peakAnonMemoryBytes":%s,"peakScratchBytes":%s}\n' \
  "$status" "$(( (end - start) / 1000000 ))" "$(( rx1 - rx0 ))" "$peak_anon" "$peak_disk" > "$metrics"
cat "$metrics"
exit "$status"
