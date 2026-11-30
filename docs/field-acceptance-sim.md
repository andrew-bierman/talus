# Automated two-node WAN-blocked field acceptance simulation

[`scripts/field-acceptance.sh`](../scripts/field-acceptance.sh) automates the multi-step **Home Rig → Field Rig** deployment, standalone WAN-blocked exploration, and interrupted-update recovery workflow from the [product brief](product.md#field-acceptance-test) inside two completely isolated node directories (`home-rig/` and `field-rig/`) on a single workstation or CI runner.

## Reproduce locally

```bash
# Run against the real 5-layer Leadville pilot library + 133-place trip pack when present:
bash scripts/field-acceptance.sh

# Run in self-contained synthetic mode (zero untracked pilot files required, e.g. fresh clone / CI):
TALUS_FIELD_SIM_SYNTHETIC=1 bash scripts/field-acceptance.sh
```

The script automatically selects a short writable `TMPDIR` (falling back to `${XDG_CACHE_HOME:-$HOME/.cache}` when `/tmp` has less than 512 MiB free or exceeds UNIX domain socket path limits), binds ephemeral loopback ports, blocks all non-loopback host resolution in headless Chromium, and tears down every background process and temporary directory on `EXIT`.

## Four-phase acceptance pipeline

| Phase | Node(s) | What is exercised | Acceptance check |
| --- | --- | --- | --- |
| **Phase 1 — Home Rig preparation & serving** | `home-rig/` (`127.0.0.1:PORT_A`) | Assembles the 5-layer Leadville library (Protomaps vector basemap, USGS 3DEP hillshade, USGS aerial orthoimagery, BLM surface management GeoJSON, USFS MVUM roads GeoJSON), verifies the regional trip pack (`map.pmtiles` + `search.sqlite`), builds versioned collection `leadville@2026.11.01`, activates it on Home Rig, and starts `talus serve`. | `GET /health`, `GET /api/library` (5 layers, `unavailable: []`), `GET /api/collections` (`active.key == "leadville@2026.11.01"`), and `services.PACK == "/trip-pack/manifest.json"`. |
| **Phase 2 — Selective transfer to Field Rig** | `home-rig/` → `field-rig/` | Seeds a partial 4,096-byte `pack.partial/map.pmtiles` transfer and runs `talus pack fetch` over HTTP `Range` (`206 Partial Content` + `ETag`), followed by `talus collection sync` (`rsync` with verified-copy fallback) into `field-rig/library/staging/` and atomic `talus collection activate`. | Byte-identical `map.pmtiles` & `search.sqlite`, semantic manifest match, SQLite `PRAGMA quick_check == "ok"` & `user_version == 1`, `talus pack verify`, and `talus verify` on `field-rig/library`. |
| **Phase 3 — Disconnect Home Rig & WAN-blocked Field Rig operation** | `field-rig/` (`127.0.0.1:PORT_B`) + isolated headless Chromium | Terminates Home Rig completely (verifies `PORT_A` refuses connections), boots standalone Field Rig with `TALUS_OPERATOR_TOKEN`, audits HTTP APIs, and drives headless Chromium (`DISPLAY` / `WAYLAND_DISPLAY` unset, `--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"`). | Home Rig unreachable; Field Rig `/health`, `/api/library`, `/api/capabilities` (`basemap`, `terrain`, `imagery`, `overlays`, `search`, `tripPack` all `ready`; `routing` `unconfigured`), `/api/search?q=Leadville`, `/api/collections`, `/api/discovery`, and `/api/operator/services/health` (`401` unauthenticated, `200` with bearer token); MapLibre canvas + overlays + rasters + `Leadville` UI search succeed with **0 external WAN requests**. |
| **Phase 4 — Interrupted `v2` update & cold restart recovery** | `field-rig/` (`127.0.0.1:PORT_C`) | Attempts to sync a byte-corrupted `leadville@2026.11.29` (`v2`) collection (must fail SHA-256 verification), then launches a multi-MB `v2` sync and delivers `SIGKILL` (`kill -9`) mid-copy to both sync and `talus serve`, followed by a cold server restart. | `leadville@2026.11.01` (`v1`) remains `active` and passes `talus verify`; HTTP `206` PMTiles `Range` reads and `/api/search?q=Leadville` succeed immediately after cold boot; `/api/operator/jobs` (`state/jobs.json`) durably records both `succeeded` (`v1`) and `failed` (`v2`) job entries. |

## Observed measurements (2026-11-30)

### Real Leadville pilot run (`bash scripts/field-acceptance.sh`)

| Phase | Elapsed | Measured payload / evidence |
| --- | --- | --- |
| Phase 1: Home Rig prep & serve | `2.29s` | `mode=leadville-pilot`, 5 layers, `v1` bundle `23.57 MB` (`23,569,422 B`) |
| Phase 2: Selective rig transfer | `2.15s` | Resumed HTTP trip pack `2.99 MB` (`2,991,170 B`), `rsync` collection `23.56 MB` (`23,564,614 B`), 7 `Leadville` FTS5 hits |
| Phase 3: Standalone WAN-blocked UI | `3.68s` | Home Rig stopped (`PORT_A` refused), 5 archives served, 7 search hits, `35` local Field Rig requests / **`0` WAN requests** |
| Phase 4: Interrupted `v2` & recovery | `1.84s` | Cold restart active `leadville@2026.11.01`, `4` persisted jobs in `jobs.json` (`1` failed `v2` corruption recorded) |
| **Total end-to-end run** | **`10.55s`** | **`4/4` phases `PASS`** |

### Fresh-clone synthetic run (`TALUS_FIELD_SIM_SYNTHETIC=1 bash scripts/field-acceptance.sh`)

| Phase | Elapsed | Measured payload / evidence |
| --- | --- | --- |
| Phase 1: Home Rig prep & serve | `0.52s` | `mode=synthetic`, 5 layers, `v1` bundle `374.8 KB` (`374,765 B`) |
| Phase 2: Selective rig transfer | `0.37s` | Resumed HTTP trip pack `169.0 KB` (`169,028 B`), `rsync` collection `370.0 KB` (`370,021 B`), 3 `Leadville` FTS5 hits |
| Phase 3: Standalone WAN-blocked UI | `1.67s` | Home Rig stopped, 5 archives served, 3 search hits, `17` local Field Rig requests / **`0` WAN requests** |
| Phase 4: Interrupted `v2` & recovery | `0.54s` | Cold restart active `leadville@2026.11.01`, `4` persisted jobs in `jobs.json` (`1` failed `v2` corruption recorded) |
| **Total end-to-end run** | **`3.99s`** | **`4/4` phases `PASS`** |

## Scope vs. physical two-host Wi-Fi acceptance gate

### What this simulation proves in software

- Complete filesystem and process isolation between Home Rig and Field Rig: Field Rig serves exclusively from transferred `field-rig/library` and `field-rig/pack` bytes after Home Rig is shut down.
- Resumable HTTP `Range` (`206 Partial Content` + `ETag`) trip-pack transfer and `rsync`/staged collection promotion with full SHA-256 and SQLite `quick_check` verification.
- Zero external network dependencies in the embedded MapLibre GL JS + PMTiles explorer across vector basemap, 3DEP hillshade, aerial imagery, BLM/MVUM overlays, and FTS5/R-Tree place search under strict DNS/resolver WAN blocking.
- Atomic active-collection preservation (`leadville@2026.11.01`) and durable `jobs.json` failure reporting across both SHA-256 corruption and mid-transfer `SIGKILL` + cold restart.

### What still requires physical two-host / vehicle field hardware

- **Real 802.11 LAN / travel-router transport**: Multicast `talus.local` mDNS discovery across AP client-isolation settings, DHCP lease churn, and physical Wi-Fi throughput/packet loss between a separate cabin/vehicle appliance and an uncached phone, tablet, or laptop.
- **Physical storage & power path**: Real USB-SSD block-device brownout/unplug behavior under 12V vehicle power and live GPS fix acquisition outside cell coverage.
