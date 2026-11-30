# Product and architecture

Field Library serves an owner building a collection at home and taking a selected regional library into the field. The first journey starts with a known archive. Import it, see its source and coverage, explore it without WAN, then take the same library files to another server.

## Build and integrate

Build the inventory, provenance, publishing workflow and client experience as a standalone project. Use Atlas as the reference for optional engine management and connect existing Atlas instances through standard endpoints. Field Library should own the full operator experience for managed services: explain a capability, provision it, show its health and storage use, update it, and recover it. Martin supplies TileJSON and XYZ, Kiwix serves ZIM, and Valhalla builds and serves routing graphs. Operators can run these engines through the optional reference deployment or connect their own servers. Contribute generic fixes upstream as shared engineering needs surface. Maparr overlaps on downloads and library management. The distinct opportunity is serving rights-aware regional collections from standard portable artifacts. TerraSys demonstrates a richer lifecycle and requires software reuse rights to be clarified first. See the [source comparison](upstream.md).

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

Give users coverage, source authority, currency, rights and disk footprint before acquisition. Surface ready, incoming, stale and failed resources with a concrete retry or verification action. Keep the explorer centered on the map and distinguish land ownership, legal access and advisories. Use fullscreen browser mode for kiosk scenarios. Field Library is a working title. Field station and map collection are candidates for future naming and mascot work.

## Milestones

1. Prove the Florence archive path end to end. The observed 6,601,156 bytes apply to this sample.
2. Prepare a bounded Colorado collection with basemap, public lands, MVUM, terrain and limited-resolution imagery. Record input, output, peak scratch, elapsed time, and memory. Establish exact rights and access semantics per layer.
3. Remove WAN while retaining local Wi-Fi and open the map from a separate client. Read a local ZIM, route, geocode, and repeat after staging a new release. Measure latency, RSS, throughput, and failure recovery on existing hardware before choosing new equipment.
4. Validate selective promotion, then prioritize browser administration and native clients based on pilot usage. See the [field protocol](field-deployment.md).

Groundwork packages Swift website crawl and archive primitives for offline reading. It is a potential companion for field references and a source of ideas for archive provenance, with no shared server runtime required. Preserve standard interfaces for PackRat and other clients.
