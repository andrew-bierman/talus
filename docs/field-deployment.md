# Field deployment and offline operations

Use the same artifact formats and service endpoints at home and in the field. Build and stage datasets at home, then run a serving-only profile on the field machine. Add routing and geocoding when the selected region has compatible indexes and the device has measured headroom. An existing laptop, NAS or mini PC is the first reference host. Test a Pi before specifying new hardware.

## Hardware and power

| Candidate | First workload | What to validate |
| --- | --- | --- |
| Raspberry Pi 4, 4 GB | Browser-facing PMTiles and a small Kiwix collection on USB SSD | ARM64 images, USB power and SSD stability, cold cache throughput, startup without WAN |
| Raspberry Pi 5, 4–8 GB | Same workload with USB SSD or PCIe M.2 HAT and NVMe | 5 V / 5 A supply availability, active cooling, enclosure temperature, recovery after power loss |
| Radxa ROCK 5 or Orange Pi 5 family | Alternate ARM64 server, with storage selected per board revision | Linux image maintenance, NVMe boot, Wi-Fi AP support, upstream images and thermals |
| Intel N100/N150 or fanless industrial PC | Static archives plus regional routing and search | Real system idle/load watts, NVMe slots, cooling, firmware power-on after AC loss and validated input supply |
| Existing laptop or low-power Ryzen PC | Development, optional local browser kiosk, regional preprocessing | Suspend behavior, automatic start, peak memory and scratch during regional builds |
| NAS | Bulk storage and fixed home serving | Container architecture, bind mounts, filesystem semantics, existing services and permissions |
| Android phone or tablet | Browser client, GPS source or supervised server experiment | Cold boot without interaction, process survival while screen is off, simultaneous storage and charging, hotspot and reception with WAN absent |

