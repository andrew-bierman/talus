#!/bin/sh
# Xcode build phase of TalusMac. MapLibre's macOS XCFramework (7.0.0) ships a flat framework, which
# macOS does not allow: a Release build and App Store validation refuse it. Rewrite the embedded copy
# into the versioned layout and sign it again.
set -eu

framework="$TARGET_BUILD_DIR/$FRAMEWORKS_FOLDER_PATH/MapLibre.framework"
# Builds without MapLibre, or a copy that is already versioned, need nothing.
[ -f "$framework/Info.plist" ] && [ ! -L "$framework/Info.plist" ] || exit 0

rm -rf "$framework/Versions" "$framework/Resources"
mkdir -p "$framework/Versions/A/Resources"
for item in "$framework"/*; do
  case "${item##*/}" in
    Versions) ;;
    MapLibre) [ -L "$item" ] && rm "$item" || mv "$item" "$framework/Versions/A/" ;;
    *) mv "$item" "$framework/Versions/A/Resources/" ;;
  esac
done
ln -s A "$framework/Versions/Current"
ln -s Versions/Current/MapLibre "$framework/MapLibre"
ln -s Versions/Current/Resources "$framework/Resources"

if [ "${CODE_SIGNING_ALLOWED:-YES}" = YES ] && [ -n "${EXPANDED_CODE_SIGN_IDENTITY:-}" ]; then
  codesign --force --sign "$EXPANDED_CODE_SIGN_IDENTITY" --timestamp=none "$framework"
fi
