#!/bin/sh
set -eu
url='https://pmtiles.io/protomaps(vector)ODbL_firenze.pmtiles'
checksum='7190f3d807a62f4f012b574007c96b809f6842f45a6b0c508639331fc68fd30a'
usage='Usage: scripts/demo.sh [local Florence PMTiles]'
case "${1:-}" in
  -h|--help)
    echo "$usage"
    exit 0
    ;;
esac
if [ "$#" -gt 1 ]; then
  echo "$usage" >&2
  exit 2
fi
if [ ! -x ./talus ]; then
  echo "Missing ./talus. Run this from the repository root after: bun run build" >&2
  exit 1
fi
if [ "$#" -eq 0 ]; then
  script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
  # shellcheck source=scripts/lib/tmpdir.sh
  . "$script_dir/lib/tmpdir.sh"
  tmp_base=$(talus_select_tmp_base 16384 0 "$(dirname "$script_dir")")
  archive=$(mktemp "$tmp_base/talus-demo.XXXXXX")
  trap 'rm -f "$archive"' EXIT
  trap 'exit 1' HUP INT TERM
  curl --fail --location --output "$archive" "$url"
else
  archive=$1
fi
./talus import -library "${TALUS_DATA:-./library}" \
  -title 'Florence, Italy' -source "$url" \
  -attribution '© OpenStreetMap contributors · Protomaps' \
  -license ODbL-1.0 -sha256 "$checksum" "$archive"
./talus verify -library "${TALUS_DATA:-./library}"