Raspberry Pi specifies an approximately 15 W supply for Pi 4 and recommends a 27 W supply for Pi 5. Pi 5 limits downstream USB budget to 600 mA with a 3 A supply and supports 1.6 A with 5 A. Check the source's advertised 5 V profile and cable rating, since a high wattage printed on the supply does not guarantee 5 V / 5 A. Intel's 6 W N-series processor base power is a CPU specification. Measure power at the input with storage and networking attached. [Raspberry Pi hardware](https://www.raspberrypi.com/documentation/computers/raspberry-pi.html), [Raspberry Pi USB PD note](https://pip-assets.raspberrypi.com/categories/685-app-notes-guides-whitepapers/documents/RP-009856-WP-1-USB%20Power%20delivery%20on%20Raspberry%20Pi%205.pdf), [Intel N-series brief](https://cdrdv2-public.intel.com/763908/n-series-processors-product-brief.pdf), [Radxa ROCK 5 documentation](https://docs.radxa.com/en/rock5), [Orange Pi 5](http://www.orangepi.org/html/hardWare/computerAndMicrocontrollers/details/Orange-Pi-5.html).

For home builds, start with existing hardware. Allocate internal NVMe scratch and keep large raw downloads and finished archives on bulk storage. Measure size and peak scratch on one regional build before extrapolating or buying a 20 TB drive. For a portable build, allocate SSD capacity for active data, the largest replacement set, staging and filesystem headroom. For example, a 120 GB active library and 60 GB staged replacement require at least 180 GB before logs, system files or headroom. The exact allocation depends on whether old versions stay on the portable server.

Keep GPS and cellular optional. GPS can come from a client, and WAN from a separate router or tether. Check the modem SKU and carrier bands if a deployment adds cellular. For vehicle trials use hardware rated for the intended input and installation, test graceful shutdown and restart with the actual supply, and verify that the SSD and Wi-Fi recover over repeated cycles. Record enclosure temperature at sustained load. Linux remains the baseline for unattended servers. Android foreground service and boot rules materially constrain an import/sync daemon, and manufacturer power management adds device-specific behavior. [Android foreground service changes](https://developer.android.com/develop/background-work/services/fgs/changes), [Android 15 behavior changes](https://developer.android.com/about/versions/15/behavior-changes-15).

### Reproducible field benchmark

Capture the same archive checksums, OS, image versions, client and test region for ARM64 and x86-64. Record cold-start time, peak RSS per service, system idle/load watts, enclosure temperature, SSD free space, and median/p95 request latency for PMTiles range requests, the first map view and a repeat pan/zoom. Run the first view with fresh browser state, one client and three simultaneous clients. Repeat against wired Ethernet and the intended hotspot. Measure regional route query, geocoding and offline article search separately when those services are present. Use a WAN-disconnected router and capture any public DNS or asset requests.

Measured workstation and constrained-cgroup baselines against the Leadville pilot dataset are recorded in [`docs/benchmarks.md`](benchmarks.md) and reproduced locally with [`scripts/benchmark.sh`](../scripts/benchmark.sh) and `bun run drill:faults` ([`scripts/fault-drill.sh`](../scripts/fault-drill.sh)):

- **Static zero-CGO binaries**: `21.03 MiB` (`linux/amd64`) and `19.88 MiB` (`linux/arm64`).
- **Constrained appliance serving** (`MemoryMax=256M`, `CPUQuota=200%`, `GOMAXPROCS=2`, `GOMEMLIMIT=128MiB`): `11.59 MiB` cold ready RSS and `20.95 MiB` warm RSS across 8 concurrent workers (400 HTTP `Range` 32 KiB tile reads at p50 `6.31 ms` / p95 `11.44 ms` and 160 SQLite FTS5 + R-Tree `/api/search` queries at p50 `9.68 ms` / p95 `19.31 ms`, zero errors).
- **Storage staging multiplier**: `2.00x` active collection size during initial staged update and post-activation rollback retention, and `3.00x` when staging a third release while keeping active and previous versions on disk.
- **Automated fault-injection coverage** (`bun run drill:faults`): surprise storage disconnect and live re-attach (`503 -> 200`), mid-stage write exhaustion (`EFBIG`), bit-flipped SHA-256 digest mismatch rejection, deterministic mid-transfer `SIGKILL` (`rsync --bwlimit`) plus cold restart and resumable promotion, and CLI + token-gated HTTP collection rollback.

**Remaining physical-hardware validation gates** (not yet measured on target low-power field units):

1. **Wall-plug / 12V DC power draw (watts)** at idle and sustained concurrent load with USB/NVMe SSD and travel router attached.
2. **Passive enclosure thermals** during extended map, routing, and reference-serving load inside a parked vehicle or sealed case.
3. **Physical 12V hard power-pull recovery** verifying SSD controller flush behavior and ext4/XFS journal replay across repeated relay cuts.

## Transport and recovery

| Mechanism | Fit | Boundary |
| --- | --- | --- |
| Removable SSD or rsync over SSH | First implementation, deliberate field exports and local transfers | Use a staging directory on the destination filesystem and preserve partial transfers. Promote only after the entire release verifies. |
| Syncthing | Later opt-in background replication over a home LAN or VPN | Share selected region folders, publisher send-only and field inbox receive-only. Folder sync is not a release transaction. Keep the inbox outside the live library and import after verification. |
| rclone copy | Optional object storage and remote seed copies | Run checks against a release manifest. Avoid treating copy or sync as an atomic multi-file activation. |
| Restic | Backup manifests, personal content and irreplaceable artifacts | Check repository health and rehearse restoring into a fresh library. Keep optional regenerable datasets on a separate policy. |

Use region and version as the selection unit. A publisher produces a manifest with relative paths, byte lengths, SHA-256 hashes, provenance, release and format versions, and any required reader compatibility. Accept only regular files under the staging root. Treat checksums as integrity evidence and require a trusted source or a separately authenticated manifest for authenticity. Transfer into an inbox and activate atomically within the library filesystem after checking hashes, compatibility and any smoke probes. Keep the prior working version until the replacement serves successfully. Use explicit sender and receiver storage paths and a volume marker so a missing external drive cannot redirect large writes to the system disk. Copy SQLite-based files in a closed or consistently snapshotted state. Keep mutable personal notes and tracks outside shared dataset release trees. [rsync manual](https://download.samba.org/pub/rsync/rsync.1), [Syncthing folder types](https://docs.syncthing.net/users/foldertypes.html), [Syncthing configuration](https://docs.syncthing.net/users/config.html), [rclone check](https://rclone.org/commands/rclone_check/), [Restic documentation](https://restic.readthedocs.io/).

Test interruption during transfer, a bad digest, disk exhaustion, missing drive, crash during staging/serving, and rollback — all locally automated by `bun run drill:faults` in [`scripts/fault-drill.sh`](../scripts/fault-drill.sh) (missing mountpoint `503 -> 200`, `EFBIG` write exhaustion, bit-flipped SHA-256 digest mismatch, deterministic mid-transfer `SIGKILL` + cold restart, and CLI/HTTP rollback). Run offline OS reboot, crash immediately after activation, and restoring an old release after clearing the app index as manual field checks on target hardware. In each case inspect the last verified map from a second client, then verify that progress and the error are visible in `state/jobs.json` or `/api/operator/jobs`. A resumed HTTP download needs a matching source validator or a restart to avoid combining bytes from different upstream versions. Discovery can start with a DHCP reservation and displayed address or QR code. Add optional mDNS after testing clients and segmented networks. Keep admin access private, serve guest browsing read-only, and avoid publishing private routes or documents on guest networks.

## Operator workflow runbook

The commands below assume a home preparation host builds and signs versioned collection bundles, and a field appliance serves from an external SSD mounted at `/mnt/talus-ssd` (`LIBRARY=/mnt/talus-ssd/library`, `STATE=/mnt/talus-ssd/state`). Run `talus` from your installed binary path.

### 1. Build and sign a versioned collection (home host)

Generate an offline Ed25519 publisher keypair once (keep `.key` off the field rig; copy `.pub` to the field rig):

```bash
talus keygen -out ./keys/publisher
```

Build a self-verifying collection directory from a prepared flat library (and optional verified trip pack), then sign `collection.json` (`collection.json.sig`):

```bash
talus collection build \
  -from-library ./prepared/library \
  -pack ./prepared/leadville-trip \
  -id leadville \
  -version 2026.11.29 \
  -title "Leadville Corridor" \
  -vintage 2026-11-29 \
  -source "https://build.protomaps.com/20261129.pmtiles" \
  -license "ODbL-1.0" \
  -attribution "OpenStreetMap, BLM, USFS" \
  -out ./releases/leadville@2026.11.29

talus collection sign \
  -key ./keys/publisher.key \
  ./releases/leadville@2026.11.29

# Record total release size before transferring to the field SSD
du -sh ./releases/leadville@2026.11.29
```

### 2. Verify mountpoint, volume marker, and disk headroom, then stage via `rsync` (field host)

Before transferring or staging a release, confirm `/mnt/talus-ssd` is actually mounted and carries its volume marker (preventing accidental writes to the system root disk), and verify sufficient free capacity:

- **2x–3x** active collection size when staging directly from a separate transfer volume (`2x` for active + rollback or active + staging; `3x` when staging a new release while retaining both active and `previous` rollback targets).
- **3x–4x** peak capacity when first copying the bundle into an on-SSD `/mnt/talus-ssd/inbox/` directory (`+1x` for the inbox copy alongside active, staging, and optional `previous` rollback target). Remove the inbox copy after activation to reclaim that `1x`.

```bash
# Guard against an unmounted SSD redirecting large writes to the system disk
mountpoint -q /mnt/talus-ssd && test -f /mnt/talus-ssd/.talus-volume && df -h /mnt/talus-ssd
```

You can also enforce the volume marker directly inside `talus` via `-volume-marker` (or `TALUS_VOLUME_MARKER=/mnt/talus-ssd/.talus-volume`): `collection stage` and `collection sync` refuse to create staging directories or copy bytes when the marker file is absent, and perform a preflight filesystem free-space check (`statfs`, subtracting already-transferred bytes in `.partial` on resume) before writing. Passing `-volume-marker` (or `TALUS_VOLUME_MARKER`) to `talus serve` also ensures `/health`, `/api/library`, `/api/collections`, `/archives/*`, and `/api/operator/services/health` return `503` / `unavailable` even if an unmounted mountpoint leaves an empty directory on the root disk.

If syncing from a home workstation over SSH first, copy the release bundle into a non-live inbox on the SSD with resumable `rsync`, then stage with signature verification:

```bash
rsync -a --partial --inplace --progress \
  home-host:/srv/talus/releases/leadville@2026.11.29/ \
  /mnt/talus-ssd/inbox/leadville@2026.11.29/
```

Stage directly into `/mnt/talus-ssd/library/staging/` using `talus collection sync` (defaults to `rsync --partial --inplace --no-links` when `rsync` is installed, with automatic fallback to resumable Go copy) or `talus collection stage`:

```bash
# Resumable rsync-backed staging with Ed25519 signature and volume-marker verification
talus collection sync \
  -library /mnt/talus-ssd/library \
  -state /mnt/talus-ssd/state \
  -volume-marker /mnt/talus-ssd/.talus-volume \
  -method rsync \
  -pubkey /etc/talus/publisher.pub \
  /mnt/talus-ssd/inbox/leadville@2026.11.29

# Equivalent single-pass copy staging (lock-protected .stage-* temp workspace reclaimed on restart after crashes)
talus collection stage \
  -library /mnt/talus-ssd/library \
  -state /mnt/talus-ssd/state \
  -volume-marker /mnt/talus-ssd/.talus-volume \
  -pubkey /etc/talus/publisher.pub \
  /mnt/talus-ssd/inbox/leadville@2026.11.29
```

Add `-activate` to either command to promote atomically once verification succeeds, or keep staging and activation separate so you can inspect first.

### 3. Inspect, activate, clean up inbox, and roll back via CLI

```bash
# List installed (active/previous) and staged collections
talus collection list -library /mnt/talus-ssd/library

# Verify SHA-256 digests, bounds, dependency status, and Ed25519 signature before promotion
talus collection inspect \
  -library /mnt/talus-ssd/library \
  -pubkey /etc/talus/publisher.pub \
  leadville@2026.11.29

# Atomically move from staging/ -> versions/ and flip the active symlink (retaining previous)
talus collection activate \
  -library /mnt/talus-ssd/library \
  -state /mnt/talus-ssd/state \
  leadville@2026.11.29

# Re-verify the active collection on disk and reclaim the on-SSD inbox copy
talus verify -library /mnt/talus-ssd/library
rm -rf /mnt/talus-ssd/inbox/leadville@2026.11.29

# Atomically restore the previous verified collection if a release misbehaves
talus collection rollback \
  -library /mnt/talus-ssd/library \
  -state /mnt/talus-ssd/state
```

### 4. Token-authenticated HTTP operator workflow

Start the field server with `TALUS_OPERATOR_TOKEN` set (operator mutation and diagnostic routes return `503` when unset, `401` when missing, and `403` when invalid):

```bash
export TALUS_OPERATOR_TOKEN="$(openssl rand -hex 24)"
export TALUS_VOLUME_MARKER="/mnt/talus-ssd/.talus-volume"
talus serve \
  -library /mnt/talus-ssd/library \
  -state /mnt/talus-ssd/state \
  -listen 0.0.0.0:8090
```

Operate remotely over the private LAN/VPN:

```bash
export TALUS_URL="http://127.0.0.1:8090"

# 1. Inspect active, previous, and staged collections (read-only, no token required)
curl -fsS "$TALUS_URL/api/collections"

# 2. Check library readiness, active collection, configured sidecars, and mDNS/LAN URLs
curl -fsS \
  -H "Authorization: Bearer $TALUS_OPERATOR_TOKEN" \
  "$TALUS_URL/api/operator/services/health"

# 3. Verify and atomically promote a staged or installed collection
curl -fsS -X POST \
  -H "Authorization: Bearer $TALUS_OPERATOR_TOKEN" \
  "$TALUS_URL/api/operator/collections/leadville@2026.11.29/activate"

# 4. Roll back atomically to the previous verified collection
curl -fsS -X POST \
  -H "Authorization: Bearer $TALUS_OPERATOR_TOKEN" \
  "$TALUS_URL/api/operator/collections/rollback"

# 5. Audit stage, sync, activate, and rollback history from state/jobs.json
curl -fsS \
  -H "Authorization: Bearer $TALUS_OPERATOR_TOKEN" \
  "$TALUS_URL/api/operator/jobs"
```

### 5. Failure and recovery procedures

| Incident | Expected behavior | Operator recovery steps |
| --- | --- | --- |
| **Interrupted transfer (`SIGKILL`, SSH drop, power loss during `sync`)** | Active collection (`active` symlink) is untouched; partial bytes remain isolated in `staging/<id>@<ver>.partial` with `.manifest.lock`. | Re-run the exact same `talus collection sync` command against the same source bundle. Once the lock is acquired, Talus reconciles any orphaned `"running"` CLI job for that target to `"failed"`, resumes remaining bytes in `.partial`, re-verifies every SHA-256 digest, and promotes only after full verification passes. If switching to a different manifest for the same version key, remove the stale `.partial` directory first. |
| **Digest or signature mismatch** | `stage -pubkey`, `sync -pubkey`, and `inspect -pubkey` enforce Ed25519 signature verification; `stage`, `sync`, and `activate` verify SHA-256 artifact digests against `collection.json`, abort without modifying `active`, refuse to publish the corrupt candidate, and record a `failed` job with the mismatch reason in `state/jobs.json`. | Inspect `/api/operator/jobs` (or `state/jobs.json`) to identify the failing artifact path, confirm `active` is still healthy with `talus verify -library /mnt/talus-ssd/library`, remove any leftover `staging/<id>@<ver>.partial` directory (`rm -rf /mnt/talus-ssd/library/staging/<id>@<ver>.partial`), re-transfer with `rsync -a --checksum --inplace` (or remove the corrupt inbox copy first), and re-run `talus collection sync -pubkey /etc/talus/publisher.pub ...`. |
| **Surprise storage disconnect (USB cable bumped / SSD unmounted)** | Running `talus serve` stays up without panicking and immediately returns HTTP `503` on `/health` and `/api/library`, and `status: "unavailable"` (`libraryReady: false`) on `/api/operator/services/health`. | Reconnect and remount the SSD at the same mount path (`/mnt/talus-ssd`). Confirm `/health` returns HTTP `200` (no server restart required) and run `talus verify -library /mnt/talus-ssd/library` to verify filesystem integrity after mount recovery. |
| **Storage exhaustion (`ENOSPC` / `EFBIG` / read-only remount)** | Staging fails mid-write, temp staging workspaces are cleaned up or left outside `active`, `active` stays intact, and a `failed` job is appended to `state/jobs.json` (when state volume remains writable). | Free disk space on the SSD (remove unused inbox bundles, stale `staging/*.partial` workspaces, or obsolete `versions/` entries other than `active` and `previous`), verify `df -h /mnt/talus-ssd` shows `>= 2x–3x` headroom, run `talus verify -library /mnt/talus-ssd/library`, and retry `talus collection sync`. |

## Remaining hardware gates (issue #3)

Two gates in [issue #3](https://github.com/andrew-bierman/talus/issues/3) cannot be closed from a workstation: they need the target low-power hardware, an external power meter, and a real power cut. Every other condition in that issue is already covered by `scripts/fault-drill.sh`, which exercises interrupted transfer, missing storage, digest mismatch, storage exhaustion and restart against a running rig and records the result as a JSON receipt.

### Wall-plug draw and enclosure thermals

Software can only read what the kernel exposes. A battery, board or GPU power rail is **not** wall-plug draw: it excludes the CPU, storage, PSU conversion loss and peripherals. `scripts/field-power-thermal.sh` therefore tags every reading with its kind and records an externally metered value separately, so a board reading can never be reported as wall draw.

```sh
# 1. Meter the rig's 12V DC or wall draw with a real meter under field load.
# 2. Record the metered value alongside the software readings.
scripts/field-power-thermal.sh \
  --label "leadville-rig-12v" \
  --duration 300 --interval 5 \
  --wall-watts 18.4 \
  --wall-watts-source "inline watt meter, 12V DC at the inlet" \
  --output ~/.cache/talus-power-receipt.json
```

The receipt reports the minimum, maximum and mean per sensor over the sampling window, and its `note` field states that `board-watts` readings are kernel rails rather than wall draw. A receipt with `"wallWatts": null` records that no external meter was used and is **not** a power sign-off.

### 12V hard power-pull and USB-SSD disconnect journal replay

`scripts/fault-drill.sh` simulates a power cut with `SIGKILL`, which leaves the page cache and the filesystem consistent. A real 12V pull or a yanked USB-SSD cable does not: the filesystem must replay its journal on the next mount. That step needs a person and a physical rig.

1. Stage and activate a collection on the field SSD, then record the active version:
   ```sh
   talus collection list -library /mnt/talus-ssd/library -state /mnt/talus-ssd/state
   talus collection inspect -library /mnt/talus-ssd/library -state /mnt/talus-ssd/state
   talus verify -library /mnt/talus-ssd/library
   ```
2. Start a transfer that is still in flight, then **cut power** at the 12V inlet. Do not use the shutdown button and do not unmount cleanly.
3. Restore power and boot normally. The filesystem must replay its journal on the first mount.
4. After the reboot, confirm the rig returns with the previous collection intact and the interrupted transfer resumable:
   ```sh
   talus serve -library /mnt/talus-ssd/library -state /mnt/talus-ssd/state -listen 127.0.0.1:8090
   curl -fsS http://127.0.0.1:8090/health
   talus verify -library /mnt/talus-ssd/library
   talus collection list -library /mnt/talus-ssd/library -state /mnt/talus-ssd/state
   ```
   The active collection must still verify, any interrupted job must be reconciled to `failed` in `state/jobs.json`, and re-running the same `talus collection sync` command must resume and promote once the incoming copy verifies.
5. Repeat with the USB-SSD cable disconnected mid-transfer instead of a power cut. `/health` must return HTTP `503` while the SSD is absent and HTTP `200` after it is re-attached, with no restart of `talus serve`.

Attach the power receipt, the `state/jobs.json` ledger and the post-reboot `talus verify` output to issue #3.

## Knowledge

Integrate Kiwix Serve first and link the reader from the library. Support an existing Kiwix base URL or an opt-in local container that reads a mounted ZIM collection. Record archive title, language, release date, source URL, archive size and per-content license. Pick a small localized Wikivoyage or Wikipedia subset to prove the flow before curating larger archives. Kiwix documents full replacement updates for ZIM, so budget space for active and replacement archives. Test reading and search with WAN disconnected. Keep external links explicit, since their targets can require internet access. For personal PDFs use the browser viewer and attachment download; EPUB can initially be opened in an existing reader. Store cached forecasts with source issue time and expiry and present expired data as historical. Treat hotspot management and offline AI as optional integrations. Internet-in-a-Box and Fyr are useful comparisons for hotspot and guest discovery, with Kiwix providing an independent reader and file format. [Kiwix catalog and ZIM flavors](https://get.kiwix.org/en/solutions/catalog/), [Kiwix local network serving](https://get.kiwix.org/en/faq-items/how-can-i-access-kiwix-content-on-my-local-network/), [Internet-in-a-Box source](https://github.com/iiab/iiab), [Fyr source](https://github.com/hexagon/fyr).

## Vehicle and client compatibility

Start with a phone or tablet on a server LAN and a parked kiosk. A direct HDMI screen requires a separate verified touch interface such as USB HID. A standalone Android box may also run a browser, subject to verifying WebGL, local addresses, hotspot access and cold boot on that exact SKU. Treat these as normal clients and keep server storage independent of them. Provide an HTTP fallback for basic offline browsing on an isolated LAN. If browser geolocation or service workers are required, plan HTTPS that remains trusted and resolvable while offline.

OsmAnd publishes both custom raster map documentation and CarPlay support, including locally downloaded route coverage. Treat custom LAN tiles on the projected screen as an experimental compatibility test, since the paired features establish neither simultaneous operation nor offline reachability. Native CarPlay navigation needs the Apple entitlement and platform-compliant navigation UI. Native iOS local network access is a separate permission. Android Auto uses the Android for Cars App Library templates and an app-controlled map surface. Android Automotive OS is another deployment target. Android boxes running ordinary apps can be tested independently of projection. QField is a useful offline project client to test with standard GIS exports. [OsmAnd raster sources](https://osmand.net/docs/user/plugins/online-map/), [OsmAnd CarPlay](https://osmand.net/docs/user/navigation/car-play/), [OsmAnd Android Auto](https://osmand.net/docs/user/navigation/auto-car/), [Apple CarPlay developer guide](https://developer.apple.com/download/files/CarPlay-Developer-Guide.pdf), [Apple local network privacy](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy), [Android navigation templates](https://developer.android.com/design/ui/cars/guides/app-types/navigation-apps), [QField documentation](https://docs.qfield.org/).

In the test vehicle (for example, a 4Runner), verify a LAN raster tile and actual server logs with an empty client cache. Test wired projection first where supported, then wireless projection and the standalone box separately. Run with WAN disabled, clear caches between runs, and check named host and numeric IP access, permission denial and recovery, engine restart, route recalculation and fallback to downloaded client data. Run the browser checks while parked. Record the head unit firmware, phone OS, app and box versions. No in-vehicle compatibility has been demonstrated here.
