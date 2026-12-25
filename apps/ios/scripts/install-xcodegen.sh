#!/usr/bin/env bash
# Install a pinned XcodeGen release for CI and print its bin directory.
#
# Usage: apps/ios/scripts/install-xcodegen.sh <install-dir>
#
# To update, change both values from the xcodegen.zip asset at
# https://github.com/yonaskolb/XcodeGen/releases
set -euo pipefail

VERSION=2.49.1
SHA256=85a9fc411a8d0c1679093b9cd56f6cc4d6b360758eb8a0819cc730e10730f63b

dest="${1:?Usage: install-xcodegen.sh <install-dir>}"
mkdir -p "$dest"
archive="$dest/xcodegen.zip"
curl --fail --location --silent --show-error \
  --connect-timeout 20 --max-time 120 --retry 5 --retry-all-errors --retry-max-time 300 \
  --output "$archive" \
  "https://github.com/yonaskolb/XcodeGen/releases/download/${VERSION}/xcodegen.zip"
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$archive" | cut -d' ' -f1)"
else
  actual="$(shasum -a 256 "$archive" | cut -d' ' -f1)"
fi
if [ "$actual" != "$SHA256" ]; then
  echo "ERROR: xcodegen.zip checksum mismatch: expected $SHA256, got $actual" >&2
  exit 1
fi
unzip -q -o "$archive" -d "$dest"
rm -f "$archive"
printf '%s\n' "$dest/xcodegen/bin"
