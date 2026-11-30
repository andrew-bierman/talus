# Hardware and operational baseline (`FL-04`)

This document records reproducible local appliance measurements from [`scripts/benchmark.sh`](../scripts/benchmark.sh) against the Leadville pilot dataset (`reference-data/pilot`) and separates what is proven on the development workstation from the remaining physical field-hardware gates.

## Reproduce locally

```bash
scripts/benchmark.sh
```

`scripts/benchmark.sh` builds static `linux/amd64` and `linux/arm64` Talus binaries inside an isolated scratch workspace, packages two versioned Leadville collections (`2026.11.01` and `2026.11.29`), exercises staging, activation, HTTP serving, HTTP `Range` tile reads, and SQLite FTS5 + R-Tree search, prints a JSON report to stdout, and removes all temporary files on exit.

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
| `talus` static binary (`linux/arm64`) | 20,848,927 bytes (19.88 MiB) | Cross-compiled zero-CGO binary for ARM64 field SBCs / travel appliances. |
| Server cold ready RSS (`VmRSS`) | 11,936 KiB (11.66 MiB) | Serving active Leadville collection + `/trip-pack/*` + operator API. |
| Server warm RSS (`VmRSS`) | 17,224 KiB (16.82 MiB) | After 100 `/api/library` scans and 400 HTTP `Range` tile/header reads. |

### Latency profile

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

## Remaining physical hardware gates (`FL-04` / `FL-10`)

Workstation benchmarks establish software memory bounds, zero-CGO portability, and local I/O behavior on NVMe storage, but they do **not** substitute for owned field hardware verification:

1. **Low-power mini-PC and ARM64 SBC execution**: Re-run `scripts/benchmark.sh` and the optional Martin/Kiwix/Valhalla Compose profile on the target 12V mini-PC (e.g., Intel N100) and ARM64 SBC (e.g., Raspberry Pi 5) to measure slower single-core `modernc.org/sqlite` latency, Valhalla route latency, idle/peak wattage on DC power, and passive thermal throttling inside an enclosure.
2. **Physical USB SSD surprise disconnect (`EIO`)**: Automated tests verify missing directories (`503 Service Unavailable`), corrupted staging bytes, and read-only/write-exhausted staging directories (`TestCollectionStagingWriteFailureLeavesActiveIntact`), keeping the active pointer untouched. Actual USB block-device yank under active `pread` traffic and clean systemd/Compose recovery on remount still require a physical external SSD test.
3. **Hard power cut during staging**: Collection staging writes to `staging/`, `fsync`s files and parent directories, and promotes `previous` and `active` via atomic `rename(2)` over relative symlinks. Validating ext4/XFS journal replay on the actual USB SSD controller across an ungraceful 12V power pull remains a physical bench test.
4. **Wi-Fi multicast filtering in vehicle hotspots**: Local mDNS (`-mdns` / `TALUS_MDNS=true`) advertises `talus.local` (`A`, `AAAA`, `_http._tcp.local.` `PTR`/`SRV`/`TXT`), while `/api/discovery` exposes explicit LAN IP fallback URLs for phone hotspots and travel routers that drop UDP 5353 multicast or enable AP client isolation. Verify end-to-end discovery from physical iOS and Android devices on the rig's actual travel router.
