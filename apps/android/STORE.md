# Talus for Android — Google Play Store Release Guide

This document covers Google Play Console configuration, Data Safety declarations, upload-key signing, and reproducible Android App Bundle (`.aab`) builds for **Talus** (`com.biermancollective.talus.app`).

## 1. Application Metadata & API Compliance

| Property | Value | Notes |
| --- | --- | --- |
| `applicationId` | `com.biermancollective.talus.app` | Stable Play Store package identifier (aligned with iOS bundle ID; Kotlin `namespace` remains `dev.talus.mobile`) |
| `versionName` | Set in the version tag | User-visible semantic version |
| `versionCode` | Set in the version tag: `major*1000000 + minor*1000 + patch` | Monotonically increasing integer per Play upload |
| `minSdk` | `26` (Android 8.0) | Adaptive vector launcher icons + `java.time` |
| `targetSdk` | `36` | Meets Google Play target API level policy |
| `compileSdk` | `37.1` | Built with AGP `9.3.1` and Kotlin `2.4.21` |
| `android.hardware.location(.gps)` | `required="false"` | Allows installation on both phones and Wi-Fi-only trail tablets |

## 2. Google Play Console — Data Safety & Zero-Telemetry Offline Declaration

Talus is a local-first, offline overlanding cartography instrument. It embeds **zero analytics SDKs, zero crash-telemetry beacons, zero advertising SDKs (`com.google.android.gms.permission.AD_ID` is not declared), and zero user accounts**.

Use the following exact answers in **Play Console → App content → Data safety**:

| Play Console Question | Declaration | Technical Basis |
| --- | --- | --- |
| **Does your app collect or share any of the required user data types?** | **No** | No personal, location, or usage data is transmitted off the user's device to the developer or any third party. |
| **Does your app use Advertising ID?** | **No** | No ad SDKs or `AD_ID` permission are included in the merged release manifest. |
| **Location permissions (`ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`)** | **On-device only (Not collected / Not shared)** | Read via `android.location.LocationManager` solely on-device to render the live GPS blue puck over local `map.pmtiles` archives and write user-initiated GPX 1.1 files under app-private `files/tracks/<id>.gpx`. Coordinates never leave the device. (Per Google Play Data Safety rules, data processed strictly locally on-device is not "collected".) |
| **Foreground service (`FOREGROUND_SERVICE_LOCATION`)** | **Declaration required** | Keeps recording a track the user started while the screen is off, with an ongoing notification. Complete **App content -> Foreground service permissions** in Play Console, which asks for a video of the feature. |
| **Notifications (`POST_NOTIFICATIONS`)** | **Recording notification only** | Shows that a track is being recorded. Recording works if the user declines. |
| **Vibration (`VIBRATE`)** | **On-device only** | One short buzz when the user leaves a line they follow. |
| **GPX files from other apps** | **User-directed only** | Read when the user picks, opens or shares one, and saved in app-private storage after they confirm. Talus asks for no storage permission. |
| **Network permissions (`INTERNET`, `ACCESS_NETWORK_STATE`, `usesCleartextTraffic="true"`)** | **User-directed local rig sync only** | Used exclusively when the user enters or scans a self-hosted Talus rig URL (including offline vehicle/camp LAN HTTP addresses such as `http://192.168.x.x:8090` or `http://talus.local:8090`) to inspect `/health`, `/api/library`, `/api/packs`, and download SHA-256 verified regional trip packs. MapLibre renders `pmtiles://file:///...` archives directly from local storage without external tile or font requests. |
| **Cloud backup (`android:allowBackup="false"`)** | **Disabled** | Multi-megabyte PMTiles packs and recorded GPX 1.1 tracks remain strictly on-device rather than being auto-uploaded to cloud app-data backups. |

### Additional Play Console App Content Declarations

