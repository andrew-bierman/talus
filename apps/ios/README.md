# Talus for iOS

The native Apple client (`apps/ios/`) builds for both **iOS 18+** (`TalusIOS`) and **macOS 15+** (`TalusMac`), pairing with a local Talus appliance over vehicle or cabin Wi-Fi (`talus.local` Bonjour discovery with manual LAN URL fallback), staging and verifying regional trip packs over resumable HTTP `Range` transfers, and opening both `map.pmtiles` and `search.sqlite` completely offline.

For App Store Connect, privacy manifest (`PrivacyInfo.xcprivacy`), signing, and TestFlight release instructions, see **[STORE.md](STORE.md)**.

## Architecture (`Package.swift`)

The Swift package targets the repository's **Swift 6 / SwiftUI / iOS 18+** baseline (`docs/stack.md`, verified on Apple Silicon macOS with Xcode 26.5 / Swift 6.3.2 and forward-compatible with Xcode 27.2 / Swift 6.4.2) under full Swift 6 strict concurrency (`swiftLanguageModes: [.v6]`):

- **`TalusPackCore`** (`Sources/TalusPackCore/`): Cross-platform Swift 6 library with zero UI dependencies:
  - **OpenAPI 3.1 client & models** (`OpenAPI/`): Typed models and `TalusAPIClient` matching `talus openapi` (`GET /health`, `GET /api/library`, `GET /trip-pack/manifest.json`, and RFC 9457 `application/problem+json` `ProblemDetails`), plus `openapi-generator-config.yaml` and synced `openapi.json` for Apple's `swift-openapi-generator` plugin.
  - **Resumable trip-pack transfer, verification & multi-pack switcher** (`Pack/`): `PackDownloader`, `PackVerifier`, `PackStore`, and `PMTilesHeader` matching Talus `pack.go` and `transfer.go` (`<= 64 KiB` manifest cap, sibling `.partial` directory staging, `flock` exclusive lock, `If-Match` + `Accept-Encoding: identity` + `Range: bytes=<offset>-`, `206 Partial Content` `Content-Range` checks, `fsync`, SHA-256 verification before atomic `rename`, multi-pack inventory listing, atomic `active` switching across installed regional packs, and active-pack delete protection).
  - **Offline place search** (`Search/PlaceSearchIndex.swift`): Read-only SQLite3 FTS5 prefix + R-Tree bounding-box reader (`PRAGMA user_version = 1`, `PRAGMA query_only = ON`, `PRAGMA quick_check`) matching `internal/places/places.go`.
  - **Offline field navigation, waypoints & GPX 1.1** (`Navigation/`): WGS84 Haversine distance and forward true azimuth (`GeoMath`), 6-category offline waypoint store (`FieldWaypointStore`: `camp`, `trailhead`, `water`, `hazard`, `fuel`, `pass`), and GPX 1.1 track recorder/parser (`GPXTrackStore` & `GPXDocument`). A recording adds each point to a journal (`RecordingJournal`, synced at least every 30 seconds), and an interrupted one becomes a track at the next launch. Finished tracks are written via `.pending` + `fsync` + `rename`. `GPXImport` reads tracks, routes and waypoints from other apps' files, all or nothing, and refuses a DOCTYPE. `Following` and `LineFollower` say where a person is on a line; Android runs the same cases from `tests/fixtures/follow-cases.json`.
