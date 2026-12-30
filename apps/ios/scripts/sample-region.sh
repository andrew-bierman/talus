#!/usr/bin/env bash
# Put a trip pack into apps/ios/SampleRegion, which the app ships as its sample region.
#
# Usage:
#   sample-region.sh [pack-dir]   copy a built trip pack (default: build Leadville, then copy it)
#
# Building needs a talus binary (TALUS_BIN, default ./talus), curl, python3, pmtiles and osmium;
# see scripts/leadville-trip-pack.sh.
set -euo pipefail

case "${1:-}" in
  -h|--help)
    echo "usage: $0 [pack-dir]"
    exit 0
    ;;
esac

ios_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
root="$(cd "$ios_dir/../.." && pwd)"
pack=${1:-}
if [ -z "$pack" ]; then
  (cd "$root" && bash scripts/leadville-trip-pack.sh reference-data/pilot)
  pack="$root/reference-data/pilot/leadville-trip"
fi

for name in manifest.json map.pmtiles search.sqlite; do
  if [ ! -s "$pack/$name" ]; then
    echo "ERROR: $pack/$name is missing or empty." >&2
    exit 1
  fi
done
for name in manifest.json map.pmtiles search.sqlite; do
  cp "$pack/$name" "$ios_dir/SampleRegion/$name"
done
echo "==> Sample region ready in $ios_dir/SampleRegion"
