# Talus handoff

Keep this file current at every completed slice. The product brief and stack document define the target. This file records where to resume.

## Checkout and working conventions

- Branch: `pilot/leadville`. Private GitHub PR: [andrew-bierman/fieldlibrary#4](https://github.com/andrew-bierman/fieldlibrary/pull/4).
- Andrew requested local verification while hosted CI is unavailable, small gitmoji commits, and strong behavior-level regression tests as features land. Publish to the private repository and merge reviewed PRs when the checks are green. Andrew authorized merging as work lands.
- Keep browser and emulator work headless/isolated (never open windows on Andrew's primary desktop). Use the local terminal for builds and tests.
- Keep acquired datasets, containers' working data, binaries, APKs, and test artifacts out of Git.
- Note on local worktrees: the main checkout (`fieldlibrary/`) still holds an older untracked `apps/android/` WIP scaffold that was incorporated and superseded by the tracked `apps/android/` commit stream (`eaa7c00..b198703`). Remove that untracked `apps/android/` directory before running `git pull --ff-only` in `fieldlibrary/`.

## Branding

Talus is the appliance name. Build and run the `talus` CLI with `TALUS_` configuration. Compose uses `talus` for core and `talus-pilot` for the optional stack. Opt-in `talus.local` mDNS advertisement (`-mdns` / `TALUS_MDNS=true`) and LAN IP fallback discovery (`/api/discovery`) are now implemented (`4364e21`).

## Web UI preference

Bun is the workspace toolchain (`bun.lock` only). The embedded zero-CDN MapLibre explorer (`ui/`) now supports basemap, 3DEP hillshade, aerial orthoimagery, BLM/MVUM overlays with vintages and legal-access notices, GPX 1.1 tracks/waypoints, geolocation, local trip-pack place search (`/api/search`), and local Valhalla routing (`/api/route`) (`2793816`). React and TypeScript remain an option if multi-screen trip planning or catalog management later justifies a richer client; see the [stack decision](stack.md#web-framework-decision).

## Local development and release

Use Bun 1.4.5, Go 1.27.4, and `bun install --frozen-lockfile`. Run `bun run dev` to build through Turborepo and open Talus through Portless at `http://talus.localhost:1355`. Set `TALUS_DATA` for a specific library. Note: if host `/tmp` tmpfs is full, point `TMPDIR` to a `0700` directory on `/home` before running Portless, Gradle, or headless Chromium tests. The Compose verification baseline is v5.8.1 (`.local-tmp/toolchains/docker/cli-plugins/docker-compose`).

## Active full-product run (`pilot/leadville` integrated slices)

[`ROADMAP.md`](../ROADMAP.md) is the canonical checkbox source of truth across `FL-01`..`FL-11`, paired with in-repo Beads tracking in [`.beads/`](../.beads/README.md) (`bd bootstrap --yes && bd list --all`: 11 closed verified items, 2 in-progress hardware/macOS gates, 5 open post-pilot/physical items) and GitHub Issues ([#1](https://github.com/andrew-bierman/fieldlibrary/issues/1), [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2), [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3), [#5](https://github.com/andrew-bierman/fieldlibrary/issues/5)).

All five software workstreams in the [Leadville work plan](plans/003-complete-leadville-field-workflow.md) have been reviewed, integrated, and locally verified:

1. **Branding, `ROADMAP.md` & Beads (`eed09b6`, `be8aebb`, `a94715b`)**: Refined `ui/talus.svg`, elevated `README.md` with architecture diagram and quickstart, created `ROADMAP.md`, and initialized git-tracked `.beads/issues.jsonl`.
2. **Capabilities, Search, Routing & Field Explorer UI (`3e33af1`, `2793816`, merged in `d340965`)**:
   - Huma v2 + OpenAPI 3.1 `GET /api/capabilities`, `GET /api/search` (SQLite FTS5 + R-Tree), and `POST /api/route` (Valhalla precision-6 polyline proxy, coverage warnings, and MVUM legality disclaimer), plus raster PMTiles v3 header/metadata inspection (`mvt`/`png`/`jpeg`/`webp`/`avif`, zoom bounds, vintages, roles, and access notes).
   - Embedded explorer upgraded with terrain hillshade + aerial orthoimagery + BLM + MVUM layer controls, provenance/access notices, place search fly-to pin, interactive Valhalla route planner, and coverage-edge banner.
   - Verified in isolated WAN-blocked headless Chromium (`bun test scripts/explorer.test.mjs`: `2 pass, 0 fail` across Florence GPX/geolocation and 5-layer Leadville terrain/imagery/search/GPX/coverage-edge/unavailable-routing).
3. **Staged Collections, Authenticated Operator Controls, mDNS & Benchmarks (`4ebe5ea`, `4364e21`, `039588c`, merged in `8241dbc`)**:
   - Versioned `collection.json` manifests and `talus collection list|inspect|build|stage|sync|activate|rollback` (`rsync` + resumable prefix-verified copy across `versions/`, `staging/`, and atomic relative `active`/`previous` symlinks; missing optional dependencies surfaced without breaking map layers).
   - Constant-time `TALUS_OPERATOR_TOKEN` operator routes (`POST /api/operator/collections/{id}/activate`, `POST /api/operator/collections/rollback`, `GET /api/operator/jobs`, `GET /api/operator/services/health` — disabled with `503` when unset), `flock`-locked persistent `jobs.json`, read-only `GET /api/collections` & `GET /api/discovery`, zero host Docker socket access (`TestOpenAPIAndZeroDockerSocketExposure`), and opt-in RFC 6762/6763 `talus.local` mDNS responder.
   - Workstation benchmark baseline ([`docs/benchmarks.md`](benchmarks.md), `scripts/benchmark.sh`): `21.03` MiB amd64 / `19.88` MiB arm64 static binaries, `11.66` MiB cold / `16.82` MiB warm RSS, `0.80` ms scan p50, `0.64`–`0.69` ms HTTP `Range` p50, `0.76` ms/op FTS5+R-Tree search, and 2x–3x staged/rollback disk budget.
4. **Native Android Client & Headless KVM Emulator Offline Proof (`eaa7c00`, `1b2fae5`, `ffdb2be`, `b198703`, merged in `7d9efc2`)**:
   - Kotlin `2.4.21`, Jetpack Compose BOM `2026.11.01`, Android SDK `37.1`, AGP `9.3.1`, MapLibre Native `13.8.0`, and `androidx.sqlite:sqlite-bundled:2.7.1` in [`apps/android/`](../apps/android/README.md) (`./gradlew --no-daemon :app:testDebugUnitTest :app:assembleDebug` green).
   - Installed on headless KVM AVD `talus` (`.local-tmp/android`), downloaded and SHA-256 verified `reference-data/pilot/leadville-trip`, stopped `talus serve`, enabled airplane mode + disabled Wi-Fi/cellular, force-stopped and cold-relaunched `dev.talus.mobile`, and verified `Offline · Airplane mode` status, local `map.pmtiles` MapLibre Native rendering, and local SQLite FTS5 + R-Tree search for `Leadville`.
5. **Native iOS Swift 6 Client & Contract Parity (`fa51664`, `bc0295b`, `aac6e9f`, synced in `6dbd946`, merged in `f8b53b1`)**:
   - Swift 6 strict-concurrency `TalusPackCore`, `#if canImport(SwiftUI)` `TalusApp` (`NWBrowser` `talus.local` Bonjour + manual URL fallback, MapLibre Native `UIViewRepresentable`), and `TalusPackCoreTests` in [`apps/ios/`](../apps/ios/README.md).
   - Verified on Linux via `apps/ios/scripts/sync-openapi.sh` and `bun apps/ios/scripts/verify-contracts.mjs --pack reference-data/pilot/leadville-trip` against live `talus openapi` and the Leadville fixture. Native Swift compilation (`swift test`) and iOS Simulator/device playback were **not** executed on this Linux host because neither `swift` nor Xcode is installed; exact **macOS Xcode 27.2 (Swift 6.4.2)** verification commands are documented in `apps/ios/README.md`.

## Integrated release gate receipts & remaining hardware/CI gates

- **Passed on integrated branch**: `go test -race ./...` (`ok talus`, `ok talus/internal/places`), `go vet ./...`, `bun install --frozen-lockfile --ignore-scripts`, `bun run build`, `bun run test:dev` (Turborepo + Portless), Docker Compose v5.8.1 config validation (`compose.yaml`, `compose.pilot.yaml`, `compose.pack.yaml`, `--profile routing`), Android `:app:testDebugUnitTest` + KVM emulator offline proof, iOS `verify-contracts.mjs`, and WAN-blocked headless Chromium `scripts/explorer.test.mjs` (`2 pass, 0 fail`). Note: ungrouped shell sessions without `docker` group membership cannot connect to `/var/run/docker.sock` for live `docker build`/`docker run`, while Compose specs validated cleanly and earlier container `--network none` runs passed (`715e2f9`, `a30a8d6`).
- **Remaining open gates** (tracked unchecked in [`ROADMAP.md`](../ROADMAP.md#8-benchmarks-release--physical-field-gates-fl-04-fl-10-fl-11)):
  1. GitHub-hosted Actions runner billing so `.github/workflows/checks.yaml` runs green on PR #4 (`verify` check currently fails before job execution due to billing).
  2. macOS Xcode 27.2 / Swift 6.4.2 `swift test` and iOS Simulator / physical iPhone offline trip-pack playback (`talus-10b`, Issue #5).
  3. Bounded local Planetiler vector-tile generation and preparation RAM/scratch capture (`talus-02`, `FL-02`).
  4. Physical Raspberry Pi 4/5 & Intel N100/N150 power/thermal/USB-disconnect/power-loss trials (`talus-04`, `FL-04`).
  5. Two-device WAN-disconnected Leadville Wi-Fi field acceptance test (`talus-12`, Issues #2 & #3) and parked 4Runner Wi-Fi / CarPlay / Android Auto trials (`talus-10c`, Issue #5).
