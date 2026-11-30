# Leadville trip pack

A trip pack is a portable directory with an existing regional PMTiles basemap, a place index and a manifest. The directory is staged before publication. Copy it as a unit and run verification before using it on the destination. Both the map and search index can be opened independently of Field Library.

## Build and use

Use the regional map and OSM routing extract from the [Leadville pilot](leadville-pilot.md). Export point features with Osmium:

    osmium tags-filter --omit-referenced reference-data/pilot/routing/leadville.osm.pbf \
      n/amenity n/tourism n/leisure n/place n/shop n/natural n/information \
      -o pois.osm.pbf
    osmium export --geometry-types=point pois.osm.pbf -o pois.geojson

From the repository root, build the binary and pack:

    npm run build
    archive=$(sha256sum reference-data/pilot/leadville.pmtiles | cut -d' ' -f1)
    ./fieldlibrary pack build -library reference-data/pilot/library \
      -archive "$archive" -places pois.geojson -out reference-data/pilot/leadville-trip \
      -source https://download.geofabrik.de/north-america/us/colorado.html \
      -license ODbL-1.0 -attribution '© OpenStreetMap contributors'

Copy the pack to another folder or device. Search uses only the local database.

    ./fieldlibrary pack verify reference-data/pilot/leadville-trip
    ./fieldlibrary pack find reference-data/pilot/leadville-trip 'Leadville'

Pass **-bbox west,south,east,north** before the directory to narrow search results. Search matches word prefixes in the place name and category and returns up to 20 matches. The index contains named point features inside the archive bounds. It does not include address interpolation, routing or polygons represented only as OSM ways. Keep the OSM attribution with the indexed data.

The Leadville run indexed 133 named places into a 69,632-byte database alongside the 2,920,747-byte map. An independent copy passed SHA-256 verification and SQLite quick_check. The copy was verified and searched in a container with networking disabled. If you mount the directory into a container, run it as the pack owner or grant explicit read and traverse permissions.

## Pack version 1

- **manifest.json** records the original map metadata, point-data rights, number of indexed places, and each file's size and SHA-256.
- **map.pmtiles** contains the original regional archive bytes.
- **search.sqlite** contains the places table and FTS5 and R-Tree indexes. Its SQLite user version is 1.

This slice packages a map that is already regional. The app still needs corridor selection, automatic map slicing, pack download and native-device proof. A later manifest can add style resources, GPX, terrain, imagery and additional field artifacts when the client can consume them.
