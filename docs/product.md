# Product brief

Field Library is the self-hosted geographic library for overlanders who plan at home and explore beyond cell coverage. The product should put maps, access information, navigation and reference material within reach from the same local interface, whether the server is in a vehicle, at a cabin, or on a laptop.

## The trip workflow

1. **Prepare at home.** Select a route corridor or region and see which basemaps, terrain, aerial imagery, land-management records, motorized access maps, places and reference material are available. Show coverage, source dates, installed size and the capabilities each selection enables before starting a download.
2. **Deploy to the field.** Copy a named trip library with the routes and waypoints, map layers, routing graph, search index and knowledge needed for that trip. Show what is ready to use on the destination itself. Keep the last verified library active if a transfer, update or power cycle interrupts staging.
3. **Explore without internet.** Open the library on a phone, tablet or vehicle browser over local Wi-Fi. See GPS position and saved GPX against terrain and imagery, look up a place, route within installed coverage, inspect the applicable source and open a saved reference in a few taps.
4. **Stay oriented when data runs out.** Show coverage edges, absent engines, stale source data and expired advisories where the user encounters them. Keep installed capabilities available independently. A missing routing graph must leave map browsing and references usable.

## What Field Library owns

| Product surface | Upstream role |
| --- | --- |
| Library and transfer | Take lifecycle cues from TerraSys and acquisition UX cues from Maparr. Keep portable standard artifacts and use a proven copy tool for transfers. |
| Managed services | Take Atlas's integrated setup and operator workflows as the model. Own service selection, provisioning, status, configuration, updates and recovery. Accept an existing service through the same capability contract. |
| Map and outdoor data | Use Protomaps and Planetiler for basemaps, GDAL for raster and terrain prep, Martin for standard tiles and MapLibre for the explorer. Use Mapforge as a reference for terrain, overlay and GPX interactions. |
| Navigation and discovery | Use Valhalla for routing and trial Photon for regional search. Keep OSM routes, published motorized designations and current closure information independently identifiable. |
| Offline references | Use Kiwix for ZIM, and follow Fyr's local appliance model. Include selected travel references and user-provided manuals in the trip library. |

Home and field deployments share the same library format and service contracts. Home can do heavyweight preparation. The field server can serve prebuilt artifacts on a storage budget. An operator can choose managed engines or plug in existing ones without losing access to the library or explorer.

## Field acceptance test

Use Leadville to prove one complete trip before expanding coverage. Prepare a corridor containing a saved GPX, a regional basemap, contours or hillshade, bounded aerial imagery, land-management and MVUM layers, local routing and search, and a travel reference. Transfer the selected collection to a second server, remove WAN access, and start from a fresh client on local Wi-Fi. Verify map and layer interaction, GPS or a recorded track, a place search, a route, and a reference. Interrupt an update and verify that the original collection is still usable after restart. Record the hardware, data sizes, coverage gaps and operator steps.

The current pilot proves the local basemap, agency overlays, tile endpoint, knowledge reader and routing API on one host. The [implementation backlog](backlog.md) tracks the remaining work needed for the full trip test.
