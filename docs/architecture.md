# Product and architecture

Talus serves overlanders who prepare a geographic library at home and take a selected trip collection into the field. The [product brief](product.md) defines the home-to-field workflow and the acceptance test for a usable offline release.

## Build and integrate

Build the inventory, provenance, publishing workflow and client experience as a standalone project. Use Atlas as the reference for optional engine management and connect existing Atlas instances through standard endpoints. Talus should own the full operator experience for managed services: explain a capability, provision it, show its health and storage use, update it, and recover it. Martin supplies TileJSON and XYZ, Kiwix serves ZIM, and Valhalla builds and serves routing graphs. Operators can run these engines through the optional reference deployment or connect their own servers. Contribute generic fixes upstream as shared engineering needs surface. Maparr overlaps on downloads and library management. The distinct opportunity is serving rights-aware regional collections from standard portable artifacts. TerraSys demonstrates a richer lifecycle and requires software reuse rights to be clarified first. See the [source comparison](upstream.md).

| Boundary | Reference | Next proof |
| --- | --- | --- |
| Prepare | Local import with optional expected digest | Reviewed dataset recipe and resumable acquisition |
| Publish | Immutable PMTiles and JSON sidecar | Regional collections with staged rollback |
| Serve | Go HTTP ranges, optional Martin and Kiwix, and a Valhalla routing profile | Managed-versus-external configuration and shared health reporting |
| Explore | MapLibre basemap with independent agency overlay controls and provenance | Terrain, imagery and source-specific inspection |
| Replicate | Portable directory structure | Resumable transfer and checksum-gated promotion |

## Technology choice

Go covers streaming, file publication and HTTP ranges with its standard library and builds without a runtime dependency. Caddy fits a static-serving or TLS edge role. A Caddy-only reference would need another process for inventory and manifest semantics. Martin is appropriate once XYZ or wider formats are required. Rust has a comparable distribution story and may fit native GIS processing. Elixir/Phoenix is most attractive if durable job orchestration becomes a core workload and Atlas integration dominates. Python fits one-off GDAL or provider processing. Reevaluate before committing to a durable job store.

Keep PMTiles for single-file delivery, MBTiles for client and preparation workflows, COG for source rasters, GeoPackage or GeoParquet for portable vectors, and ZIM for knowledge. Keep routing graphs and geocoder indexes engine-owned. Partition by geography and vintage and budget peak space for the active and staged artifacts. Delay automatic garbage collection and multi-region deduplication until usage justifies them.

## Operator boundary and experience

An operator CLI writes the library. A read-only browser service exposes a fixed set of routes. The container has a read-only root and library mount, without access to host service controls. Protect the library with filesystem ownership and a dedicated mount. Hashes detect drift relative to a trusted manifest. Establish origin with publisher signatures or digests where available. A future web administration surface needs authentication, roles, constrained worker storage, acquisition policy, quotas, and an audit trail.

Give users coverage, source authority, currency, rights and disk footprint before acquisition. Surface ready, incoming, stale and failed resources with a concrete retry or verification action. Keep the explorer centered on the map and distinguish land ownership, legal access and advisories. Use fullscreen browser mode for kiosk scenarios.

## Milestones

1. Prove the Florence archive path end to end. The observed 6,601,156 bytes apply to this sample.
2. Prepare a bounded Colorado collection with basemap, public lands, MVUM, terrain and limited-resolution imagery. Record input, output, peak scratch, elapsed time, and memory. Establish exact rights and access semantics per layer.
3. Remove WAN while retaining local Wi-Fi and open the map from a separate client. Read a local ZIM, route, geocode, and repeat after staging a new release. Measure latency, RSS, throughput, and failure recovery on existing hardware before choosing new equipment.
4. Validate selective promotion, then prioritize browser administration and native clients based on pilot usage. See the [field protocol](field-deployment.md).

