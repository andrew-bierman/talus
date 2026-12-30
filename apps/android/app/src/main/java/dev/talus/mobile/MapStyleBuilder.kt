package dev.talus.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

internal const val SELECTED_PLACE_SOURCE = "selected-place"
internal const val GPS_LOCATION_SOURCE = "gps-location"
internal const val ACTIVE_TRACK_SOURCE = "active-track"
internal const val SAVED_TRACK_SOURCE = "saved-track"
internal const val WAYPOINTS_SOURCE = "waypoints"

internal enum class MapTheme(val label: String) {
    DAYLIGHT("Daylight"),
    NIGHT_CABIN("Night Cabin"),
}

internal data class MapLayerSettings(
    val theme: MapTheme = MapTheme.DAYLIGHT,
    val showBasemap: Boolean = true,
    val showGpsAndTracks: Boolean = true,
    val enabledOverlays: Set<OverlayRole> = OverlayRole.entries
        .filter { it.defaultEnabled }
        .toSet(),
)

private val DEFAULT_VECTOR_LAYERS = setOf(
    "earth", "landcover", "landuse", "water", "buildings", "boundaries", "roads", "pois",
)

private fun geometryTypeFilter(geometryType: String): JSONArray =
    JSONArray().put("==").put(JSONArray().put("geometry-type")).put(geometryType)

private fun getPropertyExpression(property: String): JSONArray =
    JSONArray().put("get").put(property)

private fun emptyFeatureCollectionObject(): JSONObject =
    JSONObject().put("type", "FeatureCollection").put("features", JSONArray())

private fun selectedPlaceFeatureCollectionObject(place: Place?): JSONObject {
    val features = JSONArray()
    if (place != null) {
        features.put(
            JSONObject()
                .put("type", "Feature")
                .put(
                    "geometry",
                    JSONObject()
                        .put("type", "Point")
                        .put("coordinates", JSONArray().put(place.longitude).put(place.latitude)),
                )
                .put("properties", JSONObject().put("name", place.name)),
        )
    }
    return JSONObject().put("type", "FeatureCollection").put("features", features)
}

private fun gpsLocationFeatureCollectionObject(fix: GpsFix?): JSONObject {
    val features = JSONArray()
    if (fix != null) {
        features.put(
            JSONObject()
                .put("type", "Feature")
                .put(
                    "geometry",
                    JSONObject()
                        .put("type", "Point")
                        .put("coordinates", JSONArray().put(fix.longitude).put(fix.latitude)),
                )
                .put(
                    "properties",
                    JSONObject().apply {
                        fix.elevationMeters?.let { put("ele", it) }
                        fix.accuracyMeters?.let { put("accuracy", it.toDouble()) }
                    },
                ),
        )
    }
    return JSONObject().put("type", "FeatureCollection").put("features", features)
}

private fun waypointsFeatureCollectionObject(waypoints: List<Waypoint>, activeId: String?): JSONObject {
    val features = JSONArray()
    for (wp in waypoints) {
        features.put(
            JSONObject()
                .put("type", "Feature")
                .put(
                    "geometry",
                    JSONObject()
                        .put("type", "Point")
                        .put("coordinates", JSONArray().put(wp.longitude).put(wp.latitude)),
                )
                .put(
                    "properties",
                    JSONObject()
                        .put("id", wp.id)
                        .put("name", wp.name)
                        .put("category", wp.category.name)
                        .put("color", wp.category.colorHex)
                        .put("active", wp.id == activeId),
                ),
        )
    }
    return JSONObject().put("type", "FeatureCollection").put("features", features)
}

