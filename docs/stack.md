# Appliance stack and monorepo

The repository uses Bun workspaces and Turborepo for the cross-project build. The Go module is at the root. `@talus/web-assets` prepares MapLibre GL JS, PMTiles, and offline `Noto Sans` SDF font glyphs under `ui/vendor/`, while `@talus/web` (`apps/web`) compiles the React + TypeScript + Tailwind field explorer into `ui/app.js` and `ui/style.css` before Go `//go:embed ui` builds the single static binary. Compose remains the deployment entry point. Portless provides a named loopback URL (`http://talus.localhost:1355`) for the Turborepo developer task. Native clients live under `apps/android` and `apps/ios` with their own Gradle and Swift toolchains.

## Stable toolchain baseline

| Area | Version | Where it applies |
| --- | --- | --- |
| Core | [Go 1.27.4](https://go.dev/doc/devel/release#go1.27.4) | Module minimum, builder image and CI. |
| Workspace and assets | [Bun 1.4.5](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5) | Workspace package manager, bundler, builder image and CI. |
| Embedded web client (`apps/web`) | React 19.3.1, TypeScript 7.0.2, TanStack Query 5.108.7, Jotai 3.1.0, Tailwind CSS v4.3.5, shadcn + Radix UI, Motion 15.0.2, Vaul 1.1.2, Lucide 1.84.0 | Compiled via `Bun.build` (`splitting: true`) + `@tailwindcss/cli` into `ui/app.js`, `ui/chunks/*.js`, `ui/sw.js`, and `ui/style.css` (`//go:embed ui`, zero CDN calls). |
| Appliance deployment | [Docker Compose v5.8.1](https://github.com/docker/compose/releases/tag/v5.8.1) | Local verification and CI, using the current Compose Specification. |
| iOS client (`apps/ios`) | [Xcode 27.2](https://developer.apple.com/xcode/system-requirements), Swift 6.4 language family and SwiftUI | Implemented in `apps/ios/` (`TalusPackCore` + `TalusApp`). Xcode 27.2 includes [Swift 6.4.2](https://forums.swift.org/t/announcing-swift-6.4.2/90337). |
| Android client (`apps/android`) | [Kotlin 2.4.21](https://kotlinlang.org/docs/releases.html), [Jetpack Compose BOM 2026.11.01](https://developer.android.com/blog/posts/jetpack-compose-november-2026-release), Android SDK 37.1 and [AGP 9.3.1](https://developer.android.com/studio/releases) | Implemented in `apps/android/` with committed Gradle wrapper and verified offline on KVM emulator. |

## Implemented foundation

- Go, Chi and Huma expose the typed inventory and readiness APIs. The running server and CLI publish the same OpenAPI 3.1 contract. The bundled documentation page works without third-party scripts. [Huma configuration](https://huma.rocks/features/openapi-generation/)
- The binary embeds the web companion and local map assets. An operator can still pass a custom web directory with the serve command. Martin, Valhalla and Kiwix remain separately selectable engines through Compose and external connections.
- The pilot reads standard geographic files from an operator-controlled directory, which can sit on a USB SSD. The [trip-pack CLI](trip-pack.md) packages a prebuilt regional map and a read-only SQLite FTS5 and R-Tree index. App state, published artifacts, and staging should live in separate directories on that storage volume.

## Web framework decision

Once multi-view corridor slicing, downloadable pack management, global catalog browsing, `user.sqlite` field notes/advisories, and engine health began sharing state across screens, the monolithic vanilla `ui/app.js` script was migrated cleanly into **`apps/web` (`@talus/web`)** using **Bun 1.4.5, React 19, TypeScript 7, TanStack Query (`@tanstack/react-query` in `src/lib/queries.ts` for offline-safe `retry: false` server state & mutations), Jotai (`jotai` in `src/lib/atoms.ts` for persisted theme/units & UI atoms), Tailwind CSS v4, `shadcn` (`apps/web/components.json` + `@/*` path aliases + `cn()` + Radix `Dialog`/`Popover`/`Slot`), Motion, Vaul, and Lucide**. `apps/web/build.ts` compiles deterministic code-split browser bundles (`ui/app.js`, `ui/chunks/*.js`, `ui/sw.js`, and `ui/style.css`) while keeping MapLibre GL JS, PMTiles, and offline `Noto Sans` SDF glyphs externalized under `/vendor/*`. Go `//go:embed ui` continues to serve the entire application from one self-contained `CGO_ENABLED=0` binary with zero runtime JavaScript server and zero external CDN requests.

## Integration sequence

1. **Trip packs and search.** The Leadville CLI uses modernc.org/sqlite for FTS5 and R-Tree. Prove the same index and query semantics on ARM64 and measure a representative regional query mix. Revisit sqlc when the query surface expands. Publish an immutable search SQLite artifact per collection. Keep mutable GPX and waypoint state in a separate database, with WAL and SQLite backup APIs if concurrency warrants it. Use upstream PMTiles extraction for a bounding box first, plus GPX-buffered corridors via `talus pack slice`. Define a pack manifest with coverage, vintages, required artifacts and checksums. Stage and verify before activation on either server or phone.
2. **Native client proof.** Generate one Swift API client and one Kotlin client from the same OpenAPI export. Make each render one downloaded PMTiles archive from device storage and query the same search SQLite fixture while both cellular and Wi-Fi are unavailable. Android documents direct local file support. Verify the chosen iOS SDK and device behavior independently. Native SDK tile caching and our archive download workflow are separate concerns. [MapLibre Android PMTiles](https://github.com/maplibre/maplibre-native/blob/main/platform/android/docs/data/PMTiles.md)
3. **Rig discovery and operator UI.** Add opt-in mDNS advertisement for talus.local on the intended local interface, with a manual URL or QR fallback for hotspots that filter multicast. Keep Tailscale as optional remote connectivity. Keep the map canvas client-owned.
4. **Outdoor routing.** Start with documented Valhalla costing options (`auto` and track-preferring `overland_4x4`) and verify which graph attributes survive ingestion. Reconcile graph access with agency motor-vehicle designations and closures where supported, and expose unknowns in the UI. [Valhalla costing](https://valhalla.github.io/valhalla/api/route/api-reference/)
5. **Appliance benchmarks.** Measure binary size, resident memory, tile latency, search latency, and power on actual mini-PC and ARM hardware. Track download and stage disk requirements separately from warm field-server operation. Blueprint memory and latency figures are targets to test.

The stack blueprint directs technology choices. The [product brief](product.md) remains the acceptance contract for the complete offline trip.
