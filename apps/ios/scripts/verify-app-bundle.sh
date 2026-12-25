#!/usr/bin/env bash
# Checks a built TalusIOS.app on macOS: the watch app is embedded with matching
# identifiers and versions, and the CarPlay scene is present only when enabled.
#
# Usage: apps/ios/scripts/verify-app-bundle.sh <TalusIOS.app> <0|1>
set -euo pipefail

APP="${1:?Usage: verify-app-bundle.sh <TalusIOS.app> <0|1>}"
CARPLAY="${2:?Usage: verify-app-bundle.sh <TalusIOS.app> <0|1>}"
WATCH="$APP/Watch/TalusWatch.app"
ROLE="UIApplicationSceneManifest.UISceneConfigurations.CPTemplateApplicationSceneSessionRoleApplication"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

value() {
  plutil -extract "$2" raw -o - "$1/Info.plist"
}

for bundle in "$APP" "$WATCH"; do
  [ -f "$bundle/Info.plist" ] || fail "$bundle has no Info.plist"
  plutil -lint "$bundle/Info.plist" >/dev/null || fail "$bundle/Info.plist is not a valid property list"
done
[ -f "$WATCH/PrivacyInfo.xcprivacy" ] || fail "The watch app has no privacy manifest"

app_id="$(value "$APP" CFBundleIdentifier)"
[ "$(value "$WATCH" WKCompanionAppBundleIdentifier)" = "$app_id" ] || fail "The watch app names another companion than $app_id"
case "$(value "$WATCH" CFBundleIdentifier)" in
  "$app_id".*) ;;
  *) fail "The watch app identifier is not nested under $app_id" ;;
esac
for key in CFBundleShortVersionString CFBundleVersion; do
  [ "$(value "$WATCH" "$key")" = "$(value "$APP" "$key")" ] || fail "$key differs between the iPhone and watch apps"
done

case "$CARPLAY" in
  0)
    if plutil -extract "$ROLE" json -o - "$APP/Info.plist" >/dev/null 2>&1; then
      fail "The CarPlay scene is declared although CarPlay is off"
    fi
    ;;
  1)
    delegate="$(value "$APP" "$ROLE.0.UISceneDelegateClassName")" || fail "The CarPlay scene is missing"
    [ "$delegate" = "TalusIOS.CarPlaySceneDelegate" ] || fail "Unexpected CarPlay scene delegate: $delegate"
    ;;
  *) fail "The CarPlay argument must be 0 or 1 (got '$CARPLAY')" ;;
esac
echo "PASS: $APP embeds TalusWatch and CarPlay is $([ "$CARPLAY" = 1 ] && echo on || echo off)."
