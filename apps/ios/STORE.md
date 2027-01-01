# Talus for Apple — App Store & TestFlight Runbook

This guide covers building, archiving, signing, and submitting **Talus Field Maps** (`com.biermancollective.talus.app`) for **iOS 18+** (`TalusIOS`) and **macOS 15+** (`TalusMac`) to **TestFlight** and **App Store Connect** without committing signing certificates, provisioning profiles, or API keys to Git.

## Release Identity & Metadata

| Field | Value | Source |
| --- | --- | --- |
| Bundle Identifier | `com.biermancollective.talus.app` | `apps/ios/project.yml` |
| App Store Name | `Talus Field Maps` (`CFBundleDisplayName = Talus`) | App Store Connect / `project.yml` |
| Marketing Version | `0.0.0` on `main`; the real number is in each version tag | `MARKETING_VERSION` |
| Build Number | `CURRENT_PROJECT_VERSION` in `project.yml`; CI appends `.<run>.<attempt>` | `apps/ios/project.yml` |
| Minimum OS | `iOS 18.0` (iPhone & iPad universal) + `macOS 15.0` (`TalusMac`) | `deploymentTarget` |
| Export Compliance | `ITSAppUsesNonExemptEncryption = false` | Standard Apple OS TLS/HTTPS only |
| App Icon | `1024×1024` opaque 24-bit sRGB PNG (zero alpha) + macOS sizes | `AppHost/Assets.xcassets/AppIcon.appiconset/` |
| Privacy Manifest | Zero tracking, zero data collection, Required Reason APIs declared | `AppHost/PrivacyInfo.xcprivacy` |

## Required Permissions & Privacy Nutrition Label

Talus operates strictly as an offline-first geographic field companion connecting to an operator-owned local appliance:

- **App Store Privacy Nutrition Label**: **Data Not Collected**. Talus embeds zero analytics SDKs, zero advertising identifiers, zero crash-reporting telemetry, and zero cloud accounts.
- **Required Reason APIs (`PrivacyInfo.xcprivacy`)**:
  - `NSPrivacyAccessedAPICategoryUserDefaults` (`CA92.1`): Persists the user's selected local rig URL and manifest override inside the app's own `UserDefaults` domain.
  - `NSPrivacyAccessedAPICategoryFileTimestamp` (`C617.1`): Inspects staged and verified trip-pack files inside the app's `Application Support` container.
  - `NSPrivacyAccessedAPICategoryDiskSpace` (`E174.1`): Manages local offline map archive storage on device.
- **Runtime Permission Prompts (`Info.plist` / `Info-macOS.plist`)**:
  - `NSLocalNetworkUsageDescription` + `NSBonjourServices` (`_http._tcp`): Discovers `talus.local` over vehicle or cabin Wi-Fi via `NWBrowser`.
  - `NSLocationWhenInUseUsageDescription` / `NSLocationUsageDescription`: Displays on-device GPS coordinates against downloaded offline maps; location data never leaves the device.
  - `UIBackgroundModes` (`location`, iPhone and iPad only): Keeps recording a track the user started while the screen is locked or another app is open. It is on only while a track records, needs no "Always" permission, and iOS shows its location indicator meanwhile.
  - `NSAppTransportSecurity` (`NSAllowsLocalNetworking = true`): Allows HTTP transfers exclusively to RFC 1918 LAN and `.local` mDNS appliances while keeping public internet hosts strictly on HTTPS.

## Signing Prerequisites (Mac Workstation or CI)

