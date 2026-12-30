package dev.talus.mobile

import android.content.ComponentCallbacks
import android.content.res.Configuration
import android.graphics.RectF
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.FillLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.GeoJsonSource
import java.io.File

/** What the map reports back to the screen around it. */
internal class MapEvents(
    val onLongPress: (Double, Double) -> Unit,
    val onUserPan: () -> Unit,
    val onLoadFailed: () -> Unit,
    val onLoaded: () -> Unit,
)

/** The map slot. Tests replace it because MapLibre's native library only loads on a device. */
internal typealias CockpitMap = @Composable (pack: InstalledPack, state: ScreenState, attempt: Int, events: MapEvents) -> Unit
// Counts features drawn from the trip pack basemap source so the offline proof can tell
// a rendered pack map from an empty canvas.
private fun renderedPackFeatureCount(map: MapLibreMap, width: Int, height: Int): Int {
    if (width <= 0 || height <= 0) return 0
    val layers = map.style?.layers ?: return 0
    val packLayers = ArrayList<String>(layers.size)
    for (layer in layers) {
        val isPack = when (layer) {
            is FillLayer -> layer.sourceId == "pack"
            is LineLayer -> layer.sourceId == "pack"
            is CircleLayer -> layer.sourceId == "pack"
            is SymbolLayer -> layer.sourceId == "pack"
            else -> false
        }
        if (isPack) packLayers.add(layer.id)
    }
    if (packLayers.isEmpty()) return 0
    return map.queryRenderedFeatures(RectF(0f, 0f, width.toFloat(), height.toFloat()), *packLayers.toTypedArray()).size
}

/**
 * Rebuilds one GeoJSON source off the main thread, always finishing on the newest value. A new
 * [styleRevision] sends the value again, because the style may have been built from an older one.
 */
@Composable
private fun <T> GeoJsonSourceUpdates(
    view: MapView,
    sourceId: String,
    styleRevision: Int,
    value: T,
    toGeoJson: (T) -> String,
) {
    val latest by rememberUpdatedState(value)
    LaunchedEffect(view, sourceId, styleRevision) {
        snapshotFlow { latest }.collect { next ->
            val json = withContext(Dispatchers.Default) { toGeoJson(next) }
            view.getMapAsync { map ->
                val update: (Style) -> Unit = { style -> style.getSourceAs<GeoJsonSource>(sourceId)?.setGeoJson(json) }
                val currentStyle = map.style
                if (currentStyle != null && currentStyle.isFullyLoaded) update(currentStyle) else map.getStyle(update)
            }
        }
    }
}

internal fun MapLibreMap.moveTo(latitude: Double, longitude: Double, zoom: Double) {
    cameraPosition = CameraPosition.Builder().target(LatLng(latitude, longitude)).zoom(zoom).build()
}

