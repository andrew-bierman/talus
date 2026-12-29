# Repeatable preparation, signed manifests, and backup (`FL-02` / `FL-11`)

Home preparation converts authoritative upstream geospatial extracts into compact, self-verifying artifacts before transferring them to a storage-constrained field appliance. Keep raw downloads and scratch workspaces outside Git.

## Preparation pipeline overview

| Recipe / Script | Inputs | Outputs | Role |
| --- | --- | --- | --- |
| [`scripts/leadville.sh`](../scripts/leadville.sh) | Dated Protomaps build, BLM SMA ArcGIS FeatureServer, USFS EDW MVUM MapServer, Kiwix ZIM | `leadville.pmtiles` (2.92 MB), `land.geojson` (14.19 MB), `mvum.geojson` (631.7 KB), Wikivoyage ZIM (272.5 MB) | Bounded vector basemap, agency access overlays, and travel reference. |
| [`scripts/terrain.sh`](../scripts/terrain.sh) | USGS 3DEP 1 arc-second GeoTIFF (`n40w107`), USGS `USGSImageryOnly` z13 tiles (or retained crops) | `elevation-30m.tif` (2.73 MB), `aerial-z13.tif` (12.30 MB), `hillshade.pmtiles` (1.22 MB), `aerial.pmtiles` (1.60 MB), `SHA256SUMS` | Quantitative Float32 DEM crop plus display hillshade (PNG z9–z12) and orthoimagery (JPEG z9–z13). |
| `talus pack build` | Regional basemap archive + OSM `pois.geojson` | `manifest.json`, `map.pmtiles`, `search.sqlite` (FTS5 + R-Tree) | Portable offline pack shared to native Android/iOS clients and `/api/search`. |
| `talus collection build` + `sign` | Verified 5-layer library + optional trip pack + Ed25519 `.key` | `collection.json`, `collection.json.sig`, content-addressed archives | Versioned, cryptographically signed deployment unit for `stage` / `sync` / `activate`. |
| [`scripts/profile-prep.sh`](../scripts/profile-prep.sh) | Pilot or synthetic inputs | Structured JSON resource & backup/restore report | Captures input/output bytes, kernel peak child RSS (`wait4`), scratch high-water mark, and cold restore proof. |

## Measured `FL-02` preparation resource profile

Reproduce locally at any time:

```bash
bash scripts/profile-prep.sh
# Or force synthetic fresh-clone fixtures when reference-data/ is absent:
TALUS_PREP_SYNTHETIC=1 bash scripts/profile-prep.sh
```

Observed on the reference `x86_64` workstation (AMD Ryzen 5 7640HS, Go 1.27.4, `go-pmtiles` v1.31.2) against the 5-layer Leadville pilot inputs:

| Stage | Input bytes | Output bytes | Peak scratch footprint | Peak child RSS | Elapsed time | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| **1. Raster verification & ingest** (`hillshade.pmtiles` + `aerial.pmtiles`, retained crops 15,029,994 B) | 2,824,376 B (2.69 MiB) | 2,825,724 B (2.70 MiB) | 2,827,447 B (2.70 MiB) | 40,152 KiB (39.21 MiB) | 112.78 ms | Runs full `scripts/terrain.sh` GDAL rebuild automatically when `gdalwarp`/`gdaldem` are on `PATH`, or verifies retained crops + `pmtiles verify` + `talus import` when GDAL runs in a container. |
| **2. 5-layer library ingest + trip-pack build** (basemap, hillshade, aerial, BLM, MVUM + 133 OSM POIs) | 20,693,972 B (19.74 MiB) | 23,565,099 B (22.47 MiB) | 23,568,180 B (22.48 MiB) | 58,676 KiB (57.30 MiB) | 517.13 ms | Includes SHA-256 verification, RFC 7946 polygon bounds scan across 2,246 BLM features, and `modernc.org/sqlite` FTS5 + R-Tree index creation. |
| **3. Versioned collection build + Ed25519 sign & stage** | 23,565,099 B (22.47 MiB) | 23,570,388 B (22.48 MiB) | 47,144,562 B (44.96 MiB) | 60,172 KiB (58.76 MiB) | 2,158.48 ms | `keygen`, `pack sign`, `pack verify -pubkey`, `collection build`, `collection sign`, `collection stage -pubkey -activate`, and `collection inspect -pubkey`. |
| **4. Online WAL backup & cold restore** (`VACUUM INTO` + `tar.gz` + SHA-256) | 23,611,348 B (22.52 MiB) | 13,866,586 B (13.22 MiB) | 37,477,934 B (35.74 MiB) | < 60 MiB | 1,682.39 ms | Snapshots live WAL `user.sqlite` + active 5-layer signed collection, verifies digest, restores into an empty directory, and verifies all 5 layers + 4 user record types over HTTP. |