1. **Register the App ID & Record in App Store Connect**:
   - Sign in to [App Store Connect](https://appstoreconnect.apple.com/), create an app record with bundle ID `com.biermancollective.talus.app` (App Name: `Talus Field Maps`, SKU: `talus-ios-001`), primary category **Navigation** (secondary **Reference**).
2. **Provision Distribution Signing on the Build Mac**:
   - **Option A — Xcode Account + Apple Distribution Certificate**: Open **Xcode -> Settings -> Accounts**, sign in with your Apple Developer account, click **Manage Certificates…**, and add an **Apple Distribution** certificate to the login keychain.
   - **Option B — Headless App Store Connect API Key (recommended for CI / remote SSH builds)**: Generate an API key (`.p8`) with the **Admin** role (Xcode signs with a cloud-managed distribution certificate, and other API key roles are refused) under **App Store Connect -> Users and Access -> Integrations -> App Store Connect API**. Store the `.p8` file outside the repository (for example `~/.config/appstoreconnect/AuthKey_<KEY_ID>.p8` with `chmod 600`) and pass `ASC_KEY_PATH`, `ASC_KEY_ID`, and `ASC_ISSUER_ID` in the environment.

> **Security Rule:** Never copy `.p12` certificates, `.mobileprovision` profiles, `.p8` keys, or filled `ExportOptions.plist` files into the repository.

## Pre-Release Verification Gate

Run all five checks on macOS before archiving:

```sh
# 1. OpenAPI 3.1 contract, Swift 6 guard hygiene, and AppIcon/PrivacyInfo check (from repo root)
bash scripts/check-local.sh --only ios-contracts

# 2. Swift 6 package unit & integration suite
cd apps/ios
TMPDIR="$HOME/.cache/talus-ios/tmp" mkdir -p "$HOME/.cache/talus-ios/tmp"
TMPDIR="$HOME/.cache/talus-ios/tmp" nice -n 10 swift test

# 3. iOS 18+ Simulator application build via XcodeGen
xcodegen generate
TMPDIR="$HOME/.cache/talus-ios/tmp" nice -n 10 xcodebuild \
  -project TalusIOS.xcodeproj \
  -scheme TalusIOS \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$HOME/.cache/talus-ios/DerivedData" \
  -jobs 3 \
  CODE_SIGNING_ALLOWED=NO \
  build

# 4. Native macOS 15+ application build via XcodeGen
TMPDIR="$HOME/.cache/talus-ios/tmp" nice -n 10 xcodebuild \
  -project TalusIOS.xcodeproj \
  -scheme TalusMac \
  -destination 'platform=macOS' \
  -derivedDataPath "$HOME/.cache/talus-ios/DerivedDataMac" \
  -jobs 3 \
  CODE_SIGNING_ALLOWED=NO \
  build

# 5. Capture iPhone 6.9" and iPad 13" screenshots and add frames and captions, into
#    docs/app-store/screenshots/ (needs a trip pack: scripts/leadville-trip-pack.sh)
./scripts/app_store_screenshots.sh
```

## Archiving & Uploading to TestFlight

Check out a version tag first (`git checkout vX.Y.Z`): `main` holds the version `0.0.0`.

Export a signed `.xcarchive` and `.ipa` (linking MapLibre Native PMTiles by default on iOS via `TALUS_IOS_MAPLIBRE=1`; pass `--platform macos` or `--platform both` to include macOS):

```sh
cd apps/ios

# Export signed iOS IPA locally to ~/.cache/talus-ios-release/export/
DEVELOPMENT_TEAM="<YOUR_10_CHAR_TEAM_ID>" \
CURRENT_PROJECT_VERSION="3" \
  ./scripts/archive-testflight.sh

# Or archive and upload directly to TestFlight with an App Store Connect API key:
DEVELOPMENT_TEAM="<YOUR_10_CHAR_TEAM_ID>" \
CURRENT_PROJECT_VERSION="3" \
ASC_KEY_ID="<KEY_ID>" \
ASC_ISSUER_ID="<ISSUER_UUID>" \
ASC_KEY_PATH="$HOME/.config/appstoreconnect/AuthKey_<KEY_ID>.p8" \
  ./scripts/archive-testflight.sh --upload
```

For a manual upload, use a `CURRENT_PROJECT_VERSION` above every earlier upload under the same `MARKETING_VERSION`, then commit that number to `project.yml` so CI builds stay above it.

On macOS the map is drawn by MapLibre Native's macOS XCFramework (7.0.0, linked when `TALUS_IOS_MAPLIBRE=1`). That
framework ships in a flat layout that macOS refuses, so a `TalusMac` build phase
(`scripts/version-macos-framework.sh`) rewrites the embedded copy. Check the Mac app in a Release configuration when
either changes.

A new tag uploads iOS only. For the Mac app, run the TestFlight workflow on a tag with `platform: macos`. `TalusMac` has the App Sandbox entitlement (network client, location and read-write access to files the user picks). A sandboxed build keeps its data in its own container, so packs downloaded by an earlier unsandboxed Mac build will not appear.

## Automatic TestFlight Uploads

`.github/workflows/testflight.yaml` archives and uploads the iOS app from a version tag. A merge to `main` makes the tag and starts it when `apps/ios/` changed (Markdown excluded). By hand: `gh workflow run testflight.yaml --ref vX.Y.Z`. Until every secret below exists, the run skips the upload and names what is missing.

Create these under **GitHub -> Settings -> Secrets and variables -> Actions**:

| Repository secret | Value |
| --- | --- |
| `APPLE_TEAM_ID` | 10-character Apple Developer Team ID |
| `ASC_KEY_ID` | App Store Connect API Key ID (team key, **Admin** role) |
| `ASC_ISSUER_ID` | Issuer ID shown above the team keys |
| `ASC_KEY_P8` | Full text of the `.p8` file, including the `BEGIN` and `END` lines |

The App Store Connect app record must exist and the Apple Developer agreements must be accepted first.

CI archives without signing and signs during export. Signing the archive on a fresh runner would create another Apple Development certificate each time until the account limit is reached. An unsigned archive carries no entitlements, so if the iOS app gains any (push, app groups), CI needs an imported certificate instead.

The build number is `<project.yml build>.<workflow run number>.<run attempt>`. With `"2"` in `project.yml`, run 37 uploads `2.37.1` and its re-run uploads `2.37.2`. Re-running an older run after a newer one has uploaded can be refused because its number is lower; start a new run instead. Run numbers restart if the workflow file is renamed, so raise `CURRENT_PROJECT_VERSION` when doing that.

## Updating the App Store Listing

`.github/workflows/asc-submit.yml` is started by hand on a version tag. It updates the App Store version from `.github/asc-submit.json` through the shared workflow in `andrew-bierman/.github`, and can attach the TestFlight build, replace screenshots and submit for review. Start with **status_only**, which changes nothing.

It needs its own repository secrets, which are named and encoded differently from the TestFlight ones:

| Repository secret | Value |
| --- | --- |
| `APP_STORE_CONNECT_API_KEY_ID` | Same as `ASC_KEY_ID` |
| `APP_STORE_CONNECT_ISSUER_ID` | Same as `ASC_ISSUER_ID` |
| `APP_STORE_CONNECT_API_KEY_BASE64` | The `.p8` file, base64-encoded |

The config holds the listing copy, categories, review notes and the framed screenshots in `docs/app-store/screenshots/`. It also answers the age rating as 4+. Pricing, content rights and the review contact are left out on purpose: set them by hand in App Store Connect.

`./scripts/app_store_screenshots.sh` makes the iPhone and iPad screenshots. Run `./scripts/capture-watch-screenshots.sh` after it for the Apple Watch ones, which App Store Connect requires because the app embeds a watch app.

## Sample Region and App Review (Guideline 2.1)

App Review has no Talus server, so the app ships a small sample region: **Try the Sample Region** on the first screen
installs the Leadville pack (about 3 MB, ODbL, attribution in its manifest) from the app bundle. Datasets stay out of
Git, so build it before an archive:

```sh
# Needs a talus binary at the repository root (bun run build), pmtiles and osmium.
apps/ios/scripts/sample-region.sh
# Or copy a pack that was built elsewhere:
apps/ios/scripts/sample-region.sh <pack-dir>
```

The TestFlight workflow builds it on each upload, and `archive-testflight.sh --upload` refuses an archive without it.
Xcode Cloud does not build it, so do not submit an Xcode Cloud build.

The review notes are `review.review_notes` in `.github/asc-submit.json`. To show the download from a rig as well,
serve a trip pack with `talus` over HTTPS and add its manifest URL to the notes: **Connect Rig**, **Optional manifest
URL override**, **Download & Verify Trip Pack**.

To test background location, a reviewer can follow this after opening the sample region:

> Background location: Talus uses it only to go on recording a GPS track that the user started. To test: tap **Field Navigation**, then **Record GPX Track**, allow location while using the app, and lock the screen or open another app while moving. On return, the point count has grown and the track line follows the way taken. **Finish & Save GPX 1.1** ends background use. Location data stays on the device.