Groundwork packages Swift website crawl and archive primitives for offline reading. It is a potential companion for field references and a source of ideas for archive provenance, with no shared server runtime required. Preserve standard interfaces for PackRat and other clients.

## Runtime internals

- **Single static binary**: One `CGO_ENABLED=0` Go binary serves content-addressed PMTiles v3 archives, WGS84 GeoJSON overlays, offline Noto Sans SDF fonts, and the embedded React PWA over HTTP `206 Range` requests.
- **Offline 3D terrain and rasters**: `scripts/prepare-region.sh` and `/api/operator/regions/acquire` build Terrarium RGB 3D elevation DEMs, multidirectional hillshade, 20 m contours, and aerial imagery from USGS 3DEP or global AWS Mapzen DEMs.
- **Portable trip packs**: Slicing a bounding box or buffered GPX route produces a `trip-pack/` directory (`map.pmtiles`, SQLite FTS5 and R-Tree `search.sqlite`, and `manifest.json`) with resumable HTTP `Range` downloads and Ed25519 signature checks.
- **Local search, routing, and user data**: Local search queries `search.sqlite`, optional routing proxies Valhalla `overland_4x4` with multi-stop legs and ascent or descent totals, and `user.sqlite` stores waypoints, GPX tracks, PDF or Markdown manuals, and advisories exported through `GET /api/user/export.gpx`.
- **Optional local assistant**: `POST /api/assistant/ask` gathers context from the search index and `user.sqlite`, then asks a Gemma 4 model through an Ollama server on loopback. It is off unless `TALUS_OLLAMA_URL` is set ([details](assistant.md)).
- **Atomic collection updates**: Versioned `collection.json` releases stage, activate, and roll back through `active` and `previous` symlinks without interrupting open map readers.
- **Token-gated operator controls**: Region acquisition, collection switches, archive or pack deletion, and `user.sqlite` backups require `TALUS_OPERATOR_TOKEN` and never mount the host Docker socket.

## System diagram

```mermaid
flowchart LR
    subgraph home["Home / preparation"]
        CLI["talus CLI<br/>(operator)"]
        SRC["Source datasets<br/>USGS 3DEP, BLM, MVUM, OSM"]
    end
    subgraph rig["Rig (single Go binary, CGO_ENABLED=0)"]
        HTTP["HTTP server<br/>206 Range, OpenAPI 3.1"]
        COLL["Collections<br/>stage / verify / activate / rollback"]
        PACK["Trip packs<br/>slice, sign, serve"]
        SEARCH["search.sqlite<br/>FTS5 + R-Tree"]
        USER["user.sqlite<br/>waypoints, GPX, notes"]
        ASSIST["Assistant<br/>Ollama loopback only"]
    end
    subgraph engines["Optional engines (external)"]
        MARTIN["Martin (XYZ / TileJSON)"]
        KIWIX["Kiwix (ZIM)"]
        VALH["Valhalla (routing)"]
    end
    subgraph field["Field clients (offline)"]
        WEB["Web PWA (MapLibre)"]
        IOS["iOS / macOS (SwiftUI)"]
        AND["Android (Compose)"]
    end
    SRC --> CLI --> COLL
    COLL --> HTTP
    PACK --> HTTP
    SEARCH --> HTTP
    USER --> HTTP
    ASSIST --> HTTP
    HTTP --> MARTIN & KIWIX & VALH
    HTTP --> WEB & IOS & AND
    IOS & AND --> PACK
```

The rig is the only writer of the library. Clients never write back to it
except through the token-gated operator API and the user-data endpoints.

## Crash-recovery and locking invariants

These invariants are what make a power cut, a killed process, or a failed
write safe. Each is exercised by a named test in `internal/server/`.

1. **Verify before you point.** A collection is fully verified (manifest,
   digests, sizes) before any `active`/`previous` symlink moves
   (`activateCollection` in `collection.go`). A failed candidate leaves the
   live collection untouched.
