# Hardware and operational baseline (`FL-04`)

This document records reproducible local appliance measurements from [`scripts/benchmark.sh`](../scripts/benchmark.sh) and constrained-appliance / fault-injection drills from [`scripts/fault-drill.sh`](../scripts/fault-drill.sh) against the Leadville pilot dataset (`reference-data/pilot`).

## Reproduce locally

```bash
scripts/benchmark.sh
bun run drill:faults
bash scripts/profile-prep.sh
```

All three scripts run inside isolated temporary workspaces (automatically falling back to short cache paths when `/tmp` is constrained), print structured JSON receipts to stdout, and clean up all temporary files on exit. See [`docs/preparation.md`](preparation.md) for the stage-by-stage `FL-02` preparation, Planetiler evaluation, Ed25519 manifest signing, and `FL-11` online backup/restore measurements (`57.3 MiB` peak RSS for 5-layer + FTS5/R-Tree pack build in `517 ms`; `13.22 MiB` compressed full-appliance backup restored cold in `1.68 s`).

## Measured workstation baseline (2026-11-29)

### Host environment

| Attribute | Value |
| --- | --- |
| Architecture | `x86_64` |
| CPU | AMD Ryzen 5 7640HS w/ Radeon 760M Graphics (6C / 12T) |
| System memory | 25.2 GiB |
| Kernel | Linux 7.2.15-1-omarchy |
| Go / Bun toolchain | Go 1.27.4 (`CGO_ENABLED=0 -trimpath`), Bun 1.4.5 |
| Dataset | `leadville-pilot` (3 map archives + 133-place `leadville-trip` pack) |

### Binary footprint and resident memory

| Metric | Value | Notes |
| --- | --- | --- |
| `talus` static binary (`linux/amd64`) | 22,054,482 bytes (21.03 MiB) | Includes embedded web explorer, MapLibre GL JS, PMTiles JS, Huma OpenAPI, and pure-Go `modernc.org/sqlite`. |
| `talus` static binary (`linux/arm64`) | 20,848,927 bytes (19.88 MiB) | Cross-compiled zero-CGO binary for ARM64 field appliances. |
| Server cold ready RSS (`VmRSS`) | 11,936 KiB (11.66 MiB) | Serving active Leadville collection + `/trip-pack/*` + operator API. |
| Server warm RSS (`VmRSS`) | 17,224 KiB (16.82 MiB) | After 100 `/api/library` scans and 400 HTTP `Range` tile/header reads. |

### Single-client latency profile

| Operation | p50 | p95 | Mean / Benchmark | Notes |
| --- | --- | --- | --- | --- |
| `GET /api/library` inventory scan (100x) | 0.802 ms | 2.022 ms | 0.950 ms | Reads `active` symlink and archive manifests without hashing payloads. |
| PMTiles header HTTP `Range` (`0-16383`, 200x) | 0.691 ms | 1.293 ms | 0.765 ms | HTTP 206 `ETag`-tagged range read over loopback. |
| PMTiles tile HTTP `Range` (`16384-49151`, 200x) | 0.641 ms | 1.360 ms | 0.762 ms | Direct `http.ServeContent` `pread` without buffering whole archives. |
| In-process SQLite FTS5 + R-Tree search (`Leadville`) | — | — | 0.764 ms/op (`7,178 B/op`, `122 allocs/op`) | `BenchmarkLeadvillePackSearch` (`modernc.org/sqlite`, read-only URI, bbox filter). |
| Cold CLI `talus pack find` (`Leadville`, 20x) | 7.698 ms | 10.857 ms | 7.258 ms | Includes full process spawn, read-only SQLite open, FTS5 + R-Tree query, and JSON output. |
| Full `talus verify` CLI (10x) | 1,116.94 ms | 2,521.66 ms | 1,393.37 ms | Full SHA-256 + RFC 7946 coordinate validation across 2,246 BLM polygons (14.2 MB GeoJSON), MVUM, and PMTiles; run only at stage/activate/verify time, never on the request path. |

### Collection staging and rollback storage budget

| Lifecycle phase | Disk bytes (`du -sb`) | Multiplier vs single collection | Notes |
| --- | --- | --- | --- |
| Single active collection (`v1` active) | 20,742,172 bytes (19.78 MiB) | 1.00x | `versions/leadville@2026.11.01` + `active` symlink. |
| Peak during first staged update (`v1` active + `v2` in `staging/`) | 41,484,361 bytes (39.56 MiB) | 2.00x | `staging/leadville@2026.11.29` verified before atomic symlink flip. |
| Post-activation with rollback retained (`v2` active + `v1` in `versions/`) | 41,484,390 bytes (39.56 MiB) | 2.00x | Instant atomic rollback (`previous -> versions/leadville@2026.11.01`). |
| Subsequent staged update (`v1` previous + `v2` active + `v3` in `staging/`) | ~62.2 MiB | 3.00x | Operators sizing USB SSD volumes should budget **3x active collection size** (active + rollback target + incoming staging workspace). |

