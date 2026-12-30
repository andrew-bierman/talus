#!/usr/bin/env bash
# Captures the Apple Watch App Store screenshots (416x496) into
# docs/app-store/screenshots/watch from a Debug simulator build of TalusWatch,
# using the app's UI-test fixtures in place of a paired iPhone. Boots a
# temporary Series 11 46mm simulator headlessly and deletes it on exit.
#
# Usage: capture-watch-screenshots.sh [path/to/TalusWatch.app]
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
APP="${1:-${XDG_CACHE_HOME:-$HOME/.cache}/asc-screenshots/talus/DerivedData/Build/Products/Debug-watchsimulator/TalusWatch.app}"
OUT="docs/app-store/screenshots/watch"
BUNDLE_ID="com.biermancollective.talus.app.watchkitapp"
[[ -d "$APP" ]] || { echo "ERROR: $APP is missing; run app_store_screenshots.sh first." >&2; exit 1; }

UDID="$(xcrun simctl create "Talus Watch Screenshots" com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Series-11-46mm)"
trap 'xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true; xcrun simctl delete "$UDID"' EXIT
xcrun simctl boot "$UDID"
xcrun simctl bootstatus "$UDID" -b >/dev/null
xcrun simctl install "$UDID" "$APP"
mkdir -p "$OUT"

# Foundation encodes dates as seconds since 2001-01-01.
NOW=$(($(date +%s) - 978307200))
WAYPOINTS='[{"id":"spring","name":"Creek Camp","category":"camp","latitude":39.2620,"longitude":-106.2925},{"id":"saddle","name":"Ridge Saddle","category":"pass","latitude":39.2508,"longitude":-106.2600,"elevationMeters":3105},{"id":"water","name":"Snowmelt Spring","category":"water","latitude":39.2800,"longitude":-106.3100}]'

shot() {
  local name="$1" recording="$2" location="$3"
  xcrun simctl terminate "$UDID" "$BUNDLE_ID" >/dev/null 2>&1 || true
  SIMCTL_CHILD_TALUS_WATCH_UI_TEST="$(uuidgen)" \
  SIMCTL_CHILD_TALUS_WATCH_UI_TEST_SNAPSHOT="{\"schemaVersion\":1,\"generatedAt\":$NOW,\"activePackTitle\":\"Leadville, Colorado\",\"units\":\"metric\",\"waypoints\":$WAYPOINTS,\"totalWaypointCount\":3$recording}" \
  SIMCTL_CHILD_TALUS_WATCH_UI_TEST_LOCATION="$location" \
  SIMCTL_CHILD_TALUS_WATCH_UI_TEST_REPLIES='{}' \
    xcrun simctl launch "$UDID" "$BUNDLE_ID" >/dev/null
  sleep "${SETTLE_SECONDS:-12}"
  xcrun simctl io "$UDID" screenshot --type=png "$OUT/$name" >/dev/null
  # simctl writes an alpha channel, which App Store Connect refuses.
  sips -s format jpeg -s formatOptions best "$OUT/$name" --out "$OUT/$name.jpg" >/dev/null
  sips -s format png "$OUT/$name.jpg" --out "$OUT/$name" >/dev/null
  rm -f "$OUT/$name.jpg"
}

shot 01-waypoints.png "" "39.2508,-106.2925"
shot 02-recording.png ",\"recording\":{\"name\":\"Ridge Approach\",\"startedAt\":$((NOW - 1830)),\"distanceMeters\":2710,\"pointCount\":214}" "39.2508,-106.2925"
echo "Watch screenshots are in $OUT"