2. **Point with one rename.** Pointer changes go through `atomicSymlink`:
   create the new link beside the old one, `fsync` the directory, then rename
   over it. Readers therefore see either the old or the new target, never a
   half-written link.
3. **Two-rename swaps are recoverable.** Replacing a live directory takes
   two renames (live copy set aside as `.replaced-*` / `.prev-*`, replacement
   moved in). On the next start, `recoverInterruptedSwaps`
   (`crash_recovery.go`) restores a set-aside copy when the live name is
   missing and discards it when the live name is present. A crash between
   the renames loses nothing.
4. **Staging is invisible until verified.** Work happens in `staging/`
   (`.stage-*`, `.partial` workspaces) and is only promoted after
   `checkStagingDiskSpace` and digest checks pass. A write failure (for
   example `EFBIG` or a read-only mount) aborts staging, leaves `staging/`
   clean, and records a `failed` job in `jobs.json`.
5. **Locks are kernel `flock`s, so death releases them.** `lockLibrary`
   serializes activate/rollback across the server and CLI; the server
   claims `server.lock` in `claimStateDir` before reconciling jobs. A
   `SIGKILL` therefore never leaves a stale lock — the next process takes
   over and reconciles any `running` job to `failed`.
6. **Locked staging is live staging.** `makeLockedStaging` creates a
   directory and `flock`s it; recovery removes only *unlocked* staging
   directories (`removeUnlockedStagingDir`). A running slice, pack, or
   restore is never deleted out from under its owner.
7. **The active collection is never the only copy.** Activation keeps
   the previous verified version in `versions/` and points `previous` at
   it, so rollback is a re-verified pointer swap, not a re-download.
   Budget **3x** the active collection's size (active + rollback target +
   incoming staging) when sizing removable storage.
8. **Storage loss degrades, it does not crash.** If the library mount
   disappears, `/health` and `/api/library` return `503` and the operator
   health endpoint reports `unavailable`; re-attaching the mount
   restores `200` on the same process.

## Multi-pack offline playback flow

A trip pack is a self-contained directory (`map.pmtiles`, `search.sqlite`,
`manifest.json`, Ed25519 signature) that a client downloads once and then
uses with the rig off.

1. **Discover.** The client lists packs from `GET /api/packs` (or the
   `/trip-pack/manifest.json` for a single pack) and picks one. The
   manifest is capped (64 KiB on the native clients) so a truncated or
   hostile manifest cannot exhaust memory.
2. **Stage, never write live.** Downloads land in a sibling `.partial`
   directory, not in the pack's final location. A client that dies
   mid-download leaves the previously active pack untouched.
3. **Resume by byte offset.** Transfers use HTTP `Range: bytes=<offset>-`
   and require `206 Partial Content` with a matching `Content-Range`.
   A `200` fallback restarts from zero instead of appending to a partial
   file. The server side mirrors this with resumable `.partial` copies and
   `rsync` in `syncCollection`.
4. **Verify before activation.** The client checks the SHA-256 digest
   (and the manifest signature) over the staged bytes. Only then does it
   `fsync` and atomically `rename` the staged directory into place.
5. **Switch by pointer, not by copy.** Installed packs live under
   `packs/<packId>/`; the client keeps an `active` pointer and switches
   between verified packs with one pointer change. The active pack is
   protected from deletion while it is the active one.
6. **Play back offline.** With the rig disconnected (airplane mode), the
   client renders PMTiles locally, searches `search.sqlite` (FTS5 + R-Tree),
   and records GPX tracks entirely on-device. Switching packs re-points
   the active pack; it does not re-download anything.

## Bounded cache and memory-budget architecture

The server is designed to run on a 2-core appliance with 256 MiB of RAM
(see the constrained-appliance drill in [benchmarks.md](benchmarks.md)).

