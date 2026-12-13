# Talus for Apple — App Store & TestFlight Runbook

This guide covers building, archiving, signing, and submitting **Talus Field Maps** (`com.biermancollective.talus.app`) for **iOS 18+** (`TalusIOS`) and **macOS 15+** (`TalusMac`) to **TestFlight** and **App Store Connect** without committing signing certificates, provisioning profiles, or API keys to Git.

## Release Identity & Metadata

| Field | Value | Source |
| --- | --- | --- |
| Bundle Identifier | `com.biermancollective.talus.app` | `apps/ios/project.yml` |
| App Store Name | `Talus Field Maps` (`CFBundleDisplayName = Talus`) | App Store Connect / `project.yml` |
| Marketing Version | `0.1.0` | `MARKETING_VERSION` |
| Initial Build Number | `1` | `CURRENT_PROJECT_VERSION` |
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
  - `NSAppTransportSecurity` (`NSAllowsLocalNetworking = true`): Allows HTTP transfers exclusively to RFC 1918 LAN and `.local` mDNS appliances while keeping public internet hosts strictly on HTTPS.

## Signing Prerequisites (Mac Workstation or CI)

1. **Register the App ID & Record in App Store Connect**:
   - Sign in to [App Store Connect](https://appstoreconnect.apple.com/), create an app record with bundle ID `com.biermancollective.talus.app` (App Name: `Talus Field Maps`, SKU: `talus-ios-001`), primary category **Navigation** (secondary **Reference**).
2. **Provision Distribution Signing on the Build Mac**:
   - **Option A — Xcode Account + Apple Distribution Certificate**: Open **Xcode -> Settings -> Accounts**, sign in with your Apple Developer account, click **Manage Certificates…**, and add an **Apple Distribution** certificate to the login keychain.
   - **Option B — Headless App Store Connect API Key (recommended for CI / remote SSH builds)**: Generate an API key (`.p8`) with **App Manager** or **Developer** role under **App Store Connect -> Users and Access -> Integrations -> App Store Connect API**. Store the `.p8` file outside the repository (for example `~/.config/appstoreconnect/AuthKey_<KEY_ID>.p8` with `chmod 600`) and pass `ASC_KEY_PATH`, `ASC_KEY_ID`, and `ASC_ISSUER_ID` in the environment.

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

# 5. Capture 6.9" iPhone 17 Pro Max App Store screenshots into ~/.cache/talus-ios-screenshots/6.9-inch/
./scripts/capture-screenshots.sh
```

## Archiving & Uploading to TestFlight

Export a signed `.xcarchive` and `.ipa` (linking MapLibre Native PMTiles by default on iOS via `TALUS_IOS_MAPLIBRE=1`; pass `--platform macos` or `--platform both` to include macOS):

```sh
cd apps/ios

# Export signed iOS IPA locally to ~/.cache/talus-ios-release/export/
DEVELOPMENT_TEAM="<YOUR_10_CHAR_TEAM_ID>" \
CURRENT_PROJECT_VERSION="1" \
  ./scripts/archive-testflight.sh

# Or archive and upload directly to TestFlight with an App Store Connect API key:
DEVELOPMENT_TEAM="<YOUR_10_CHAR_TEAM_ID>" \
CURRENT_PROJECT_VERSION="1" \
ASC_KEY_ID="<KEY_ID>" \
ASC_ISSUER_ID="<ISSUER_UUID>" \
ASC_KEY_PATH="$HOME/.config/appstoreconnect/AuthKey_<KEY_ID>.p8" \
  ./scripts/archive-testflight.sh --upload
```

Increment `CURRENT_PROJECT_VERSION` (`2`, `3`, …) for each new TestFlight upload under the same `MARKETING_VERSION`.

## App Review Notes Template (Guideline 2.1 Hardware Companion)

Because Talus pairs with a self-hosted offline map appliance, include clear demo instructions in **App Store Review Information -> Notes** so Apple reviewers can verify full app functionality without physical vehicle hardware:

1. Host a read-only verified sample trip pack over HTTPS (for example `https://<demo-host>/trip-pack/manifest.json` serving a small public-domain / ODbL regional PMTiles + `search.sqlite` pack).
2. In **App Review Notes**, provide:
   - *"Talus is a self-hosted offline map companion for overlanders. No account or login is required."*
   - *"To test without a local hardware appliance: tap **Connect Rig**, paste `https://<demo-host>/trip-pack/manifest.json` into **Optional manifest URL override**, and tap **Download & Verify Trip Pack**."*
   - *"Once verified, enable Airplane Mode, reopen Talus, pan/zoom the offline vector map, tap **Search Places** to search indexed points of interest offline, and tap **Pack Integrity** to run on-device SHA-256 and SQLite verification."*
