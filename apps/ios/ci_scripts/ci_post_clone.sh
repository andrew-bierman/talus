#!/usr/bin/env bash
set -euo pipefail

# Xcode Cloud post-clone hook: generate TalusIOS.xcodeproj from apps/ios/project.yml
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IOS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$IOS_DIR"

if ! command -v xcodegen >/dev/null 2>&1; then
  XCODEGEN_BIN="$(bash scripts/install-xcodegen.sh "$HOME/.cache/xcodegen")"
  export PATH="$XCODEGEN_BIN:$PATH"
fi

xcodegen generate
