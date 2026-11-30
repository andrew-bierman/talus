# Talus handoff

Keep this file current at every completed slice. The product brief and stack document define the target. This file records where to resume.

## Checkout and working conventions

- Branch: pilot/leadville. Existing private GitHub PR: andrew-bierman/fieldlibrary#4.
- Andrew requested local verification while hosted CI is unavailable, small gitmoji commits, and strong behavior-level regression tests as features land. Publish to the private repository and merge reviewed PRs when the checks are green. Andrew authorized merging as work lands.
- Keep browser work on the isolated Arch CUA desktop. Use the existing local terminal for builds and tests.
- Keep acquired datasets, containers' working data, binaries and test artifacts out of Git.

## Branding

Talus is the appliance name. Build and run the talus CLI with TALUS_ configuration. Compose uses talus for core and talus-pilot for the optional stack. The repository remote and existing data layouts were retained. The proposed talus.local name requires future opt-in mDNS discovery.

## Web UI preference

Bun is the workspace toolchain. React and TypeScript are an option if the trip planner and download workflows justify a richer client. The current explorer still uses the embedded MapLibre UI. See the [stack decision](stack.md#web-framework-decision).

## Local development and release

Use Bun 1.4.5, Go 1.27.4, and bun install --frozen-lockfile. Run bun run dev to build through Turborepo and open Talus through Portless at http://talus.localhost:1355. Set TALUS_DATA for a specific library. The Compose verification baseline is v5.8.1. The local pilot was rebuilt and restarted with the workspace-local plugin at .local-tmp/toolchains/docker/cli-plugins/docker-compose. The developer URL is separate from the Compose deployment and planned talus.local mDNS endpoint. Run bun run test:dev for the real proxy and bundled asset smoke test. The release checkpoint passed that test, the full Go race suite, vet, Bun audit, Compose validation, the Docker image build, and pack verification and search in a container with networking disabled. GitHub hosted CI remains unavailable, so this does not represent a hosted CI pass.

The [stack baseline](stack.md#stable-toolchain-baseline) records current stable SwiftUI and Jetpack Compose targets for the first native projects.

## Active full-product run

[`ROADMAP.md`](../ROADMAP.md) is the canonical checkbox source of truth across `FL-01`..`FL-11`, paired with in-repo Beads tracking in [`.beads/`](../.beads/README.md) (`be8aebb`, `bd bootstrap --yes && bd list --all`), Talus contour branding + architecture README (`eed09b6`), and open GitHub Issues ([#1](https://github.com/andrew-bierman/fieldlibrary/issues/1) for `FL-09`/`FL-11` engines and operator controls, [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2) for `FL-01`..`FL-03` and `FL-07` Colorado terrain/aerial/search/explorer, [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3) for `FL-04`..`FL-06` and `FL-08` staged collections and field hardware recovery, and [#5](https://github.com/andrew-bierman/fieldlibrary/issues/5) for `FL-10` native offline playback). Note: unattended sessions can list GitHub issues (`gh issue list`) without prompting, while `gh issue create`/`edit` requires interactive approval; update `.beads/issues.jsonl` (`bd export -o .beads/issues.jsonl`) and `ROADMAP.md` on every landed slice.

The [Leadville work plan](plans/003-complete-leadville-field-workflow.md) guides the remaining feature work. Reproducible USGS 3DEP hillshade and aerial PMTiles preparation landed in `a6aadc0` ([`docs/terrain.md`](terrain.md)). The explorer previews local GPX tracks, routes and waypoints and supports browser geolocation (`1ca7afe`). Its isolated Chrome regression passed with WAN requests blocked. Terrain and imagery imports passed in a separate five-layer pilot library at `.local-tmp/pilot/field-library`. Local search/routing/capability APIs (`explorer-api`), staged collections and authenticated operator controls (`collections-ops`), and native Android/iOS clients (`android-native`, `ios-native`) are in active worktree development. PR #4 is open and its hosted verify check still fails before execution due to GitHub billing. Local checks remain the verification path while billing is unavailable.

## Current slice

The Leadville pilot can share a trip pack from an opt-in HTTP route. The receiving Talus CLI resumes partial files, checks the published bytes and exposes the pack only after verification. The existing regional PMTiles and SQLite search formats are unchanged.

- Search index: 9df96c3. Pack CLI and Docker packaging: 715e2f9.
- Local inputs: reference-data/pilot/library and .local-tmp/pilot/places/pois.geojson. The point export came from reference-data/pilot/routing/leadville.osm.pbf using Osmium.
- Generated pack: reference-data/pilot/leadville-trip. Independent verified copy: .local-tmp/pilot/leadville-trip-independent. The pack contains the original 2,920,747-byte map and a 69,632-byte search database with 133 named places. SQLite quick_check returned ok and a search in the copied pack returned Leadville. Go race tests and vet passed, the local Compose image built, and verification and search worked in a container with networking disabled. Bind the pack read-only and run as its owner for that container test because the pack directory is private by default. A CLI regression covers same-size source corruption, absence of partial output, and a successful retry. Removing the digest comparison in a scratch copy made that test fail. The full race suite and vet passed locally.
- The [transfer runbook](trip-pack.md#transfer-between-devices) covers core and Compose. The local Compose pilot is configured with compose.pack.yaml. The most recent receiving path is recorded in .local-tmp/pilot/received-pack-location. Both files matched the source by cmp. The downloaded pack returned Leadville with container networking disabled. The received PMTiles archive also rendered from a separate Talus server in isolated Chrome with WAN requests blocked. Screenshot: .local-tmp/received-leadville.png. The automated test truncates a real HTTP response, requires the byte range on retry, rejects same-size corruption, and checks a destination that appears during transfer.
- Remaining field milestone: [download and use the pack from native clients off the rig](https://github.com/andrew-bierman/fieldlibrary/issues/5). This Linux host has no Xcode or attached phone. A workspace-local Android SDK and KVM emulator are available. The current browser and network-disabled Docker proofs exercise the pack format and search, but do not verify native rendering.

## Existing proof

The Compose pilot already serves Leadville PMTiles, BLM and MVUM overlays, Martin, Kiwix and Valhalla. The embedded web UI rendered in isolated Chrome with non-loopback requests blocked. Hardware benchmarks, a second-device field test, terrain and imagery, and managed engine lifecycle remain open. See the [pilot runbook](leadville-pilot.md) and [stack](stack.md).
