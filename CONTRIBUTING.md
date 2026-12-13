# Contributing to Talus

Thank you for helping improve Talus! Talus is built as a self-hosted offline geographic appliance where integrity, honest failure reporting, and zero hidden cloud dependencies come first.

Please read [`AGENTS.md`](AGENTS.md), the [product brief](docs/product.md), and [`ROADMAP.md`](ROADMAP.md) before opening a pull request.

---

## Toolchain Baseline

| Surface | Version | Purpose |
| --- | --- | --- |
| **Go** | `1.27.4` (`CGO_ENABLED=0`) | Appliance server, CLI, OpenAPI 3.1 contract, and pure-Go SQLite (`modernc.org/sqlite`) |
| **Bun** | `1.4.5` (`bun.lock` only) | Workspace scripts, Turborepo (`2.11.13`), Portless (`0.18.1`), and local browser asset bundling |
| **Docker Compose** | `v5.8.1` | Hardened read-only container validation (`compose.yaml`, `compose.pilot.yaml`, `compose.pack.yaml`) |
| **Android** *(optional)* | JDK 21+, Kotlin `2.4.21`, AGP `9.3.1`, SDK `37.1` | Native Jetpack Compose client (`apps/android/`) |
| **iOS** *(optional, macOS)* | Xcode `27.2`, Swift `6.4.2` | Native SwiftUI & `TalusPackCore` client (`apps/ios/`) |

> **Package manager rule:** Always use `bun` (`bun install --frozen-lockfile --ignore-scripts`). Never commit `package-lock.json`, `yarn.lock`, or `pnpm-lock.yaml`.

---

## Local Development Loop

```sh
# 1. Install workspace dependencies and build the static binary + embedded UI
bun install --frozen-lockfile --ignore-scripts
bun run build

# 2. Optional: import the 6.6 MB Florence OpenStreetMap demo archive
scripts/demo.sh

# 3. Run Talus behind Portless at http://talus.localhost:1355
bun run dev
```

When changing Go Huma API schemas (`internal/server/api.go`, `capabilities.go`, `search_api.go`, `routing_api.go`, `operator.go`), re-sync the iOS OpenAPI contract and run the contract verifier:

```sh
./apps/ios/scripts/sync-openapi.sh
bun apps/ios/scripts/verify-contracts.ts
```

---

## Testing & Verification Standards

1. **Behavior-level regression tests**: Exercise real CLI, HTTP, and UI entry points against temporary directories and representative PMTiles, GeoJSON, and SQLite fixtures. Cover both the happy path and the corruption, truncation, concurrency, missing-engine, or permission-failure modes that put field reliability at risk.
2. **Scratch-copy failure proof**: When adding a critical integrity, auth, or safety test, deliberately break the protected check in a temporary scratch copy to verify the test fails for the expected reason before committing.
3. **Headless & offline browser/emulator tests**: Browser (`tests/integration/explorer.test.ts`, `tests/e2e/`) and Android emulator suites must run headlessly (`-no-window`, `DISPLAY`/`WAYLAND_DISPLAY` unset) with external WAN traffic blocked so tests never open visible desktop windows or depend on internet access.
4. **Run the canonical local check suite before opening a PR**:

   ```sh
   bun run check
   ```

   `bun run check` executes repository hygiene checks, `go vet ./...`, `go test -race ./...`, `bun run build`, `bun run test:dev`, headless browser checks (when Chromium is installed), Docker Compose config validation, iOS contract parity, and Android unit tests (when `ANDROID_HOME` and JDK 21 are available).

---

## Commit & Pull Request Conventions

- **Gitmoji subjects**: Start every commit subject with a gitmoji and a short, imperative summary:
  - `✨ Add ...` (new user-facing capability)
  - `🐛 Fix ...` (bug fix)
  - `✅ Test ...` (test coverage)
  - `📝 Update ...` (documentation / roadmap / handoff)
  - `🔐 Harden ...` (security / auth boundary)
  - `📦 ...` / `🗺️ ...` / `📱 ...` (packaging, geographic recipes, mobile clients)
- **Keep Git lean**: Never commit acquired datasets (`*.pmtiles`, `*.zim`, `*.osm.pbf`, `*.tif`), container working directories, compiled Go binaries, APKs, Dolt databases, or `.local-tmp/` scratch files.
- **One canonical path**: When migrating configuration, APIs, or storage layouts, update callers, scripts, tests, and docs together and remove superseded code paths.
- **Keep tracking current**: Update [`ROADMAP.md`](ROADMAP.md), [`docs/handoff.md`](docs/handoff.md), and `.beads/issues.jsonl` (`bd export -o .beads/issues.jsonl`) when completing a tracked milestone.

By submitting a contribution, you agree that your work is licensed under the [Apache License, Version 2.0](LICENSE).
