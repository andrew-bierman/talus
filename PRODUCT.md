# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

## Users

Overlanders, backcountry drivers, and cabin or vehicle rig operators who plan routes at home with internet access and travel past cell coverage. They build regional map libraries before departure, serve maps over local cabin or vehicle Wi-Fi, and sync verified trip packs to a phone, tablet, or laptop before leaving the rig.

## Product Purpose

Talus serves offline PMTiles basemaps, 3D terrain, aerial orthoimagery, public-land boundaries, motorized road designations, local SQLite place search, Valhalla routing, Kiwix references, and personal field notes from hardware the user controls. A trip succeeds when a user with no WAN connection can browse layered maps, check land status and advisories, search places, calculate a route, record a GPX track, and transfer or verify a trip pack without cloud dependencies or broken updates.

## Positioning

A single static Go binary (`CGO_ENABLED=0`) combines content-addressed archive serving (`library/<sha256>/` and symlink-staged `collection.json` releases with instant rollback) with on-demand bounding-box or buffered GPX corridor pack slicing (`map.pmtiles` plus SQLite FTS5 and R-Tree `search.sqlite`). An embedded zero-CDN web PWA and native SwiftUI (iOS and macOS) and Jetpack Compose (Android) apps consume the same OpenAPI 3.1 and trip-pack contracts.

## Operating Context

Home workstations prepare heavyweight datasets (`scripts/prepare-region.sh` or `/api/operator/regions/acquire`), while low-power vehicle or cabin Linux hosts serve prebuilt collections over local Wi-Fi or `talus.local` mDNS within a small memory and disk budget. Used alongside handheld GPS GPX tracks, USGS 3DEP and AWS Mapzen Terrarium elevation models, BLM Surface Management polygons, USFS Motor Vehicle Use Maps (MVUM), and PDF or Markdown vehicle and trail manuals.

## Capabilities and Constraints

- Zero external runtime calls in the field: no CDN scripts, hosted fonts, external tile requests, or telemetry.
- Content-addressed archives (`PMTiles v3` and `RFC 7946` WGS84 GeoJSON) published atomically by `rename(2)` and served over HTTP `206 Partial Content` byte ranges with strong `ETag`s.
- Versioned `collection.json` staging, activation, and `rollback` (`active` and `previous` symlinks), with optional offline `Ed25519` detached signatures (`.sig`).
- Separate WAL `user.sqlite` store for mutable waypoints, GPX 1.1 tracks, `nosniff` manuals, and expiring trail advisories that persist across collection rollbacks. All saved waypoints and tracks export as one GPX 1.1 file, and an operator can snapshot `user.sqlite` and `jobs.json` into a verified `.tar.gz` backup.
- Multi-stop routing reports per-leg distance and duration plus total ascent and descent; a measure tool reports multi-leg distance and true bearing from map clicks without any network access.
- Narrow operator boundary: `/api/operator/*` mutations require constant-time `TALUS_OPERATOR_TOKEN` authorization (`503` when unconfigured) and never mount or access the host Docker socket.
- Honest access reporting: OpenStreetMap and Valhalla routing do not enforce USFS MVUM vehicle classes, seasonal dates, or emergency closure orders; the interface states source vintages, licenses, coverage edges, and offline companion engines where the user encounters them.

## Brand Commitments

- Name: Talus.
- Mark: `ui/talus.svg` geometric mountain and talus contour icon.
- Voice: Direct, plain operational copy that states facts, limits, and recovery actions without slogans or marketing claims.

## Evidence on Hand

- Quickstart fixture: `scripts/demo.sh` (6.6 MB SHA-256 verified Florence OpenStreetMap PMTiles v3 archive).
- Regional builder and catalog presets (`scripts/prepare-region.sh`): Leadville & Central Rockies CO, San Juan Mountains & Alpine Loop CO, Moab & SE Utah, Colorado Statewide, Utah Statewide, Olympic Peninsula WA, Queenstown & Southern Alps NZ, plus custom WGS84 bounding boxes.
- Verified product renders in `docs/assets/` (`impeccable-daylight-map.png`, `terrain-3d-queenstown.png`, `impeccable-mobile.png`) and synced OpenAPI 3.1 schema (`apps/ios/Sources/TalusPackCore/openapi.json`).
- Open hardware and physical-device field gates are tracked in `ROADMAP.md`. No customer testimonials or commercial pricing exist and none should be invented.

## Product Principles

1. **Verify before publish**: Check complete SHA-256 digests, PMTiles headers, SQLite schemas, and optional Ed25519 signatures before exposing an archive, pack, or collection.
2. **Degrade independently**: An unconfigured or offline companion service (Valhalla, Martin, Kiwix) disables only its own action while maps, overlays, place search, GPX tracks, and saved manuals keep working.
3. **Show data limits in context**: Surface coverage boundaries, source dates, expired advisories, and MVUM routing disclaimers at the point of use.
4. **Stay light on field hardware**: Bound memory, bundle sizes, and polling, and keep mutable field notes separate from immutable map releases.

## Accessibility & Inclusion

- WCAG 2.1 AA contrast (`>= 4.5:1`) in both daylight (outdoor glare) and night-cabin (dark) themes, honoring system `prefers-color-scheme` by default with manual toggle override.
- Full keyboard navigation and shortcuts (`/`, `L`, `D`, `1`–`4`, `Esc`), `prefers-reduced-motion` support, semantic ARIA landmarks and states, and non-overlapping touch targets across `390px` phones, tablets, laptops, and desktops.
