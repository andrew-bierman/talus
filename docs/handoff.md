# Talus handoff

Keep this file current as slices land. The [product brief](product.md), [stack blueprint](stack.md), and [`ROADMAP.md`](../ROADMAP.md) define the acceptance contract; this file records verified engineering state and where to resume.

## Working conventions

- **Default branch**: `main` (Leadville full-workflow milestone merged in `da72a1e` via [PR #4](https://github.com/andrew-bierman/fieldlibrary/pull/4)).
- **Commits & tests**: Use small, imperative gitmoji commit subjects and add focused behavior-level regression tests (with scratch-copy mutation proofs for critical invariants) per [`AGENTS.md`](../AGENTS.md) and [`CONTRIBUTING.md`](../CONTRIBUTING.md).
- **Local CI runner**: Run `bun run check` to execute Go race/vet, Bun/Turborepo/Portless, headless WAN-blocked Chromium, Docker Compose config, iOS OpenAPI/pack contract parity, Android unit tests, and repository hygiene checks locally. Hosted GitHub Actions (`.github/workflows/checks.yaml`) activates automatically when the repository is published.
- **Headless isolation & clean tree**: Keep browser and emulator test harnesses headless (`-no-window`, `DISPLAY`/`WAYLAND_DISPLAY` unset) with external network requests blocked. Never commit acquired datasets, container volumes, compiled binaries, APKs, or `.local-tmp/` artifacts.

## Branding & discovery

Talus is the appliance name (`./talus` CLI, `TALUS_` environment variables, `talus` and `talus-pilot` Compose projects). Opt-in RFC 6762/6763 `talus.local` mDNS advertisement (`-mdns` / `TALUS_MDNS=true`) and explicit LAN IP fallback metadata (`GET /api/discovery`) are implemented (`4364e21`).

## Web explorer architecture

Bun (`bun.lock` only) manages workspace scripts and local asset bundling. The embedded zero-CDN MapLibre GL explorer (`ui/`) supports vector basemaps, 3DEP hillshade, aerial orthoimagery, BLM/MVUM GeoJSON overlays with vintages and legal-access notices, GPX 1.1 tracks/waypoints, geolocation, local trip-pack place search (`GET /api/search`), and local Valhalla routing (`POST /api/route`) (`2793816`). React and TypeScript remain an option if multi-screen corridor planning later warrants a richer client; see the [stack decision](stack.md#web-framework-decision).

## Local development

Use Bun `1.4.5` and Go `1.27.4` (`bun install --frozen-lockfile --ignore-scripts`). Run `bun run dev` to build via Turborepo and start Talus behind Portless at `http://talus.localhost:1355` (`TALUS_DATA` selects a custom library directory). When host `/tmp` space is constrained, set `TMPDIR` to a private `0700` directory with sufficient headroom before running Portless, Gradle, or headless browser suites. Docker Compose verification targets `v5.8.1`.

## Verified Leadville milestone (`main` `da72a1e`)

[`ROADMAP.md`](../ROADMAP.md) tracks live status across `FL-01`..`FL-11`, paired with in-repo Beads state in [`.beads/`](../.beads/README.md) (`bd bootstrap --yes && bd list --all`) and GitHub Issues ([#1](https://github.com/andrew-bierman/fieldlibrary/issues/1), [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2), [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3), [#5](https://github.com/andrew-bierman/fieldlibrary/issues/5)).

1. **Branding, `ROADMAP.md` & Beads (`eed09b6`, `be8aebb`, `a94715b`)**: Minimalist alpine contour icon (`ui/talus.svg`), architecture documentation, `ROADMAP.md`, and git-tracked `.beads/issues.jsonl`.
2. **Capabilities, Search, Routing & Field Explorer UI (`3e33af1`, `2793816`, merged in `d340965`)**:
   - Huma v2 + OpenAPI 3.1 `GET /api/capabilities`, `GET /api/search` (SQLite FTS5 + R-Tree), and `POST /api/route` (Valhalla precision-6 polyline proxy, coverage warnings, and MVUM legality disclaimer), plus raster PMTiles v3 header/metadata inspection (`mvt`/`png`/`jpeg`/`webp`/`avif`, zoom bounds, vintages, roles, and access notes).
   - Embedded explorer upgraded with terrain hillshade + aerial orthoimagery + BLM + MVUM layer controls, provenance/access notices ([`docs/assets/explorer-terrain-search.png`](assets/explorer-terrain-search.png)), place search fly-to pin, interactive Valhalla route planner ([`docs/assets/explorer-imagery-route.png`](assets/explorer-imagery-route.png)), and coverage-edge banner.
   - Verified in isolated WAN-blocked headless Chromium (`bun test scripts/explorer.test.mjs`: `2 pass, 0 fail` across Florence GPX/geolocation and 5-layer Leadville terrain/imagery/search/GPX/coverage-edge/unavailable-routing).
3. **Staged Collections, Authenticated Operator Controls, mDNS & Benchmarks (`4ebe5ea`, `4364e21`, `039588c`, merged in `8241dbc`)**:
   - Versioned `collection.json` manifests and `talus collection list|inspect|build|stage|sync|activate|rollback` (`rsync` + resumable prefix-verified copy across `versions/`, `staging/`, and atomic relative `active`/`previous` symlinks; missing optional dependencies surfaced without breaking map layers).
   - Constant-time `TALUS_OPERATOR_TOKEN` operator routes (`POST /api/operator/collections/{id}/activate`, `POST /api/operator/collections/rollback`, `GET /api/operator/jobs`, `GET /api/operator/services/health` — disabled with `503` when unset), `flock`-locked persistent `jobs.json`, read-only `GET /api/collections` & `GET /api/discovery`, zero host Docker socket access (`TestOpenAPIAndZeroDockerSocketExposure`), and opt-in `talus.local` mDNS responder.
   - Workstation & constrained-appliance benchmark baseline ([`docs/benchmarks.md`](benchmarks.md), `scripts/benchmark.sh`, `scripts/fault-drill.sh` in `039588c` & `0e96213`): `21.03` MiB amd64 / `19.88` MiB arm64 static binaries, `11.58` MiB cold / `21.27` MiB 8-worker concurrent warm RSS inside cgroup v2 (`MemoryMax=256M`, `CPUQuota=200%`, `GOMAXPROCS=2`, `GOMEMLIMIT=128MiB`), sub-millisecond single-client and sub-7 ms concurrent p95 HTTP `Range` & `/api/search` latencies, 2x–3x staged/rollback disk budget, and verified `SIGKILL`, missing-mount `503 -> 200` live re-attach (`TestStorageDisconnectAndLiveReattachRecovery`), and `EFBIG`/unwritable staging isolation drills.
   - Canonical local CI runner (`scripts/check-local.sh` in `422807e` & `4249710`, `bun run check`): 8/8 gates passing (`repo-hygiene`, `beads-hygiene`, `bun-workspace`, `go-suite`, `docker-compose`, `ios-contracts`, `android-unit`, and WAN-blocked `browser-headless` across both pilot and `TALUS_CHECK_SYNTHETIC=1` fresh-clone fixtures).
4. **Native Android Client & Headless KVM Emulator Offline Proof (`eaa7c00`, `1b2fae5`, `ffdb2be`, `b198703`, merged in `7d9efc2`)**:
   - Kotlin `2.4.21`, Jetpack Compose BOM `2026.11.01`, Android SDK `37.1`, AGP `9.3.1`, MapLibre Native `13.8.0`, and `androidx.sqlite:sqlite-bundled:2.7.1` in [`apps/android/`](../apps/android/README.md) (`./gradlew --no-daemon :app:testDebugUnitTest :app:assembleDebug` green).
   - Verified on headless KVM AVD `talus`: downloaded and SHA-256 verified `reference-data/pilot/leadville-trip`, stopped `talus serve`, enabled airplane mode + disabled Wi-Fi/cellular, cold-relaunched `dev.talus.mobile`, and verified `Offline · Airplane mode` status, local `map.pmtiles` MapLibre Native rendering, and local SQLite FTS5 + R-Tree search for `Leadville` ([`docs/assets/android-offline-leadville.png`](assets/android-offline-leadville.png)).
5. **Native iOS Swift 6 Client & Contract Parity (`fa51664`, `bc0295b`, `aac6e9f`, synced in `6dbd946`, merged in `f8b53b1`)**:
   - Swift 6 strict-concurrency `TalusPackCore`, `#if canImport(SwiftUI)` `TalusApp` (`NWBrowser` `talus.local` Bonjour + manual URL fallback, MapLibre Native `UIViewRepresentable`), and `TalusPackCoreTests` in [`apps/ios/`](../apps/ios/README.md).
   - Verified on Linux via `apps/ios/scripts/sync-openapi.sh` and `bun apps/ios/scripts/verify-contracts.mjs` against live `talus openapi` and the Leadville fixture. Native Swift compilation (`swift test`) and iOS Simulator/device playback require a macOS workstation with **Xcode 27.2 (Swift 6.4.2)** per `apps/ios/README.md`.

## Remaining verification & field gates

Tracked unchecked in [`ROADMAP.md`](../ROADMAP.md#8-benchmarks-release-and-field-gates):

1. **Optional physical mini-PC / SBC power & thermal profiling (`FL-04`, `talus-04`)**: Wall-plug DC/AC watts and passive enclosure thermals when target 12V mini-PC or ARM64 SBC hardware is available (`scripts/fault-drill.sh` already covers local cgroup memory/CPU limits and crash/disconnect/exhaustion fault injection).
2. **GitHub-hosted Actions CI (`talus-00`)**: Activates automatically when the repository is published (`bun run check` runs all local gates in the interim).
3. **macOS Xcode 27.2 / iOS Simulator & device gate (`FL-10`, `talus-10b`, Issue #5)**: Native `swift test` and iOS airplane-mode trip-pack playback.
4. **Preparation RAM/scratch & Planetiler evaluation (`FL-02`, `talus-02`, Issue #2)**: Peak resource capture during full vector tile generation.
5. **Two-device WAN-disconnected Leadville field acceptance (`talus-12`, Issues #2 & #3)** and **parked vehicle Wi-Fi / CarPlay / Android Auto trials (`talus-10c`, Issue #5)**.