@Composable
internal fun FullBleedOfflineMap(
    pack: InstalledPack,
    state: ScreenState,
    attempt: Int,
    events: MapEvents,
    activeTrackPoints: () -> List<TrackPoint>,
) {
    val layerSettings = state.layerSettings
    val selected = state.selected
    val gpsFix = state.gpsFix
    val followGps = state.followGps
    val displayedTrack = state.displayedTrack
    val waypoints = state.waypoints
    val activeWaypoint = state.activeWaypoint
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val mapFile = remember(pack.directory) { File(pack.directory, MAP_FILE) }
    val currentEvents by rememberUpdatedState(events)
    // Latitude, longitude, zoom, bearing, tilt; restored after rotation.
    var savedCamera by rememberSaveable(pack.id) { mutableStateOf<DoubleArray?>(null) }
    // Not keyed on the pack: switching packs shows the new map, not the old target.
    var handledFocusKey by rememberSaveable { mutableStateOf<String?>(null) }
    var handledOverview by remember { mutableIntStateOf(state.overviewRequest) }

    val view = remember {
        MapView(context).apply {
            onCreate(null)
            addOnDidFailLoadingMapListener { message ->
                proofLogW("map_failed $message")
                currentEvents.onLoadFailed()
            }
            addOnDidFinishLoadingStyleListener { currentEvents.onLoaded() }
            getMapAsync { map ->
                addOnDidFinishRenderingMapListener { fully ->
                    if (!fully || !proofLoggingEnabled(BuildConfig.DEBUG, ProofSession.requested)) return@addOnDidFinishRenderingMapListener
                    val count = runCatching { renderedPackFeatureCount(map, width, height) }.getOrNull()
                        ?: return@addOnDidFinishRenderingMapListener
                    proofLogI("map_rendered fully=true pack_features=$count")
                }
                map.uiSettings.isAttributionEnabled = false
                map.uiSettings.isLogoEnabled = false
                map.uiSettings.isCompassEnabled = false
                map.addOnMapLongClickListener { latLng ->
                    currentEvents.onLongPress(latLng.latitude, latLng.longitude)
                    true
                }
                map.addOnCameraMoveStartedListener { reason ->
                    if (reason == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) currentEvents.onUserPan()
                }
                map.addOnCameraIdleListener {
                    val camera = map.cameraPosition
                    val target = camera.target ?: return@addOnCameraIdleListener
                    savedCamera = doubleArrayOf(
                        target.latitude,
                        target.longitude,
                        camera.zoom,
                        camera.bearing,
                        camera.tilt,
                    )
                }
            }
        }
    }

    DisposableEffect(view, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> view.onStart()
                Lifecycle.Event.ON_RESUME -> view.onResume()
                Lifecycle.Event.ON_PAUSE -> view.onPause()
                Lifecycle.Event.ON_STOP -> view.onStop()
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) view.onPause()
            if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) view.onStop()
            view.onDestroy()
        }
    }

    DisposableEffect(view, context) {
        val callbacks = object : ComponentCallbacks {
            override fun onConfigurationChanged(newConfig: Configuration) = Unit

            @Deprecated("Deprecated in Java")
            override fun onLowMemory() = view.onLowMemory()
        }
        context.registerComponentCallbacks(callbacks)
        onDispose { context.unregisterComponentCallbacks(callbacks) }
    }

    var styleRevision by remember { mutableIntStateOf(0) }
    LaunchedEffect(view, pack.id, layerSettings, attempt) {
        // Reads the archive header from disk.
        val styleJson = withContext(Dispatchers.IO) {
            mapStyle(
                file = mapFile,
                settings = layerSettings,
                overlays = pack.overlays,
                selectedPlace = selected,
                gpsFix = gpsFix,
                waypoints = waypoints,
                activeWaypointId = activeWaypoint?.id,
            )
        }
        view.getMapAsync { map ->
            map.setStyle(Style.Builder().fromJson(styleJson)) { styleRevision++ }
        }
    }

    LaunchedEffect(view, pack.id) {
        val restored = savedCamera
        view.getMapAsync { map ->
            if (restored != null) {
                map.cameraPosition = CameraPosition.Builder()
                    .target(LatLng(restored[0], restored[1]))
                    .zoom(restored[2])
                    .bearing(restored[3])
                    .tilt(restored[4])
                    .build()
            } else {
                map.moveTo(pack.manifest.bounds.centerLatitude, pack.manifest.bounds.centerLongitude, 11.0)
            }
        }
    }

    val showLive = layerSettings.showGpsAndTracks
    GeoJsonSourceUpdates(view, SELECTED_PLACE_SOURCE, styleRevision, selected) { selectedPlaceGeoJson(it) }
    GeoJsonSourceUpdates(view, GPS_LOCATION_SOURCE, styleRevision, gpsFix.takeIf { showLive }) { gpsLocationGeoJson(it) }
    GeoJsonSourceUpdates(
        view,
        ACTIVE_TRACK_SOURCE,
        styleRevision,
        state.activeTrackRevision.takeIf { showLive },
    ) { revision -> trackGeoJson(if (revision == null) emptyList() else listOf(activeTrackPoints())) }
    // The live recording draws itself, so only a saved line that is not shown already is added.
    val followed = state.following?.takeIf { it.trackId != null && it.trackId != displayedTrack?.track?.id }?.line
    val savedLines = remember(displayedTrack, followed) { listOfNotNull(displayedTrack?.segments, followed?.segments) }
    GeoJsonSourceUpdates(
        view,
        SAVED_TRACK_SOURCE,
        styleRevision,
        if (showLive) savedLines else emptyList(),
    ) { tracksGeoJson(it) }
    val waypointSourceInput = remember(showLive, waypoints, activeWaypoint?.id) {
        (if (showLive) waypoints else emptyList()) to activeWaypoint?.id
    }
    GeoJsonSourceUpdates(
        view,
        WAYPOINTS_SOURCE,
        styleRevision,
        waypointSourceInput,
    ) { (shown, activeId) -> waypointsGeoJson(shown, activeId) }

    val focus = cameraFocus(pack.manifest.bounds, selected, followGps, gpsFix, activeWaypoint, displayedTrack)
    LaunchedEffect(view, focus?.key, state.overviewRequest) {
        if (state.overviewRequest != handledOverview) {
            handledOverview = state.overviewRequest
            handledFocusKey = focus?.key
            val bounds = pack.manifest.bounds
            view.getMapAsync { map -> map.moveTo(bounds.centerLatitude, bounds.centerLongitude, 11.0) }
        } else if (focus?.key != handledFocusKey) {
            handledFocusKey = focus?.key
            if (focus != null) view.getMapAsync { map -> map.moveTo(focus.latitude, focus.longitude, focus.zoom) }
        }
    }

    AndroidView(
        factory = { view },
        modifier = Modifier
            .fillMaxSize()
            .semantics { contentDescription = "Offline map" },
    )
}
