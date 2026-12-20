# Leadville trip pack

A trip pack is a portable directory with an existing regional PMTiles basemap, a place index and a manifest. The directory is staged before publication. Copy it as a unit and run verification before using it on the destination. Both the map and search index can be opened independently of Talus.

## Build and use

Use the regional map and OSM routing extract from the [Leadville pilot](leadville-pilot.md). Export point features with Osmium:

    osmium tags-filter --omit-referenced reference-data/pilot/routing/leadville.osm.pbf \
      n/amenity n/tourism n/leisure n/place n/shop n/natural n/information \
      -o pois.osm.pbf
    osmium export --geometry-types=point pois.osm.pbf -o pois.geojson

From the repository root, build the binary and pack:

    bun run build
    archive=$(sha256sum reference-data/pilot/leadville.pmtiles | cut -d' ' -f1)
    ./talus pack build -library reference-data/pilot/library \
      -archive "$archive" -places pois.geojson -out reference-data/pilot/leadville-trip \
      -source https://download.geofabrik.de/north-america/us/colorado.html \
      -license ODbL-1.0 -attribution '© OpenStreetMap contributors'

`scripts/leadville-trip-pack.sh` builds this pack for the native offline proof. It reuses `leadville.pmtiles` and `leadville-pois.geojson` only when the saved stamp matches the bbox and, for the basemap, the maxzoom. An explicit `PROTOMAPS_BUILD_URL` or a changed OSM extract URL fetches again. `bash scripts/leadville-trip-pack.sh --self-test` checks that decision without downloading.

Copy the pack to another folder or device. Search uses only the local database.

    ./talus pack verify reference-data/pilot/leadville-trip
    ./talus pack find reference-data/pilot/leadville-trip 'Leadville'

Pass **-bbox west,south,east,north** before the directory to narrow search results. Search matches word prefixes in the place name and category and returns up to 20 matches. The index contains named point features inside the archive bounds. It does not include address interpolation, routing or polygons represented only as OSM ways. Keep the OSM attribution with the indexed data.

The Leadville run indexed 133 named places into a 69,632-byte database alongside the 2,920,747-byte map. An independent copy passed SHA-256 verification and SQLite quick_check. The copy was verified and searched in a container with networking disabled. If you mount the directory into a container, run it as the pack owner or grant explicit read and traverse permissions.

## Pack version 1

- **manifest.json** records the original map metadata, point-data rights, number of indexed places, and each file's size and SHA-256.
- **map.pmtiles** contains the original regional archive bytes.
- **search.sqlite** contains the places table and FTS5 and R-Tree indexes. Its SQLite user version is 1.

`talus pack build` packages a map that is already regional, while `talus pack slice` (and the Trips & packs UI backed by `POST /api/packs/slice`) supports viewport bounding-box selection and GPX/route corridor slicing with configurable buffer radius and FTS5/R-Tree place subsetting. Packs also support Ed25519 manifest signing and verification (`talus pack sign` / `talus pack verify -pubkey`). Physical two-host WAN-disconnected Wi-Fi and native-device field proof remain open hardware verification gates; a later manifest can add style resources, GPX, terrain, imagery, and additional field artifacts when clients consume them directly.


## Transfer between devices

Run the serving instance with a verified pack:

    ./talus serve -library reference-data/pilot/library \
      -pack reference-data/pilot/leadville-trip

For the Compose pilot, add the pack overlay. Run the container as the pack owner when its directory is private:

    TALUS_PACK_USER="$(id -u):$(id -g)" \
      docker compose -f compose.yaml -f compose.pilot.yaml -f compose.pack.yaml up -d --build library

TALUS_PACK_DATA selects the host directory to mount. Keep the configured pack files immutable while the server is running and restart Talus to publish a replacement. The browser shows a **Trip pack manifest** link. On a second system with Talus installed, use that URL and a destination directory that does not already exist:

    talus pack fetch -out leadville-trip http://RIG_IP:8090/trip-pack/manifest.json
    talus pack verify leadville-trip
    talus pack find leadville-trip 'Leadville'

Use a client-reachable IP and the server's configured LAN bind when sending to another device. Talus keeps incomplete files in a sibling directory named leadville-trip.partial. Repeat the same command to resume. The CLI allows 30 seconds for each response to start and one hour per request, retaining partial bytes on timeout. The pack becomes visible at the destination only after SHA-256 verification. If the source manifest changes, use a different destination. Keep pack serving on a trusted LAN or VPN. Anyone who can reach the selected pack route can download it.