- **Derived values are cached, payloads are not.** `fileCache[T]`
  (`file_cache.go`) memoizes digests, PMTiles metadata, entry manifests,
  and pack manifests keyed by path. Each cache is capped at
  `maxFileCacheEntries` (4096) entries with least-recently-used eviction,
  so a library that grows for months cannot grow memory without bound.
- **Cache hits are validated, not trusted.** Every lookup re-stats the
  file and compares a full identity (device, inode, size, mtime, ctime).
  A changed file reloads; a value computed while the file was changing is
  not remembered. Concurrent requests for the same uncached path coalesce
  onto a single load, while distinct paths load concurrently.
- **The request path streams.** Tile and archive reads use HTTP `206`
  `Range` requests with `pread` (`http.ServeContent`), so a 100 MiB archive
  costs one 32 KiB buffer, not a whole-file allocation. Full SHA-256
  verification runs at stage/activate/verify time, never per request.
- **Parallelism is capped.** Verification and acquisition fan out to at
  most `min(4, GOMAXPROCS)` workers. The operator sets `GOMEMLIMIT`
  (the fault drill uses `128MiB` under a `MemoryMax=256M` cgroup with
  `GOMAXPROCS=2`); the binary itself sets no memory limit, so the same
  binary runs on a workstation or a field appliance.
- **Measured budget.** Cold RSS is about 11.7 MiB and warm RSS about
  16.8 MiB on the Leadville pilot; under the constrained drill, warm RSS
  stays near 21 MiB with 560 concurrent requests and zero errors. See
  [benchmarks.md](benchmarks.md) for the full tables.

## Operational playbooks

These are the verified recovery procedures; each maps to a drill or test
rather than to operator memory.

- **Power cut during staging or sync:** restart the server. Recovery
  restores any set-aside live directory, removes unlocked staging, and
  reconciles stale `running` jobs to `failed`. Re-run `talus collection
  sync` to resume from the `.partial` workspace; already-transferred
  files are not re-sent.
- **Power cut during activation:** the `active` symlink is either the old
  or the new target (single rename). If the new target is missing, the
  next start restores the set-aside copy. Verify with `talus verify`
  before driving on it.
- **Storage unmounted mid-serve:** clients see `503` / `unavailable`,
  not a crash. Re-attach the mount; the same process serves again. Do
  not restart the server first — a restart is only needed if the mount
  itself is damaged.
- **Digest mismatch on stage:** the candidate is rejected, `staging/` is
  left clean, and the live collection keeps serving. Re-stage from the
  source; do not hand-edit the staged file.
- **Rollback:** `talus collection rollback` (or the token-gated operator
  API) re-verifies the `previous` collection and swaps the pointers. If
  rollback is refused, both pointers already name the good collection.
- **Assistant not answering:** check `TALUS_OLLAMA_URL` is set and
  loopback-only, that Ollama is running, and that a `gemma4:e2b` or
  `gemma4:e4b` model is installed. The endpoint returns `503` rather than
  a wrong answer when the assistant is off, degraded, or busy.

## Repository layout

```text
main.go                 Go entrypoint embedding compiled ui/ assets
internal/
  server/               CLI, HTTP server, OpenAPI 3.1 handlers, PMTiles library, collections, operator jobs, mDNS
  places/               SQLite FTS5 and R-Tree offline place search index
apps/
  web/                  React 19 + TypeScript offline PWA (src/features/{map,trips,library,rig}/, src/components/, src/lib/)
  ios/                  SwiftUI app for iOS 18+ and macOS 15+ plus TalusPackCore
  android/              Kotlin + Jetpack Compose + MapLibre Native app
packages/
  web-assets/           Local bundler for MapLibre GL JS, PMTiles, and Noto Sans SDF glyphs
tests/
  integration/          Portless dev proxy and headless browser integration tests
  e2e/                  WAN-blocked headless Chromium end-to-end journeys
scripts/                Region builder, local check gates, fault drills, visual QA
docs/                   Architecture, trip-pack spec, regional prep, field deployment, release checklist
```
