# Appliance stack and monorepo

The repository uses Bun workspaces and Turborepo for the cross-project build. The Go module is at the root. The web-assets workspace prepares MapLibre and PMTiles for embedding, and the Go build depends on that task. Compose remains the deployment entry point. Portless provides a named loopback URL for the Turborepo developer task. Native clients can join under apps with their own Swift and Gradle toolchains. Turbo should make common tasks discoverable while leaving platform builds to those toolchains.

## Stable toolchain baseline

| Area | Version | Where it applies |
| --- | --- | --- |
| Core | [Go 1.27.4](https://go.dev/doc/devel/release#go1.27.4) | Module minimum, builder image and CI. |
| Workspace and assets | [Bun 1.4.5](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5) | Workspace package manager, builder image and CI. |
| Appliance deployment | [Docker Compose v5.8.1](https://github.com/docker/compose/releases/tag/v5.8.1) | Local verification and CI, using the current Compose Specification. |
| iOS client | [Xcode 27.2](https://developer.apple.com/xcode/system-requirements), Swift 6.4 language family and SwiftUI | Native-client implementation baseline. Xcode 27.2 includes [Swift 6.4.2](https://forums.swift.org/t/announcing-swift-6-4-2/90337). |
| Android client | [Kotlin 2.4.21](https://kotlinlang.org/docs/releases.html), [Jetpack Compose BOM 2026.11.01](https://developer.android.com/blog/posts/jetpack-compose-november-2026-release), Android SDK 37.1 and [AGP 9.3.1](https://developer.android.com/studio/releases) | Native-client implementation baseline. Use the Compose compiler plugin aligned with the Kotlin version and commit the Gradle wrapper with the client. |

The native versions are targets for the first device builds. The current repository has no iOS or Android app. Confirm the generated OpenAPI clients, MapLibre, and offline pack storage on the respective devices when adding those projects.

## Implemented foundation

- Go, Chi and Huma expose the typed inventory and readiness APIs. The running server and CLI publish the same OpenAPI 3.1 contract. The bundled documentation page works without third-party scripts. [Huma configuration](https://huma.rocks/features/openapi-generation/)
- The binary embeds the web companion and local map assets. An operator can still pass a custom web directory with the serve command. Martin, Valhalla and Kiwix remain separately selectable engines through Compose and external connections.
- The pilot reads standard geographic files from an operator-controlled directory, which can sit on a USB SSD. The [trip-pack CLI](trip-pack.md) packages a prebuilt regional map and a read-only SQLite FTS5 and R-Tree index. App state, published artifacts, and staging should live in separate directories on that storage volume.

## Web framework decision

The embedded MapLibre explorer covers the current pilot. Revisit the web stack when corridor editing, pack selection, download progress, and engine status begin sharing state across screens. Bun runs the existing workspace. Trial React and TypeScript against a real trip-planning flow if they simplify those workflows. Bundle the output locally so the Go core can serve it without a separate JavaScript process, and consume the typed OpenAPI contract.

## Integration sequence

1. **Trip packs and search.** The Leadville CLI uses modernc.org/sqlite for FTS5 and R-Tree. Prove the same index and query semantics on ARM64 and measure a representative regional query mix. Revisit sqlc when the query surface expands. Publish an immutable search SQLite artifact per collection. Keep mutable GPX and waypoint state in a separate database, with WAL and SQLite backup APIs if concurrency warrants it. Use upstream PMTiles extraction for a bounding box first. Add GPX-buffered corridors and Orb only when needed. Define a pack manifest with coverage, vintages, required artifacts and checksums. Stage and verify before activation on either server or phone.
2. **Native client proof.** Generate one Swift API client and one Kotlin client from the same OpenAPI export. Make each render one downloaded PMTiles archive from device storage and query the same search SQLite fixture while both cellular and Wi-Fi are unavailable. Android documents direct local file support. Verify the chosen iOS SDK and device behavior independently. Native SDK tile caching and our archive download workflow are separate concerns. [MapLibre Android PMTiles](https://github.com/maplibre/maplibre-native/blob/main/platform/android/docs/data/PMTiles.md)
3. **Rig discovery and operator UI.** Add opt-in mDNS advertisement for talus.local on the intended local interface, with a manual URL or QR fallback for hotspots that filter multicast. Keep Tailscale as optional remote connectivity. Consider templ and HTMX for server-rendered administration and job state where they simplify the workflow. Keep the map canvas client-owned.
4. **Outdoor routing.** Start with documented Valhalla costing options and verify which graph attributes survive ingestion. Treat a 4×4 profile as a separate evidence gate. Reconcile graph access with agency motor-vehicle designations and closures where supported, and expose unknowns in the UI. The current pilot runs ordinary auto costing. [Valhalla costing](https://valhalla.github.io/valhalla/api/route/api-reference/)
5. **Appliance benchmarks.** Measure binary size, resident memory, tile latency, search latency, and power on actual mini-PC and ARM hardware. Track download and stage disk requirements separately from warm field-server operation. Blueprint memory and latency figures are targets to test.

The stack blueprint directs technology choices. The [product brief](product.md) remains the acceptance contract for the complete offline trip.