## Constrained-appliance & fault-injection baseline (`bun run drill:faults`)

Because field deployments run on modest 2-core appliances and removable storage rather than unrestricted workstations, `scripts/fault-drill.sh` exercises Talus inside a Linux cgroup v2 scope (`MemoryMax=256M`, `CPUQuota=200%`) combined with `GOMAXPROCS=2` and `GOMEMLIMIT=128MiB`:

| Drill / Metric | Observed result | Verification |
| --- | --- | --- |
| Constrained cold ready RSS | 11,864 KiB (11.59 MiB) | Served inside `MemoryMax=256M`, `CPUQuota=200%`, `GOMAXPROCS=2`, `GOMEMLIMIT=128MiB`. |
| Constrained warm RSS under 8 concurrent workers | 21,448 KiB (20.95 MiB) | 560 concurrent requests (400 HTTP `Range` 32 KiB reads + 160 `/api/search` FTS5 + R-Tree queries), 0 errors. |
| Concurrent HTTP `Range` tile read latency (8 workers, 400x) | p50 6.312 ms · p95 11.444 ms · mean 6.583 ms | HTTP 206 verified byte-length responses under 2-CPU quota. |
| Concurrent `/api/search` FTS5 + R-Tree latency (8 workers, 160x) | p50 9.676 ms · p95 19.314 ms · mean 10.716 ms | Read-only `modernc.org/sqlite` queries against `leadville-trip/search.sqlite`. |
| Surprise storage disconnect & live re-attach | **PASS** | Unmounting/removing the library path returns clean HTTP `503` (`/health`, `/api/library`) and `status: "unavailable"` on `/api/operator/services/health` without crashing; re-attaching restores HTTP `200` immediately on the same process (`TestStorageDisconnectAndLiveReattachRecovery`). |
| Mid-stage write exhaustion (`EFBIG` / read-only remount) | **PASS** | Kernel write-size cap (`ulimit -f 64`, 32 KiB) and read-only `staging/` (`TestCollectionStagingWriteFailureLeavesActiveIntact`) abort staging cleanly with `EFBIG`/`file too large`, leave `staging/` clean and `v1` serving intact, and record a `failed` job in `jobs.json`. |
| Digest-mismatch rejection (bit-flipped `v2` archive) | **PASS** | Corrupting a byte in-place inside a `v2` `.pmtiles` payload (preserving file size) causes `talus collection stage` to abort with SHA-256 checksum mismatch, leaves `staging/` clean and `v1` active & healthy (`/health` `200`, `talus verify` green), and records the failed `stage` job in `jobs.json`. |
| Deterministic sudden power-cut (`SIGKILL`) mid-sync & mid-serve | **PASS** | Throttling `rsync --bwlimit=2048` in a `setsid` process group until `>= 64 KiB` of partial payload is in-flight, then delivering simultaneous `SIGKILL` (`exit 137`) to sync and `talus serve`, preserves `leadville@2026.11.01` intact on cold restart, reconciles the orphaned `"running"` CLI job to `"failed"` on retry (zero stale `"running"` jobs remaining), and resumes `leadville@2026.11.29` cleanly to active. |
| Collection rollback (CLI & token-gated HTTP operator API) | **PASS** | Verifies `talus collection rollback` restores `v1`, re-promotes `v2` via token-gated `POST /api/operator/collections/leadville@2026.11.29/activate`, confirms unauthenticated `POST /api/operator/collections/rollback` returns `401`, verifies token-gated HTTP rollback restores `v1` (`GET /api/collections` active + `talus verify` green), and confirms both `cli` and `operator-api` rollback jobs in `jobs.json`. |

## Optional physical hardware profiling

Software memory limits, cgroup CPU caps, crash-safe staging, and mount-loss recovery are verified locally above. Optional physical bench measurements when target field hardware is attached:

1. **DC power draw and enclosure thermals**: Measure 12V wall/battery wattage and passive enclosure temperatures on an Intel N100 mini-PC or ARM64 SBC while Valhalla, Martin, Kiwix, and Talus serve concurrently.
2. **Block-layer controller power pull**: Validate physical USB-SSD ext4/XFS journal replay across a hard 12V relay cut and verify travel-router multicast forwarding (`talus.local` vs LAN URL fallback in `/api/discovery`) inside the vehicle.