- **Ads**: *No, my app does not contain ads.*
- **App access**: *All functionality is available without special access* (no login wall; reviewers can connect to any Talus rig URL or inspect offline UI directly).
- **Target audience & content**: Ages **13+** (general navigation & field cartography utility; not directed at children under 13).
- **Government apps / Financial features / Health**: **No**.

## 3. Upload Keystore & Play App Signing Setup

Google Play uses **Play App Signing**: Play manages the final app-signing key in Google's KMS while developers sign `.aab` uploads with an **Upload Key**.

> **Security rule**: Never commit `.jks` / `.keystore` files, `keystore.properties`, or passwords to Git. `apps/android/.gitignore` blocks all keystore extensions and `keystore.properties`.

### Generate an upload keystore (stored outside the repository)

```sh
mkdir -p "$HOME/.config/talus-signing"
chmod 700 "$HOME/.config/talus-signing"

keytool -genkeypair -v \
  -keystore "$HOME/.config/talus-signing/talus-upload.jks" \
  -storetype PKCS12 \
  -alias talus-upload \
  -keyalg RSA \
  -keysize 4096 \
  -validity 10000
```

### Provide signing credentials at build time

Supply all four variables either via environment variables (recommended for CI / release shells):

```sh
export TALUS_UPLOAD_STORE_FILE="$HOME/.config/talus-signing/talus-upload.jks"
export TALUS_UPLOAD_STORE_PASSWORD="<store-password>"
export TALUS_UPLOAD_KEY_ALIAS="talus-upload"
export TALUS_UPLOAD_KEY_PASSWORD="<key-password>"
```

or via an untracked `apps/android/keystore.properties` copied from [keystore.properties.example](keystore.properties.example).

If none of the four variables are set, `:app:bundleRelease` produces an unsigned R8-minified `.aab` so CI and local developers can verify release minification and resource shrinking without holding release secrets. If a partial set is configured, Gradle fails fast naming the missing variable.

## 4. Building & Verifying the Release `.aab`

Run the release bundle script from the repository root:

```sh
# Local / CI R8 release bundle verification (unsigned when TALUS_UPLOAD_* is unset):
bash apps/android/scripts/build-aab.sh

# Production Play Console upload build (enforces upload-key signature + jarsigner verification):
bash apps/android/scripts/build-aab.sh --require-signed
```

Or invoke Gradle directly from `apps/android`:

```sh
TMPDIR="$HOME/.cache/talus-android/tmp" nice -n 10 ./gradlew :app:testDebugUnitTest :app:testReleaseUnitTest :app:bundleRelease
```

### Release Artifacts

1. **Android App Bundle**: `apps/android/app/build/outputs/bundle/release/app-release.aab`
2. **R8 Deobfuscation Mapping**: `apps/android/app/build/outputs/mapping/release/mapping.txt`

Upload `app-release.aab` to **Play Console → Testing → Internal testing** (or Closed / Production) and attach `mapping.txt` under **App bundle explorer → Downloads → Reobfuscation / Deobfuscation file** so Play Console stack traces symbolicate to exact Kotlin source files and line numbers.

## 5. Release Cut Checklist

- [ ] Check out the version tag (`git checkout vX.Y.Z`). It holds `versionName` and `versionCode`; on `main` they read `0.0.0` and `1`.
- [ ] Run `bash apps/android/scripts/build-aab.sh --require-signed` and confirm unit tests pass, R8 minification + resource shrinking succeed, and `jarsigner -verify` reports `jar verified`.
- [ ] Archive `app/build/outputs/mapping/release/mapping.txt` alongside the tagged release artifact.
- [ ] Verify offline Airplane Mode trip-pack playback, multi-pack switching, SQLite FTS5 + R-Tree search, and GPX 1.1 track recording on a clean device or KVM emulator.
- [ ] Run `bash scripts/check-local.sh --only repo-hygiene` and confirm `git status` is clean with zero keystores, `.aab`, or `.apk` artifacts tracked.
