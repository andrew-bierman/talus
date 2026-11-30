#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  echo "usage: $0 <prepared-raster-directory>" >&2
  exit 2
fi
inputs=$1
recipe=$(dirname "$0")/terrain.sh
# Use the dataset volume for scratch files as well as the test inputs.
scratch=$(mktemp -d "$(dirname "$inputs")/.terrain-test-XXXXXX")
trap 'rm -r -- "$scratch"' EXIT

"$recipe" "$scratch/rebuilt" "$inputs"
(
  cd "$scratch/rebuilt"
  sha256sum -c SHA256SUMS
)
cmp "$inputs/SHA256SUMS" "$scratch/rebuilt/SHA256SUMS"

if "$recipe" "$scratch/rebuilt" "$inputs"; then
  echo "An existing output directory was accepted" >&2
  exit 1
fi
cmp "$inputs/SHA256SUMS" "$scratch/rebuilt/SHA256SUMS"

mkdir "$scratch/invalid"
cp "$inputs/aerial-z13.tif" "$inputs/source.txt" "$inputs/dem-headers.txt" \
  "$inputs/imagery-service.json" "$scratch/invalid/"
cp "$inputs/aerial-z13.tif" "$scratch/invalid/elevation-30m.tif"
if "$recipe" "$scratch/rejected" "$scratch/invalid"; then
  echo "An RGB image was accepted as a Float32 elevation model" >&2
  exit 1
fi
test ! -e "$scratch/rejected"
test -z "$(find "$scratch" -mindepth 1 -maxdepth 1 -name '.terrain-*' -print -quit)"