### GDAL container vs host execution note

`scripts/terrain.sh` supports two deterministic modes:
1. **Upstream range acquisition**: `scripts/terrain.sh reference-data/pilot/rasters` fetches only intersecting GeoTIFF blocks (`/vsicurl/` HTTP Range) from USGS 3DEP (`elevation-30m.tif`, `1194x981` Float32 in `EPSG:32613`) and 90 z13 tiles from `USGSImageryOnly` (`aerial-z13.tif`), builds multidirectional hillshade + Web Mercator MBTiles overviews, converts both to PMTiles v3, and records `SHA256SUMS`.
2. **Air-gapped offline rebuild**: `scripts/terrain.sh <new-out> <previous-rasters-dir>` rebuilds `hillshade.pmtiles` and `aerial.pmtiles` strictly from the retained GeoTIFF crops with `PROJ_NETWORK=OFF` and zero network traffic.

## Planetiler local vector tile evaluation (`FL-02`)

Talus supports vector basemap PMTiles from either **dated Protomaps extracts** (`pmtiles extract`) or **locally generated Planetiler builds** from Geofabrik OpenStreetMap `.osm.pbf` extracts.

### Reproducible bounded Planetiler CLI recipe

Requires OpenJDK 21+ (detected on the reference workstation: `OpenJDK 21.0.13.1 LTS`) and the released Planetiler fat JAR, plus pre-downloaded Natural Earth / water-polygon sources cached once at the home workstation (`--download` on first online setup, omitted for offline builds):

```bash
# 1. Corridor-scale build from the cropped Leadville PBF (3.50 MB input, < 2 GiB heap)
java -Xmx2g -jar planetiler.jar \
  --osm-path=reference-data/pilot/routing/leadville.osm.pbf \
  --bounds=-106.55,39.13,-106.14,39.40 \
  --maxzoom=14 \
  --output=reference-data/pilot/leadville-planetiler.pmtiles \
  --tmpdir=.local-tmp/planetiler-scratch \
  --nodemap-type=sparsearray \
  --storage=ram

# 2. State-scale build from full Colorado PBF (389.83 MB input, mmap on NVMe)
java -Xmx6g -jar planetiler.jar \
  --osm-path=.local-tmp/pilot/inputs/colorado.osm.pbf \
  --output=.local-tmp/pilot/colorado.pmtiles \
  --tmpdir=.local-tmp/planetiler-colorado \
  --nodemap-type=array \
  --storage=mmap \
  --force
```

### Resource envelope & architectural tradeoffs

| Dimension | `pmtiles extract` (Protomaps dated build) | Local `planetiler` build (`.osm.pbf`) |
| --- | --- | --- |
| **Leadville corridor wall time** | ~2.5 s (47 HTTP Range requests, 3.1 MB transferred) | ~15–35 s on 6-core workstation after reference sources are cached |
| **Colorado state wall time** | ~20–45 s (bounded HTTP Range extract) | ~2–4 min on 6-core NVMe workstation (`389.8 MB` PBF) |
| **RAM / JVM heap** | < 64 MiB (`go-pmtiles` static Go binary) | `-Xmx2g` for corridor crops; `-Xmx6g` recommended for state extracts |
| **Scratch disk budget** | ~1x output size (`~3 MB` for Leadville) | `1 GB + 5–10x PBF` (`~50 MB` for Leadville crop; **3.0–5.0 GiB** NVMe for Colorado) |
| **Map style contract** | Matches Talus's embedded Protomaps vector layer schema (`earth`, `water`, `landuse`, `roads`, `buildings`, `pois`) directly | Default Planetiler profile emits OpenMapTiles (`transportation`, `water`, `park`, `poi`); requires pairing with an OpenMapTiles style or running Protomaps's `basemaps` Planetiler profile |
| **When to prefer** | Default for rapid trip-corridor preparation and low-memory laptops | Preferred when air-gapped from `build.protomaps.com`, building custom state-wide shards from retained Geofabrik PBFs, or preserving extra backcountry OSM tags (`surface`, `tracktype`, `sac_scale`, `smoothness`) |

**Decision**: Keep `pmtiles extract` against pinned dated Protomaps builds as the default zero-JVM corridor path in `scripts/leadville.sh`, and run Planetiler on the home preparation workstation (16 GB RAM + NVMe envelope in [`docs/datasets.md`](datasets.md)) when custom OSM tag profiles or offline PBF-to-PMTiles generation are required. Never run Planetiler on the 2-core field appliance.