internal fun mapStyle(
    file: File,
    settings: MapLayerSettings = MapLayerSettings(),
    overlays: List<LocalOverlayLayer> = emptyList(),
    selectedPlace: Place? = null,
    gpsFix: GpsFix? = null,
    waypoints: List<Waypoint> = emptyList(),
    activeWaypointId: String? = null,
): String {
    val night = settings.theme == MapTheme.NIGHT_CABIN
    val archiveUrl = "pmtiles://${file.toPath().toUri()}"
    val pmtiles = pmtilesInfo(file)
    val rasterBasemap = pmtiles.tileType in RASTER_TILE_TYPES
    val available = if (rasterBasemap) {
        emptySet()
    } else {
        pmtiles.vectorLayers.ifEmpty { DEFAULT_VECTOR_LAYERS }
    }
    // A vector layer without a source-layer, or a PMTiles archive read as GeoJSON, cannot be drawn.
    fun shapeOverlay(role: OverlayRole): LocalOverlayLayer? = overlays.firstOrNull {
        it.role == role && (it.isGeoJson || it.isVectorPmtiles && !it.sourceLayer.isNullOrBlank())
    }

    val sources = JSONObject()
        .put(
            "pack",
            JSONObject().put("type", if (rasterBasemap) "raster" else "vector").put("url", archiveUrl)
                .apply { if (rasterBasemap) put("tileSize", 256) },
        )
        .put(
            SELECTED_PLACE_SOURCE,
            JSONObject().put("type", "geojson").put("data", selectedPlaceFeatureCollectionObject(selectedPlace)),
        )
        .put(
            GPS_LOCATION_SOURCE,
            JSONObject().put("type", "geojson").put("data", gpsLocationFeatureCollectionObject(if (settings.showGpsAndTracks) gpsFix else null)),
        )
        .put(
            ACTIVE_TRACK_SOURCE,
            JSONObject().put("type", "geojson").put("data", emptyFeatureCollectionObject()),
        )
        .put(
            SAVED_TRACK_SOURCE,
            JSONObject().put("type", "geojson").put("data", emptyFeatureCollectionObject()),
        )
        .put(
            WAYPOINTS_SOURCE,
            JSONObject().put("type", "geojson").put("data", waypointsFeatureCollectionObject(if (settings.showGpsAndTracks) waypoints else emptyList(), activeWaypointId)),
        )

    val layers = JSONArray()
    val groundColor = if (night) "#0B0E13" else "#F5F5F2"
    layers.put(
        JSONObject()
            .put("id", "ground")
            .put("type", "background")
            .put("paint", JSONObject().put("background-color", groundColor)),
    )

    val basemapLayout = JSONObject().put("visibility", if (settings.showBasemap) "visible" else "none")
    val polygonFilter = geometryTypeFilter("Polygon")
    val lineStringFilter = geometryTypeFilter("LineString")
    val pointFilter = geometryTypeFilter("Point")

    fun addBasemapFill(id: String, sourceLayer: String, color: String, opacity: Double = 1.0) {
        if (sourceLayer !in available) return
        val paint = JSONObject().put("fill-color", color)
        if (opacity < 1.0) paint.put("fill-opacity", opacity)
        layers.put(
            JSONObject()
                .put("id", id)
                .put("type", "fill")
                .put("source", "pack")
                .put("source-layer", sourceLayer)
                .put("filter", polygonFilter)
                .put("layout", basemapLayout)
                .put("paint", paint),
        )
    }

    fun addBasemapLine(id: String, sourceLayer: String, color: String, width: Double) {
        if (sourceLayer !in available) return
        layers.put(
            JSONObject()
                .put("id", id)
                .put("type", "line")
                .put("source", "pack")
                .put("source-layer", sourceLayer)
                .put("filter", lineStringFilter)
                .put("layout", basemapLayout)
                .put("paint", JSONObject().put("line-color", color).put("line-width", width)),
        )
    }

    if (rasterBasemap) {
        layers.put(
            JSONObject()
                .put("id", "basemap-raster")
                .put("type", "raster")
                .put("source", "pack")
                .put("layout", basemapLayout),
        )
    }

    if (night) {
        addBasemapFill("earth-fill", "earth", "#11151C")
        addBasemapFill("landcover-fill", "landcover", "#13221A", 0.72)
        addBasemapFill("landuse-fill", "landuse", "#151A22", 0.65)
    } else {
        addBasemapFill("earth-fill", "earth", "#F7F7F4")
        addBasemapFill("landcover-fill", "landcover", "#D8ECD4", 0.68)
        addBasemapFill("landuse-fill", "landuse", "#ECECE7", 0.62)
    }

    // Optional raster overlays (Aerial imagery & 3DEP hillshade) sit above land/earth and below water/roads.
    for (overlay in overlays.filter { it.role in setOf(OverlayRole.IMAGERY, OverlayRole.HILLSHADE) }) {
        if (!overlay.isRasterPmtiles) continue
        val srcId = "overlay-${overlay.role.name.lowercase()}"
        sources.put(
            srcId,
            JSONObject()
                .put("type", "raster")
                .put("url", "pmtiles://${overlay.file.toPath().toUri()}")
                .put("tileSize", 256),
        )
        val vis = if (overlay.role in settings.enabledOverlays) "visible" else "none"
        val opacity = if (overlay.role == OverlayRole.HILLSHADE) (if (night) 0.35 else 0.48) else 0.72
        layers.put(
            JSONObject()
                .put("id", "$srcId-raster")
                .put("type", "raster")
                .put("source", srcId)
                .put("layout", JSONObject().put("visibility", vis))
                .put("paint", JSONObject().put("raster-opacity", opacity)),
        )
    }

    // Optional BLM / Public Lands overlay sits beneath roads & water labels.
    shapeOverlay(OverlayRole.PUBLIC_LANDS)?.let { overlay ->
        val srcId = "overlay-public-lands"
        val vis = JSONObject().put("visibility", if (overlay.role in settings.enabledOverlays) "visible" else "none")
        if (overlay.isVectorPmtiles) {
            sources.put(srcId, JSONObject().put("type", "vector").put("url", "pmtiles://${overlay.file.toPath().toUri()}"))
        } else {
            sources.put(srcId, JSONObject().put("type", "geojson").put("data", overlay.file.toPath().toUri().toString()))
        }
        val fillLayer = JSONObject()
            .put("id", "$srcId-fill")
            .put("type", "fill")
            .put("source", srcId)
            .put("layout", vis)
            .put(
                "paint",
                JSONObject()
                    .put("fill-color", if (night) "#C29233" else "#D49A2A")
                    .put("fill-opacity", if (night) 0.18 else 0.22),
            )
        if (overlay.isVectorPmtiles && !overlay.sourceLayer.isNullOrBlank()) {
            fillLayer.put("source-layer", overlay.sourceLayer)
        }
        layers.put(fillLayer)
    }

    // Optional Topographic Contours overlay.
    shapeOverlay(OverlayRole.CONTOURS)?.let { overlay ->
        val srcId = "overlay-contours"
        val vis = JSONObject().put("visibility", if (overlay.role in settings.enabledOverlays) "visible" else "none")
        if (overlay.isVectorPmtiles) {
            sources.put(srcId, JSONObject().put("type", "vector").put("url", "pmtiles://${overlay.file.toPath().toUri()}"))
        } else {
            sources.put(srcId, JSONObject().put("type", "geojson").put("data", overlay.file.toPath().toUri().toString()))
        }
        val lineLayer = JSONObject()
            .put("id", "$srcId-line")
            .put("type", "line")
            .put("source", srcId)
            .put("layout", vis)
            .put(
                "paint",
                JSONObject()
                    .put("line-color", if (night) "#8B7355" else "#8C6843")
                    .put("line-width", 1.1)
                    .put("line-opacity", 0.65),
            )
        if (overlay.isVectorPmtiles && !overlay.sourceLayer.isNullOrBlank()) {
            lineLayer.put("source-layer", overlay.sourceLayer)
        }
        layers.put(lineLayer)
    }

    if (night) {
        addBasemapFill("water-fill", "water", "#0E2942")
        addBasemapLine("water-line", "water", "#173E63", 1.3)
        addBasemapFill("buildings-fill", "buildings", "#1B2028", 0.88)
        addBasemapLine("boundaries-line", "boundaries", "#2C3340", 1.0)
        addBasemapLine("roads-casing", "roads", "#07090C", 3.8)
        addBasemapLine("roads-line", "roads", "#2C3442", 2.1)
        addBasemapLine("transport-line", "transportation", "#2C3442", 2.1)
    } else {
        addBasemapFill("water-fill", "water", "#A8D5F0")
        addBasemapLine("water-line", "water", "#81BCE0", 1.3)
        addBasemapFill("buildings-fill", "buildings", "#E7E5DF", 0.84)
        addBasemapLine("boundaries-line", "boundaries", "#B8B7B0", 1.0)
        addBasemapLine("roads-casing", "roads", "#C9C8C0", 3.8)
        addBasemapLine("roads-line", "roads", "#FFFFFF", 2.1)
        addBasemapLine("transport-line", "transportation", "#FFFFFF", 2.1)
    }

    // Optional USFS MVUM Motorized Roads overlay sits prominently over standard roads.
    shapeOverlay(OverlayRole.MVUM_ROADS)?.let { overlay ->
        val srcId = "overlay-mvum"
        val vis = JSONObject().put("visibility", if (overlay.role in settings.enabledOverlays) "visible" else "none")
        if (overlay.isVectorPmtiles) {
            sources.put(srcId, JSONObject().put("type", "vector").put("url", "pmtiles://${overlay.file.toPath().toUri()}"))
        } else {
            sources.put(srcId, JSONObject().put("type", "geojson").put("data", overlay.file.toPath().toUri().toString()))
        }
        val mvumLayer = JSONObject()
            .put("id", "$srcId-line")
            .put("type", "line")
            .put("source", srcId)
            .put("layout", vis)
            .put(
                "paint",
                JSONObject()
                    .put("line-color", if (night) "#F07153" else "#B43E28")
                    .put("line-width", 2.6),
            )
        if (overlay.isVectorPmtiles && !overlay.sourceLayer.isNullOrBlank()) {
            mvumLayer.put("source-layer", overlay.sourceLayer)
        }
        layers.put(mvumLayer)
    }

    if ("pois" in available) {
        layers.put(
            JSONObject()
                .put("id", "pois-circle")
                .put("type", "circle")
                .put("source", "pack")
                .put("source-layer", "pois")
                .put("filter", pointFilter)
                .put("layout", basemapLayout)
                .put(
                    "paint",
                    JSONObject()
                        .put("circle-radius", 2.0)
                        .put("circle-color", "#8E8E93")
                        .put("circle-opacity", 0.50),
                ),
        )
    }

    val gpsVis = JSONObject().put("visibility", if (settings.showGpsAndTracks) "visible" else "none")
    val appleBlue = if (night) "#0A84FF" else "#007AFF"
    val appleRed = if (night) "#FF453A" else "#FF3B30"

    // Saved GPX track polyline + vertices (white/dark halo casing + Apple Blue).
    layers.put(
        JSONObject()
            .put("id", "saved-track-casing")
            .put("type", "line")
            .put("source", SAVED_TRACK_SOURCE)
            .put("filter", lineStringFilter)
            .put("layout", gpsVis)
            .put("paint", JSONObject().put("line-color", if (night) "#0B0E13" else "#FFFFFF").put("line-width", 6.8)),
    )
    layers.put(
        JSONObject()
            .put("id", "saved-track-line")
            .put("type", "line")
            .put("source", SAVED_TRACK_SOURCE)
            .put("filter", lineStringFilter)
            .put("layout", gpsVis)
            .put("paint", JSONObject().put("line-color", appleBlue).put("line-width", 4.0)),
    )
    layers.put(
        JSONObject()
            .put("id", "saved-track-points")
            .put("type", "circle")
            .put("source", SAVED_TRACK_SOURCE)
            .put("filter", pointFilter)
            .put("layout", gpsVis)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 3.8)
                    .put("circle-color", appleBlue)
                    .put("circle-stroke-width", 2.0)
                    .put("circle-stroke-color", if (night) "#0B0E13" else "#FFFFFF"),
            ),
    )

    // Active recording breadcrumb track (halo casing + Apple Red).
    layers.put(
        JSONObject()
            .put("id", "active-track-casing")
            .put("type", "line")
            .put("source", ACTIVE_TRACK_SOURCE)
            .put("filter", lineStringFilter)
            .put("layout", gpsVis)
            .put("paint", JSONObject().put("line-color", if (night) "#0B0E13" else "#FFFFFF").put("line-width", 6.8)),
    )
    layers.put(
        JSONObject()
            .put("id", "active-track-line")
            .put("type", "line")
            .put("source", ACTIVE_TRACK_SOURCE)
            .put("filter", lineStringFilter)
            .put("layout", gpsVis)
            .put("paint", JSONObject().put("line-color", appleRed).put("line-width", 4.0)),
    )
    layers.put(
        JSONObject()
            .put("id", "active-track-crumbs")
            .put("type", "circle")
            .put("source", ACTIVE_TRACK_SOURCE)
            .put("filter", pointFilter)
            .put("layout", gpsVis)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 3.8)
                    .put("circle-color", appleRed)
                    .put("circle-stroke-width", 1.8)
                    .put("circle-stroke-color", "#FFFFFF"),
            ),
    )

    // Selected search place pin (Apple Maps Red pin with crisp white collar).
    layers.put(
        JSONObject()
            .put("id", "selected-place-halo")
            .put("type", "circle")
            .put("source", SELECTED_PLACE_SOURCE)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 13.0)
                    .put("circle-color", appleRed)
                    .put("circle-opacity", 0.18),
            ),
    )
    layers.put(
        JSONObject()
            .put("id", "selected-place-pin")
            .put("type", "circle")
            .put("source", SELECTED_PLACE_SOURCE)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 7.0)
                    .put("circle-color", appleRed)
                    .put("circle-stroke-width", 2.6)
                    .put("circle-stroke-color", "#FFFFFF"),
            ),
    )

    // Saved waypoints: category-colored pins, with a soft halo on the active navigation target.
    val activeTrueFilter = JSONArray().put("==").put(getPropertyExpression("active")).put(true)
    val colorExpr = getPropertyExpression("color")
    val radiusExpr = JSONArray().put("case").put(activeTrueFilter).put(8.5).put(6.5)
    layers.put(
        JSONObject()
            .put("id", "waypoints-halo")
            .put("type", "circle")
            .put("source", WAYPOINTS_SOURCE)
            .put("filter", activeTrueFilter)
            .put("layout", gpsVis)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 16.0)
                    .put("circle-color", colorExpr)
                    .put("circle-opacity", 0.28),
            ),
    )
    layers.put(
        JSONObject()
            .put("id", "waypoints-circle")
            .put("type", "circle")
            .put("source", WAYPOINTS_SOURCE)
            .put("layout", gpsVis)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", radiusExpr)
                    .put("circle-color", colorExpr)
                    .put("circle-stroke-width", 2.4)
                    .put("circle-stroke-color", if (night) "#0B0E13" else "#FFFFFF"),
            ),
    )

    // Live GPS Apple Maps blue puck (accuracy halo + subtle puck shadow + white-ringed Apple Blue dot).
    layers.put(
        JSONObject()
            .put("id", "gps-accuracy-halo")
            .put("type", "circle")
            .put("source", GPS_LOCATION_SOURCE)
            .put("layout", gpsVis)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 17.0)
                    .put("circle-color", appleBlue)
                    .put("circle-opacity", 0.18),
            ),
    )
    layers.put(
        JSONObject()
            .put("id", "gps-puck-shadow")
            .put("type", "circle")
            .put("source", GPS_LOCATION_SOURCE)
            .put("layout", gpsVis)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 10.6)
                    .put("circle-color", "#000000")
                    .put("circle-opacity", 0.14),
            ),
    )
    layers.put(
        JSONObject()
            .put("id", "gps-blue-dot")
            .put("type", "circle")
            .put("source", GPS_LOCATION_SOURCE)
            .put("layout", gpsVis)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 7.2)
                    .put("circle-color", appleBlue)
                    .put("circle-stroke-width", 3.2)
                    .put("circle-stroke-color", "#FFFFFF"),
            ),
    )

    return JSONObject()
        .put("version", 8)
        .put("sources", sources)
        .put("layers", layers)
        .toString()
}

internal fun selectedPlaceGeoJson(place: Place?): String =
    selectedPlaceFeatureCollectionObject(place).toString()
