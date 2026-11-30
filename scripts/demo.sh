#!/bin/sh
set -eu
url='https://pmtiles.io/protomaps(vector)ODbL_firenze.pmtiles'
checksum='7190f3d807a62f4f012b574007c96b809f6842f45a6b0c508639331fc68fd30a'
if [ "$#" -gt 1 ]; then
  echo "Usage: scripts/demo.sh [local Florence PMTiles]" >&2
  exit 2
fi
if [ "$#" -eq 0 ]; then
  archive=$(mktemp)
  trap 'rm -f "$archive"' EXIT
  curl --fail --location --output "$archive" "$url"
else
  archive=$1
fi
./talus import -library "${TALUS_DATA:-${FIELDLIBRARY_DATA:-./library}}" \
  -title 'Florence, Italy' -source "$url" \
  -attribution '© OpenStreetMap contributors · Protomaps' \
  -license ODbL-1.0 -sha256 "$checksum" "$archive"
./talus verify -library "${TALUS_DATA:-${FIELDLIBRARY_DATA:-./library}}"