## Ed25519 signed manifests (`FL-11`)

Operators publishing trip packs or staged collections across untrusted transfer media (USB drives, shared camp Wi-Fi, or static object storage) can sign manifests offline with standard-library Ed25519 keys:

```bash
# 1. Generate an offline publisher keypair (.key is 0600, .pub is 0644)
./talus keygen -out keys/rig-publisher

# 2. Sign and verify a Trip Pack (writes manifest.json.sig)
./talus pack sign -key keys/rig-publisher.key reference-data/pilot/leadville-trip
./talus pack verify -pubkey keys/rig-publisher.pub reference-data/pilot/leadville-trip

# 3. Sign a Collection and enforce signature verification during stage & inspect
./talus collection sign -key keys/rig-publisher.key ./leadville-collection
./talus collection stage -library /srv/talus/library \
  -pubkey keys/rig-publisher.pub -activate ./leadville-collection
./talus collection inspect -library /srv/talus/library \
  -pubkey keys/rig-publisher.pub active
```

Verification binds the canonical manifest filename, exact byte length, and SHA-256 digest of `manifest.json` / `collection.json` to the pinned Ed25519 public key (`keyId`), which in turn binds every artifact's SHA-256 digest and byte size.

## Appliance backup and cold restore runbook (`FL-11`)

Talus separates **mutable operator/user state** (`state/user.sqlite` in WAL mode + `state/jobs.json`) from **immutable verified map collections** (`versions/<id>@<version>/`).

`talus backup` handles the first kind. The map collection is copied separately, because it can be large and can be rebuilt or fetched again. Run every command as the user that runs `talus serve`, or the server may not be able to open the files afterwards.

1. **Back up user data**. This is safe while the server runs, and needs no `TALUS_OPERATOR_TOKEN`, so it can run from cron. The Backup Rig State button and `POST /api/operator/backup` write the same archive.
   ```bash
   ./talus backup create -state /srv/talus/state
   ./talus backup list -state /srv/talus/state
   ```
   The archive is `/srv/talus/state/backups/talus-backup-<utc>.tar.gz`, with `manifest.json`, a `VACUUM INTO` snapshot of `user.sqlite`, and `jobs.json`. Earlier backups are never overwritten or deleted. `create` fails if the state directory has no `user.sqlite`, for example because a drive is not mounted.
2. **Copy the archive and the active collection to another drive**, then check the copy. A backup on the rig's own SSD is lost with that SSD.
   ```bash
   cp /srv/talus/state/backups/talus-backup-20261229T040506Z.tar.gz /mnt/backup/
   cp -a "$(realpath /srv/talus/library/active)" /mnt/backup/collection
   ./talus backup verify /mnt/backup/talus-backup-20261229T040506Z.tar.gz
   ```
   `verify` checks the size and SHA-256 of each file against the manifest and runs SQLite's `quick_check`. It extracts to a temporary directory, so set `TMPDIR` if `/tmp` is missing or too small.
3. **Restore**. Stop `talus serve` first and keep it stopped until the command finishes. For a replacement SSD or appliance, the state directory does not have to exist yet.
   ```bash
   ./talus backup restore -dry-run -state /srv/talus/state /mnt/backup/talus-backup-20261229T040506Z.tar.gz
   ./talus backup restore -state /srv/talus/state /mnt/backup/talus-backup-20261229T040506Z.tar.gz
   ```
   The command verifies the archive before it changes anything, and refuses to run while the state directory is in use. `-dry-run` extracts to a temporary directory as `verify` does, so it needs `TMPDIR` in the same cases. The current database is kept as `user.sqlite.pre-restore-<utc>`, with its `-wal` and `-shm` files if there are any. Delete those yourself once you no longer need them. The job history stays as it is unless you add `-with-ledger`, which keeps the current one as `jobs.json.pre-restore-<utc>`.
4. **Restore the collection**, if the library was lost too, then start `talus serve` again.
   ```bash
   ./talus collection stage -library /srv/talus/library \
     -state /srv/talus/state \
     -pubkey keys/rig-publisher.pub -activate /mnt/backup/collection
   ./talus verify -library /srv/talus/library
   ```

`user.sqlite` runs in WAL mode, so never copy the raw file from a running rig: recent changes may exist only in `user.sqlite-wal`.

`internal/server/backup_cli_test.go` covers these commands. `TestUserDataIsolatedAcrossCollectionRollbackAndBackupRestore` (`userdata_test.go`) and Stage 4 of `scripts/profile-prep.sh` cover a database snapshot restored together with a collection, without `talus backup`.
