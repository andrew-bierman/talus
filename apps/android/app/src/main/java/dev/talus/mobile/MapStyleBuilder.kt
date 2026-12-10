package dev.talus.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

internal const val SELECTED_PLACE_SOURCE = "selected-place"
internal const val GPS_LOCATION_SOURCE = "gps-location"
internal const val ACTIVE_TRACK_SOURCE = "active-track"
internal const val SAVED_TRACK_SOURCE = "saved-track"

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

internal fun mapStyle(
    file: File,
    settings: MapLayerSettings = MapLayerSettings(),
    overlays: List<LocalOverlayLayer> = emptyList(),
    selectedPlace: Place? = null,
    gpsFix: GpsFix? = null,
    activeTrackPoints: List<TrackPoint> = emptyList(),
    savedTrackPoints: List<TrackPoint> = emptyList(),
): String {
    val night = settings.theme == MapTheme.NIGHT_CABIN
    val archiveUrl = "pmtiles://${file.toPath().toUri()}"
    val available = pmtilesVectorLayers(file).ifEmpty {
        setOf("earth", "landcover", "landuse", "water", "buildings", "boundaries", "roads", "pois")
    }

    val sources = JSONObject()
        .put("pack", JSONObject().put("type", "vector").put("url", archiveUrl))
        .put(
            SELECTED_PLACE_SOURCE,
            JSONObject().put("type", "geojson").put("data", JSONObject(selectedPlaceGeoJson(selectedPlace))),
        )
        .put(
            GPS_LOCATION_SOURCE,
            JSONObject().put("type", "geojson").put("data", JSONObject(gpsLocationGeoJson(if (settings.showGpsAndTracks) gpsFix else null))),
        )
        .put(
            ACTIVE_TRACK_SOURCE,
            JSONObject().put("type", "geojson").put("data", JSONObject(trackGeoJson(if (settings.showGpsAndTracks) activeTrackPoints else emptyList()))),
        )
        .put(
            SAVED_TRACK_SOURCE,
            JSONObject().put("type", "geojson").put("data", JSONObject(trackGeoJson(if (settings.showGpsAndTracks) savedTrackPoints else emptyList()))),
        )

    val layers = JSONArray()
    val groundColor = if (night) "#0B0D10" else "#F4F5F7"
    layers.put(
        JSONObject()
            .put("id", "ground")
            .put("type", "background")
            .put("paint", JSONObject().put("background-color", groundColor)),
    )

    val basemapLayout = JSONObject().put("visibility", if (settings.showBasemap) "visible" else "none")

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
                .put("filter", JSONArray("""["==",["geometry-type"],"Polygon"]"""))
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
                .put("filter", JSONArray("""["==",["geometry-type"],"LineString"]"""))
                .put("layout", basemapLayout)
                .put("paint", JSONObject().put("line-color", color).put("line-width", width)),
        )
    }

    if (night) {
        addBasemapFill("earth-fill", "earth", "#0E1116")
        addBasemapFill("landcover-fill", "landcover", "#131B1A", 0.75)
        addBasemapFill("landuse-fill", "landuse", "#12161C", 0.65)
    } else {
        addBasemapFill("earth-fill", "earth", "#F8F9FA")
        addBasemapFill("landcover-fill", "landcover", "#E3ECE6", 0.68)
        addBasemapFill("landuse-fill", "landuse", "#EDF0F3", 0.65)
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
    overlays.firstOrNull { it.role == OverlayRole.PUBLIC_LANDS }?.let { overlay ->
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
    overlays.firstOrNull { it.role == OverlayRole.CONTOURS }?.let { overlay ->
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
        addBasemapFill("water-fill", "water", "#12283B")
        addBasemapLine("water-line", "water", "#1D3E5A", 1.3)
        addBasemapFill("buildings-fill", "buildings", "#171C24", 0.88)
        addBasemapLine("boundaries-line", "boundaries", "#2D3748", 1.0)
        addBasemapLine("roads-casing", "roads", "#080A0D", 3.2)
        addBasemapLine("roads-line", "roads", "#475569", 1.6)
        addBasemapLine("transport-line", "transportation", "#475569", 1.6)
    } else {
        addBasemapFill("water-fill", "water", "#B6D4E8")
        addBasemapLine("water-line", "water", "#8CB7D4", 1.3)
        addBasemapFill("buildings-fill", "buildings", "#E2E7EE", 0.88)
        addBasemapLine("boundaries-line", "boundaries", "#94A3B8", 1.0)
        addBasemapLine("roads-casing", "roads", "#FFFFFF", 3.3)
        addBasemapLine("roads-line", "roads", "#64748B", 1.6)
        addBasemapLine("transport-line", "transportation", "#64748B", 1.6)
    }

    // Optional USFS MVUM Motorized Roads overlay sits prominently over standard roads.
    overlays.firstOrNull { it.role == OverlayRole.MVUM_ROADS }?.let { overlay ->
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
                .put("filter", JSONArray("""["==",["geometry-type"],"Point"]"""))
                .put("layout", basemapLayout)
                .put(
                    "paint",
                    JSONObject()
                        .put("circle-radius", 2.2)
                        .put("circle-color", if (night) "#64748B" else "#64748B")
                        .put("circle-opacity", 0.55),
                ),
        )
    }

    val gpsVis = JSONObject().put("visibility", if (settings.showGpsAndTracks) "visible" else "none")

    // Saved GPX track polyline + vertices (high-contrast casing + alpine cobalt).
    layers.put(
        JSONObject()
            .put("id", "saved-track-casing")
            .put("type", "line")
            .put("source", SAVED_TRACK_SOURCE)
            .put("filter", JSONArray("""["==",["geometry-type"],"LineString"]"""))
            .put("layout", gpsVis)
            .put("paint", JSONObject().put("line-color", if (night) "#0B0D10" else "#FFFFFF").put("line-width", 6.2)),
    )
    layers.put(
        JSONObject()
            .put("id", "saved-track-line")
            .put("type", "line")
            .put("source", SAVED_TRACK_SOURCE)
            .put("filter", JSONArray("""["==",["geometry-type"],"LineString"]"""))
            .put("layout", gpsVis)
            .put("paint", JSONObject().put("line-color", if (night) "#60A5FA" else "#2563EB").put("line-width", 3.6)),
    )
    layers.put(
        JSONObject()
            .put("id", "saved-track-points")
            .put("type", "circle")
            .put("source", SAVED_TRACK_SOURCE)
            .put("filter", JSONArray("""["==",["geometry-type"],"Point"]"""))
            .put("layout", gpsVis)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 3.8)
                    .put("circle-color", if (night) "#60A5FA" else "#2563EB")
                    .put("circle-stroke-width", 1.8)
                    .put("circle-stroke-color", if (night) "#0B0D10" else "#FFFFFF"),
            ),
    )

    // Active recording breadcrumb track (high-contrast casing + crimson recording stroke).
    layers.put(
        JSONObject()
            .put("id", "active-track-casing")
            .put("type", "line")
            .put("source", ACTIVE_TRACK_SOURCE)
            .put("filter", JSONArray("""["==",["geometry-type"],"LineString"]"""))
            .put("layout", gpsVis)
            .put("paint", JSONObject().put("line-color", if (night) "#0B0D10" else "#FFFFFF").put("line-width", 6.4)),
    )
    layers.put(
        JSONObject()
            .put("id", "active-track-line")
            .put("type", "line")
            .put("source", ACTIVE_TRACK_SOURCE)
            .put("filter", JSONArray("""["==",["geometry-type"],"LineString"]"""))
            .put("layout", gpsVis)
            .put("paint", JSONObject().put("line-color", "#DC2626").put("line-width", 3.8)),
    )
    layers.put(
        JSONObject()
            .put("id", "active-track-crumbs")
            .put("type", "circle")
            .put("source", ACTIVE_TRACK_SOURCE)
            .put("filter", JSONArray("""["==",["geometry-type"],"Point"]"""))
            .put("layout", gpsVis)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 3.8)
                    .put("circle-color", "#DC2626")
                    .put("circle-stroke-width", 1.6)
                    .put("circle-stroke-color", "#FFFFFF"),
            ),
    )

    // Selected search place pin (crisp trail vermilion accent).
    layers.put(
        JSONObject()
            .put("id", "selected-place-halo")
            .put("type", "circle")
            .put("source", SELECTED_PLACE_SOURCE)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 11.0)
                    .put("circle-color", "#DC4C1E")
                    .put("circle-opacity", 0.22),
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
                    .put("circle-radius", 6.2)
                    .put("circle-color", "#DC4C1E")
                    .put("circle-stroke-width", 2.4)
                    .put("circle-stroke-color", "#FFFFFF"),
            ),
    )

    // Live GPS blue-dot indicator (topmost layer).
    layers.put(
        JSONObject()
            .put("id", "gps-accuracy-halo")
            .put("type", "circle")
            .put("source", GPS_LOCATION_SOURCE)
            .put("layout", gpsVis)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 14.0)
                    .put("circle-color", "#3B82F6")
                    .put("circle-opacity", 0.24),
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
                    .put("circle-radius", 7.0)
                    .put("circle-color", "#2563EB")
                    .put("circle-stroke-width", 2.8)
                    .put("circle-stroke-color", "#FFFFFF"),
            ),
    )

    return JSONObject()
        .put("version", 8)
        .put("sources", sources)
        .put("layers", layers)
        .toString()
}

internal fun selectedPlaceGeoJson(place: Place?): String {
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
    return JSONObject()
        .put("type", "FeatureCollection")
        .put("features", features)
        .toString()
}