- **`TalusApp`** (`Sources/TalusApp/`, guarded with `#if canImport(SwiftUI)`): Native SwiftUI screens (`TalusRootView`, `RigConnectionSheet`, `PackStatusSheet`, `FieldNavigationSheet`, `GPXImportSheet`, `FollowPanel`, `OfflineMapView`, `PlaceSearchSheet`), `FieldLocationManager` (`CoreLocation` live GPS puck and track sample feed, which goes on in the background only while a track records), `NWBrowser` Bonjour discovery for `_http._tcp` (`talus.local`) + `NWPathMonitor` offline indicator, native SwiftUI `ShareLink` GPX 1.1 file export, and a MapLibre Native `UIViewRepresentable` rendering `pmtiles://file://.../map.pmtiles` with offline GPX polylines and waypoint pins.
- **`AppHost`** & **`project.yml`**: XcodeGen multiplatform Apple project defining both **`TalusIOS`** (`iOS 18.0`) and **`TalusMac`** (`macOS 15.0`) application targets (`com.biermancollective.talus.app`) sharing `PrivacyInfo.xcprivacy`, the 1024×1024 opaque `AppIcon.appiconset` (universal iOS + macOS sizes), export compliance (`ITSAppUsesNonExemptEncryption = false`), local-network Bonjour entitlements, and location usage strings.
- **`TalusPackCoreTests`** (`Tests/TalusPackCoreTests/`): Swift Testing (`import Testing`) suite covering manifest decoding, path-traversal and 64 KiB rejection, PMTiles v3 binary header parsing, HTTP Range interruption/resume, SHA-256 mismatch rejection, `PackStore` active-pack preservation on failed updates, and portable SQLite FTS5/R-Tree search.

## Contract & Store-Hygiene Verification (Linux & macOS)

From the repository root, sync the Huma OpenAPI 3.1 spec and verify OpenAPI contract parity, Swift 6 platform guards, App Store metadata (`project.yml`, `PrivacyInfo.xcprivacy`, 1024×1024 opaque RGB `AppIcon.png`), and trip-pack query parity:

```sh
./apps/ios/scripts/sync-openapi.sh
bash scripts/check-local.sh --only ios-contracts
```

## macOS Build & iOS Simulator Verification

On a macOS host with Xcode and [XcodeGen](https://github.com/yonaskolb/XcodeGen):

1. **Run the Swift 6 package test suite:**

   ```sh
   cd apps/ios
   swift test
   ```

2. **Generate `TalusIOS.xcodeproj` and build for iOS Simulator and macOS (enable `TALUS_IOS_MAPLIBRE=1` to fetch and link `MapLibre.xcframework` on iOS):**

   ```sh
   cd apps/ios
   TALUS_IOS_MAPLIBRE=1 xcodegen generate

   # iOS 18+ Simulator build
   xcodebuild -project TalusIOS.xcodeproj \
     -scheme TalusIOS \
     -destination 'generic/platform=iOS Simulator' \
     CODE_SIGNING_ALLOWED=NO \
     build

   # Native macOS 15+ desktop build
   xcodebuild -project TalusIOS.xcodeproj \
     -scheme TalusMac \
     -destination 'platform=macOS' \
     CODE_SIGNING_ALLOWED=NO \
     build
   ```

3. **Capture and frame App Store Connect screenshots (iPhone 6.9" and iPad 13"):** build a real trip pack first with `scripts/leadville-trip-pack.sh`, or pass `--pack <dir>`. Captions, colors and sizes live in `scripts/screenshots.json`. Add `--readme ../../docs/assets/framed` for README copies.

   ```sh
   cd apps/ios
   ./scripts/app_store_screenshots.sh
   ```

4. **End-to-end offline acceptance check (Issue #5):**
   - Start `./talus serve -listen 127.0.0.1:8090 -library <library-dir> -pack <trip-pack-dir>` from the repository root.
   - Launch **Talus** in an iOS Simulator (use `http://127.0.0.1:8090` in Simulator, or `http://talus.local:8090` / LAN IP on a physical iPhone over local Wi-Fi).
   - Tap **Check Rig Readiness**, then **Download & Verify Trip Pack**; pause and resume once to exercise HTTP `Range` (`206 Partial Content`) transfer.
   - Stop `./talus serve` (and enable Airplane Mode with Wi-Fi disabled on a physical iPhone), force-quit **Talus**, and relaunch.
   - Confirm the regional vector basemap renders from local `map.pmtiles`, open **Search Places**, center on an offline result, and run **Re-Verify On-Disk Checksums & SQLite** in **Pack & Attribution**.
