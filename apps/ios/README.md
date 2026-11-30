# Talus for iOS

The native iOS client (`apps/ios/`) pairs with a local Talus appliance over vehicle or cabin Wi-Fi (`talus.local` Bonjour discovery with manual LAN URL fallback), stages and verifies regional trip packs over resumable HTTP `Range` transfers, and opens both `map.pmtiles` and `search.sqlite` completely offline.

## Architecture (`Package.swift`)

The Swift package targets the repository's **Xcode 27.2 / Swift 6.4.2 / iOS 18+** baseline (`docs/stack.md`) under full Swift 6 strict concurrency (`swiftLanguageModes: [.v6]`):

- **`TalusPackCore`** (`Sources/TalusPackCore/`): Cross-platform Swift 6 library with zero UI dependencies:
  - **OpenAPI 3.1 client & models** (`OpenAPI/`): Typed models and `TalusAPIClient` matching `talus openapi` (`GET /health`, `GET /api/library`, `GET /trip-pack/manifest.json`, and RFC 9457 `application/problem+json` `ProblemDetails`), plus `openapi-generator-config.yaml` and synced `openapi.json` for Apple's `swift-openapi-generator` plugin.
  - **Resumable trip-pack transfer & verification** (`Pack/`): `PackDownloader`, `PackVerifier`, `PackStore`, and `PMTilesHeader` matching Talus `pack.go` and `transfer.go` (`<= 64 KiB` manifest cap, sibling `.partial` directory staging, `flock` exclusive lock, `If-Match` + `Accept-Encoding: identity` + `Range: bytes=<offset>-`, `206 Partial Content` `Content-Range` checks, `fsync`, SHA-256 verification before atomic `rename`, and preservation of the active verified pack across interrupted or corrupted updates).
  - **Offline place search** (`Search/PlaceSearchIndex.swift`): Read-only SQLite3 FTS5 prefix + R-Tree bounding-box reader (`PRAGMA user_version = 1`, `PRAGMA query_only = ON`, `PRAGMA quick_check`) matching `internal/places/places.go`.
- **`TalusApp`** (`Sources/TalusApp/`, guarded with `#if canImport(SwiftUI)`): Native SwiftUI screens (`TalusRootView`, `RigConnectionSheet`, `PackStatusSheet`, `OfflineMapView`, `PlaceSearchSheet`), `NWBrowser` Bonjour discovery for `_http._tcp` (`talus.local`) + `NWPathMonitor` offline indicator, and a MapLibre Native `UIViewRepresentable` rendering `pmtiles://file://.../map.pmtiles` directly from on-device storage.
- **`TalusPackCoreTests`** (`Tests/TalusPackCoreTests/`): Swift Testing (`import Testing`) suite covering Leadville manifest decoding, path-traversal and 64 KiB rejection, PMTiles v3 binary header parsing, HTTP Range interruption/resume, SHA-256 mismatch rejection, `PackStore` active-pack preservation on failed updates, and portable SQLite FTS5/R-Tree search (including the real `reference-data/pilot/leadville-trip` fixture when present).

## Contract & Fixture Verification (Linux & macOS)

From the repository root, sync the Huma OpenAPI 3.1 spec and verify contract, SHA-256, PMTiles v3 header, and SQLite FTS5 query parity against the Go CLI and Leadville fixture:

```sh
./apps/ios/scripts/sync-openapi.sh
bun apps/ios/scripts/verify-contracts.mjs --pack reference-data/pilot/leadville-trip
```

> **Honest Linux Verification Status:** Neither `swift` nor Xcode is installed on the Linux pilot workspace (`which swift` not found), so Swift compilation and iOS Simulator playback have **not** been executed on this Linux host. Contract parity against `go run . openapi` and query/digest parity against `reference-data/pilot/leadville-trip` are verified via `verify-contracts.mjs`; native compilation and device/simulator playback require the macOS gate below.

## macOS Xcode 27.2 / Swift 6.4.2 Verification Gate (FL-10 / Issue #5)

Run these steps on a macOS workstation with **Xcode 27.2** (Swift 6.4.2) and an iOS 18+ Simulator or physical iPhone:

1. **Run the Swift 6 package test suite (including the Leadville fixture):**

   ```sh
   cd apps/ios
   TALUS_LEADVILLE_PACK_DIR="$(pwd)/../../reference-data/pilot/leadville-trip" swift test
   ```

2. **Optional — verify Apple `swift-openapi-generator` plugin codegen against `openapi.json`:**

   ```sh
   ./scripts/sync-openapi.sh
   TALUS_USE_SWIFT_OPENAPI_GENERATOR=1 swift build --target TalusPackCore
   ```

3. **Build & launch the iOS app with MapLibre Native PMTiles enabled:**

   Start a local Talus rig serving the verified Leadville pack from the repository root:

   ```sh
   ./talus serve -listen 127.0.0.1:8090 \
     -library reference-data/pilot/library \
     -pack reference-data/pilot/leadville-trip
   ```

   Generate the iOS app project from `apps/ios/project.yml` (using [XcodeGen](https://github.com/yonaskolb/XcodeGen), which wires `AppHost/Info.plist` with `NSLocalNetworkUsageDescription`, `NSBonjourServices` `_http._tcp`, and `NSAllowsLocalNetworking = true`) and run on iOS Simulator:

   ```sh
   cd apps/ios
   TALUS_IOS_MAPLIBRE=1 xcodegen generate
   xcodebuild -project TalusIOS.xcodeproj \
     -scheme TalusIOS \
     -destination 'platform=iOS Simulator,name=iPhone 16' \
     build
   ```

4. **End-to-end offline acceptance check (Issue #5):**
   - Launch **Talus** in the iOS Simulator (use `http://127.0.0.1:8090` in Simulator, or `http://talus.local:8090` / LAN IP on a physical iPhone over local Wi-Fi).
   - Tap **Check Rig Readiness**, then **Download & Verify Trip Pack**; pause and resume once to exercise HTTP `Range` (`206 Partial Content`) transfer.
   - Stop `./talus serve` (and enable Airplane Mode with Wi-Fi disabled on a physical iPhone), force-quit **Talus**, and relaunch.
   - Confirm the Leadville vector basemap renders from local `map.pmtiles`, open **Search Places**, query `Leadville`, center on `Leadville (town)`, and run **Re-Verify On-Disk Checksums & SQLite** in **Pack & Attribution**.
