package dev.talus.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.Application
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.graphics.RectF
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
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
import java.util.Locale
import kotlin.math.abs

private const val DEFAULT_EMULATOR_MANIFEST_URL = "http://10.0.2.2:8090/trip-pack/manifest.json"
private const val PREFS_NAME = "talus_prefs"

private const val PREF_THEME = "map_theme"
private const val PREF_SHOW_BASEMAP = "show_basemap"
private const val PREF_SHOW_GPS_TRACKS = "show_gps_tracks"
private const val PREF_ENABLED_OVERLAYS = "enabled_overlays"
private const val PREF_DISPLAYED_TRACK_ID = "displayed_track_id"
private const val PREF_ACTIVE_WAYPOINT_ID = "active_waypoint_id"

/**
 * Apple Maps / iOS 18 HIG surface, vibrancy, and semantic color tokens.
 */
private data class ApplePalette(
    val glassSurface: Color,
    val bottomBarGlass: Color,
    val glassBorder: Color,
    val sheetCanvas: Color,
    val groupedCard: Color,
    val segmentedActive: Color,
    val secondaryFill: Color,
    val tertiaryFill: Color,
    val separator: Color,
    val grabber: Color,
    val label: Color,
    val secondaryLabel: Color,
    val blue: Color,
    val blueTint: Color,
    val green: Color,
    val orange: Color,
    val red: Color,
    val mapGround: Color,
)

private val AppleLightPalette = ApplePalette(
    glassSurface = Color(0xDBFFFFFF),     // rgba(255, 255, 255, 0.86)
    bottomBarGlass = Color(0xEBFFFFFF),   // rgba(255, 255, 255, 0.92)
    glassBorder = Color(0x14000000),      // rgba(0, 0, 0, 0.08)
    sheetCanvas = Color(0xFFF2F2F7),      // Apple systemGroupedBackground
    groupedCard = Color(0xFFFFFFFF),      // Apple secondarySystemGroupedBackground
    segmentedActive = Color(0xFFFFFFFF),
    secondaryFill = Color(0x1F787880),    // rgba(120, 120, 128, 0.12)
    tertiaryFill = Color(0x33787880),     // rgba(120, 120, 128, 0.20)
    separator = Color(0x223C3C43),        // rgba(60, 60, 67, 0.13)
    grabber = Color(0x3D3C3C43),          // rgba(60, 60, 67, 0.24)
    label = Color(0xFF1D1D1F),
    secondaryLabel = Color(0xAD3C3C43),   // rgba(60, 60, 67, 0.68)
    blue = Color(0xFF007AFF),             // Apple Blue
    blueTint = Color(0x18007AFF),
    green = Color(0xFF34C759),            // Apple Green
    orange = Color(0xFFFF9500),           // Apple Orange
    red = Color(0xFFFF3B30),              // Apple Red
    mapGround = Color(0xFFF5F5F2),
)

private val AppleDarkPalette = ApplePalette(
    glassSurface = Color(0xD91C1C1E),     // rgba(28, 28, 30, 0.85)
    bottomBarGlass = Color(0xE81C1C1E),   // rgba(28, 28, 30, 0.91)
    glassBorder = Color(0x1FFFFFFF),      // rgba(255, 255, 255, 0.12)
    sheetCanvas = Color(0xFF000000),      // Apple Dark systemGroupedBackground
    groupedCard = Color(0xFF1C1C1E),      // Apple Dark secondarySystemGroupedBackground
    segmentedActive = Color(0xFF2C2C2E),
    secondaryFill = Color(0x3D787880),
    tertiaryFill = Color(0x52787880),
    separator = Color(0x73545458),        // rgba(84, 84, 88, 0.45)
    grabber = Color(0x47EBEBF5),
    label = Color(0xFFF5F5F7),
    secondaryLabel = Color(0x9EEBEBF5),   // rgba(235, 235, 245, 0.62)
    blue = Color(0xFF0A84FF),             // Apple Dark Blue
    blueTint = Color(0x260A84FF),
    green = Color(0xFF30D158),            // Apple Dark Green
    orange = Color(0xFFFF9F0A),           // Apple Dark Orange
    red = Color(0xFFFF453A),              // Apple Dark Red
    mapGround = Color(0xFF0B0E13),
)

private val AppleLightColorScheme = lightColorScheme(
    primary = Color(0xFF007AFF),
    onPrimary = Color(0xFFFFFFFF),
    secondary = Color(0xFF34C759),
    onSecondary = Color(0xFFFFFFFF),
    surface = Color(0xFFFFFFFF),
    background = Color(0xFFF2F2F7),
    onBackground = Color(0xFF1D1D1F),
    onSurface = Color(0xFF1D1D1F),
    surfaceVariant = Color(0xFFE5E5EA),
    onSurfaceVariant = Color(0xFF636366),
    error = Color(0xFFFF3B30),
)

private val AppleDarkColorScheme = darkColorScheme(
    primary = Color(0xFF0A84FF),
    onPrimary = Color(0xFFFFFFFF),
    secondary = Color(0xFF30D158),
    onSecondary = Color(0xFF000000),
    surface = Color(0xFF1C1C1E),
    background = Color(0xFF000000),
    onBackground = Color(0xFFF5F5F7),
    onSurface = Color(0xFFF5F5F7),
    surfaceVariant = Color(0xFF2C2C2E),
    onSurfaceVariant = Color(0xFFAEAEB2),
    error = Color(0xFFFF453A),
)

private enum class DrawerTab {
    PACKS,
    WAYPOINTS,
    TRACKS,
    RIG_SYNC,
}

private data class WaypointDraft(
    val latitude: Double,
    val longitude: Double,
    val suggestedName: String = "",
    val suggestedCategory: WaypointCategory = WaypointCategory.CAMP,
    val elevationMeters: Double? = null,
)

class MainActivity : ComponentActivity() {
    private val incomingManifestUrl = MutableStateFlow("")
    private val incomingAutoDownload = MutableStateFlow(false)
    private val incomingInitialSearch = MutableStateFlow("")

    override fun onCreate(savedInstanceState: Bundle?) {
        applyEdgeToEdge(MapTheme.DAYLIGHT)
        super.onCreate(savedInstanceState)
        MapLibre.getInstance(applicationContext)
        ProofSession.requested = intent?.getBooleanExtra(PROOF_EXTRA, false) == true
        incomingManifestUrl.value = extractIncomingRigAddress(intent)
        incomingAutoDownload.value = intent?.getBooleanExtra("auto_download", false) == true
        incomingInitialSearch.value = intent?.getStringExtra("initial_search")?.trim().orEmpty()
        setContent {
            val model: TalusViewModel = viewModel()
            val state by model.state.collectAsStateWithLifecycle()
            val manifestOverride by incomingManifestUrl.collectAsStateWithLifecycle()
            val autoDownloadOverride by incomingAutoDownload.collectAsStateWithLifecycle()
            val initialSearchOverride by incomingInitialSearch.collectAsStateWithLifecycle()
            val theme = state.layerSettings.theme

            LaunchedEffect(theme) {
                applyEdgeToEdge(theme)
            }

            MaterialTheme(
                colorScheme = if (theme == MapTheme.NIGHT_CABIN) AppleDarkColorScheme else AppleLightColorScheme,
            ) {
                TalusCockpitScreen(
                    manifestOverride = manifestOverride,
                    onConsumeManifestOverride = { incomingManifestUrl.value = "" },
                    autoDownloadOverride = autoDownloadOverride,
                    onConsumeAutoDownload = { incomingAutoDownload.value = false },
                    initialSearchOverride = initialSearchOverride,
                    onConsumeInitialSearch = { incomingInitialSearch.value = "" },
                    model = model,
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val incoming = extractIncomingRigAddress(intent)
        if (incoming.isNotBlank()) {
            incomingManifestUrl.value = incoming
        }
        if (intent.getBooleanExtra("auto_download", false)) {
            incomingAutoDownload.value = true
        }
        if (intent.getBooleanExtra(PROOF_EXTRA, false)) {
            ProofSession.requested = true
        }
        val incomingSearch = intent.getStringExtra("initial_search")?.trim().orEmpty()
        if (incomingSearch.isNotBlank()) {
            incomingInitialSearch.value = incomingSearch
        }
    }

    private fun extractIncomingRigAddress(intent: Intent?): String {
        if (intent == null) return ""
        val raw = intent.getStringExtra("manifest_url")?.takeIf { it.isNotBlank() }
            ?: intent.dataString?.takeIf { intent.action == Intent.ACTION_VIEW && it.isNotBlank() }
            ?: return ""
        return runCatching { parseRigLink(raw) }.getOrDefault(raw)
    }

    private fun applyEdgeToEdge(theme: MapTheme) {
        if (theme == MapTheme.NIGHT_CABIN) {
            enableEdgeToEdge(
                statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
                navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            )
        } else {
            enableEdgeToEdge(
                statusBarStyle = SystemBarStyle.light(
                    android.graphics.Color.TRANSPARENT,
                    android.graphics.Color.TRANSPARENT,
                ),
                navigationBarStyle = SystemBarStyle.light(
                    android.graphics.Color.TRANSPARENT,
                    android.graphics.Color.TRANSPARENT,
                ),
            )
        }
    }
}

internal data class ConnectivityState(
    val hasNetwork: Boolean,
    val airplaneMode: Boolean,
) {
    val isOffline: Boolean get() = airplaneMode || !hasNetwork

    val badgeLabel: String
        get() = when {
            airplaneMode -> "Offline · Airplane mode"
            !hasNetwork -> "Offline · No network"
            else -> "Network connected"
        }

    val capsuleLabel: String
        get() = if (isOffline) "Offline" else "Online"
}

internal data class ScreenState(
    val pack: InstalledPack? = null,
    val packVerified: Boolean = false,
    val installedPacks: List<InstalledPack> = emptyList(),
    val preview: RemotePackPreview? = null,
    val inspecting: Boolean = false,
    val loading: Boolean = false,
    val progress: TransferProgress? = null,
    val results: List<Place> = emptyList(),
    val searched: Boolean = false,
    val filterInBounds: Boolean = true,
    val selected: Place? = null,
    val gpsFix: GpsFix? = null,
    val followGps: Boolean = false,
    val isRecordingTrack: Boolean = false,
    val activeTrackPoints: List<TrackPoint> = emptyList(),
    val activeTrackDistanceMeters: Double = 0.0,
    val savedTracks: List<SavedTrack> = emptyList(),
    val displayedTrack: SavedTrack? = null,
    val waypoints: List<Waypoint> = emptyList(),
    val activeWaypoint: Waypoint? = null,
    val layerSettings: MapLayerSettings = MapLayerSettings(),
    val error: String? = null,
)

internal class TalusViewModel(application: Application) : AndroidViewModel(application) {
    private val prefs = application.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val packs = PackStore(
        directory = File(application.filesDir, "packs"),
        sharedOverlaysDirectory = File(application.filesDir, "overlays"),
    )
    private val trackRecorder = TrackRecorder(File(application.filesDir, "tracks"))
    private val waypointStore = WaypointStore(File(application.filesDir, "waypoints"))
    private val exportsDirectory = File(application.filesDir, "exports")
    private val recorderLock = Any()

    private val current = MutableStateFlow(ScreenState(layerSettings = loadLayerSettings()))
    val state = current.asStateFlow()

    init {
        viewModelScope.launch {
            attempt {
                val snapshot = withContext(Dispatchers.IO) {
                    val activePack = runCatching { packs.installed() }.getOrNull()
                    val isVerified = activePack?.let { packs.verify(it) } ?: false
                    val installedList = packs.listInstalled()
                    val savedList = synchronized(recorderLock) { trackRecorder.listSavedTracks() }
                    val persistedTrackId = prefs.getString(PREF_DISPLAYED_TRACK_ID, null)
                    val restoredTrack = persistedTrackId?.let { id -> savedList.firstOrNull { it.id == id } }
                    val savedWaypoints = waypointStore.list()
                    val persistedWaypointId = prefs.getString(PREF_ACTIVE_WAYPOINT_ID, null)
                    val restoredWaypoint = persistedWaypointId?.let { id -> savedWaypoints.firstOrNull { it.id == id } }
                    StartupSnapshot(
                        active = activePack,
                        verified = isVerified,
                        allPacks = installedList,
                        tracks = savedList,
                        initialTrack = restoredTrack,
                        waypoints = savedWaypoints,
                        initialWaypoint = restoredWaypoint,
                    )
                }
                proofLogI("startup active=${snapshot.active?.id ?: "none"} sha256_verified=${snapshot.verified}")
                current.update {
                    it.copy(
                        pack = snapshot.active,
                        packVerified = snapshot.verified,
                        installedPacks = snapshot.allPacks,
                        savedTracks = snapshot.tracks,
                        displayedTrack = snapshot.initialTrack,
                        waypoints = snapshot.waypoints,
                        activeWaypoint = snapshot.initialWaypoint,
                    )
                }
            }
        }
    }

    private data class StartupSnapshot(
        val active: InstalledPack?,
        val verified: Boolean,
        val allPacks: List<InstalledPack>,
        val tracks: List<SavedTrack>,
        val initialTrack: SavedTrack?,
        val waypoints: List<Waypoint>,
        val initialWaypoint: Waypoint?,
    )

    fun dismissError() = current.update { it.copy(error = null) }

    fun reportError(message: String) = current.update { it.copy(error = message) }

    fun resolvePastedRigLink(rawText: String, onResolved: (String) -> Unit) {
        runCatching { parseRigLink(rawText) }
            .onSuccess { normalized ->
                current.update { it.copy(error = null) }
                onResolved(normalized)
            }
            .onFailure { error ->
                current.update { it.copy(error = error.message ?: "Clipboard has no valid Talus rig link.") }
            }
    }

    fun inspect(address: String) {
        if (current.value.loading || current.value.inspecting) return
        current.update { it.copy(inspecting = true, error = null) }
        viewModelScope.launch {
            attempt {
                val normalized = parseRigLink(address)
                val preview = packs.inspect(normalized)
                current.update { it.copy(preview = preview, error = null) }
            }
            current.update { it.copy(inspecting = false) }
        }
    }

    fun download(address: String) {
        if (current.value.loading) return
        current.update { it.copy(loading = true, error = null, progress = null) }
        viewModelScope.launch {
            var installed: InstalledPack? = null
            var allPacks: List<InstalledPack> = emptyList()
            attempt {
                val normalized = parseRigLink(address)
                val startedAssets = mutableSetOf<String>()
                installed = packs.fetch(normalized) { progress ->
                    if (startedAssets.add(progress.currentAsset)) {
                        proofLogI("transfer_start asset=${progress.currentAsset} progress=${progress.bytes} total=${progress.total}")
                    }
                    current.update { it.copy(progress = progress) }
                }
                allPacks = withContext(Dispatchers.IO) { packs.listInstalled() }
            }
            val activated = installed
            if (activated != null) {
                proofLogI(
                    "pack_installed id=${activated.id} sha256_verified=true " +
                        activated.manifest.assets.joinToString(" ") { "${it.name}=${it.sha256}" },
                )
                current.update {
                    it.copy(
                        pack = activated,
                        packVerified = true,
                        installedPacks = allPacks,
                        preview = null,
                        loading = false,
                        progress = null,
                        results = emptyList(),
                        searched = false,
                        selected = null,
                        error = null,
                    )
                }
            } else {
                current.update { it.copy(loading = false, progress = null) }
            }
        }
    }

    fun activatePack(packId: String) {
        if (current.value.loading) return
        viewModelScope.launch {
            attempt {
                val (activated, allPacks) = withContext(Dispatchers.IO) {
                    val next = packs.activate(packId)
                    next to packs.listInstalled()
                }
                current.update {
                    it.copy(
                        pack = activated,
                        packVerified = true,
                        installedPacks = allPacks,
                        results = emptyList(),
                        searched = false,
                        selected = null,
                        followGps = false,
                        error = null,
                    )
                }
            }
        }
    }

    fun deletePack(packId: String) {
        if (current.value.loading) return
        viewModelScope.launch {
            attempt {
                val previousActiveId = current.value.pack?.id
                val (remainingActive, allPacks) = withContext(Dispatchers.IO) {
                    val next = packs.delete(packId)
                    next to packs.listInstalled()
                }
                val activeChanged = previousActiveId != remainingActive?.id
                current.update {
                    it.copy(
                        pack = remainingActive,
                        packVerified = remainingActive?.verified == true,
                        installedPacks = allPacks,
                        results = if (activeChanged) emptyList() else it.results,
                        searched = if (activeChanged) false else it.searched,
                        selected = if (activeChanged) null else it.selected,
                        error = null,
                    )
                }
            }
        }
    }

    fun search(query: String) {
        val snapshot = current.value
        val pack = snapshot.pack ?: return
        viewModelScope.launch {
            attempt {
                val bounds = if (snapshot.filterInBounds) pack.manifest.bounds else null
                val results = packs.search(pack, query, bounds)
                searchProofMessage(
                    debugBuild = BuildConfig.DEBUG,
                    proofRequested = ProofSession.requested,
                    query = query,
                    packId = pack.id,
                    hitCount = results.size,
                    names = results.map { it.name },
                )?.let(::proofLogI)
                current.update { state ->
                    if (state.pack?.id == pack.id) {
                        state.copy(
                            results = results,
                            searched = true,
                            selected = results.firstOrNull() ?: state.selected,
                            followGps = if (results.isNotEmpty()) false else state.followGps,
                            error = null,
                        )
                    } else {
                        state
                    }
                }
            }
        }
    }

    fun clearSearch() {
        current.update {
            it.copy(
                results = emptyList(),
                searched = false,
            )
        }
    }

    fun toggleBoundsFilter(query: String) {
        val next = !current.value.filterInBounds
        current.update { it.copy(filterInBounds = next) }
        if (current.value.searched && query.isNotBlank()) {
            search(query)
        }
    }

    fun select(place: Place?) = current.update {
        it.copy(
            selected = place,
            followGps = if (place != null) false else it.followGps,
        )
    }

    fun onGpsFix(fix: GpsFix) {
        val (recording, points, distance) = synchronized(recorderLock) {
            if (trackRecorder.isRecording) {
                val updated = trackRecorder.recordFix(fix)
                Triple(true, updated, trackRecorder.currentDistanceMeters)
            } else {
                Triple(false, emptyList(), 0.0)
            }
        }
        current.update {
            if (recording) {
                it.copy(
                    gpsFix = fix,
                    isRecordingTrack = true,
                    activeTrackPoints = points,
                    activeTrackDistanceMeters = distance,
                )
            } else {
                it.copy(gpsFix = fix)
            }
        }
    }

    fun setFollowGps(enabled: Boolean) {
        current.update {
            it.copy(
                followGps = enabled,
                selected = if (enabled) null else it.selected,
            )
        }
    }

    fun startTrackRecording(customName: String? = null) {
        val existingFix = current.value.gpsFix
        val (points, distance) = synchronized(recorderLock) {
            val defaultName = customName?.takeIf { it.isNotBlank() }
                ?: current.value.pack?.manifest?.title?.substringBefore(",")?.trim()?.let { "$it Trail" }
                ?: TrackRecorder.defaultTrackName()
            trackRecorder.start(defaultName)
            val initial = if (existingFix != null) trackRecorder.recordFix(existingFix) else emptyList()
            initial to trackRecorder.currentDistanceMeters
        }
        current.update {
            it.copy(
                isRecordingTrack = true,
                activeTrackPoints = points,
                activeTrackDistanceMeters = distance,
                error = null,
            )
        }
    }

    fun stopAndSaveTrackRecording() {
        viewModelScope.launch {
            attempt {
                val (saved, allTracks) = withContext(Dispatchers.IO) {
                    synchronized(recorderLock) {
                        val track = trackRecorder.stopAndSave()
                        track to trackRecorder.listSavedTracks()
                    }
                }
                persistDisplayedTrackId(saved.id)
                current.update {
                    it.copy(
                        isRecordingTrack = false,
                        activeTrackPoints = emptyList(),
                        activeTrackDistanceMeters = 0.0,
                        savedTracks = allTracks,
                        displayedTrack = saved,
                        error = null,
                    )
                }
            }
        }
    }

    fun toggleSavedTrackDisplay(track: SavedTrack) {
        val next = if (current.value.displayedTrack?.id == track.id) null else track
        persistDisplayedTrackId(next?.id)
        current.update {
            it.copy(
                displayedTrack = next,
                selected = if (next != null) null else it.selected,
                followGps = if (next != null) false else it.followGps,
            )
        }
    }

    fun deleteSavedTrack(trackId: String) {
        viewModelScope.launch {
            attempt {
                val remaining = withContext(Dispatchers.IO) {
                    synchronized(recorderLock) {
                        trackRecorder.deleteTrack(trackId)
                        trackRecorder.listSavedTracks()
                    }
                }
                val wasDisplayed = current.value.displayedTrack?.id == trackId
                if (wasDisplayed) persistDisplayedTrackId(null)
                current.update {
                    it.copy(
                        savedTracks = remaining,
                        displayedTrack = if (wasDisplayed) null else it.displayedTrack,
                        error = null,
                    )
                }
            }
        }
    }

    fun addWaypoint(
        name: String,
        latitude: Double,
        longitude: Double,
        category: WaypointCategory,
        note: String,
        elevationMeters: Double? = null,
    ) {
        viewModelScope.launch {
            attempt {
                val (created, all) = withContext(Dispatchers.IO) {
                    val wp = waypointStore.add(
                        name = name,
                        latitude = latitude,
                        longitude = longitude,
                        category = category,
                        note = note,
                        elevationMeters = elevationMeters,
                    )
                    wp to waypointStore.list()
                }
                persistActiveWaypointId(created.id)
                current.update {
                    it.copy(
                        waypoints = all,
                        activeWaypoint = created,
                        selected = null,
                        error = null,
                    )
                }
            }
        }
    }

    fun toggleActiveWaypoint(waypoint: Waypoint?) {
        val next = when {
            waypoint == null -> null
            current.value.activeWaypoint?.id == waypoint.id -> null
            else -> waypoint
        }
        persistActiveWaypointId(next?.id)
        current.update {
            it.copy(
                activeWaypoint = next,
                selected = if (next != null) null else it.selected,
                error = null,
            )
        }
    }

    fun deleteWaypoint(id: String) {
        viewModelScope.launch {
            attempt {
                val remaining = withContext(Dispatchers.IO) {
                    waypointStore.delete(id)
                    waypointStore.list()
                }
                val wasActive = current.value.activeWaypoint?.id == id
                if (wasActive) persistActiveWaypointId(null)
                current.update {
                    it.copy(
                        waypoints = remaining,
                        activeWaypoint = if (wasActive) null else it.activeWaypoint,
                        error = null,
                    )
                }
            }
        }
    }

    fun exportWaypointsGpx(onReady: (File) -> Unit) {
        viewModelScope.launch {
            attempt {
                val exported = withContext(Dispatchers.IO) {
                    waypointStore.exportGpx(exportsDirectory)
                }
                onReady(exported)
            }
        }
    }

    fun setTheme(theme: MapTheme) {
        updateLayerSettings { it.copy(theme = theme) }
    }

    fun toggleTheme() {
        val next = if (current.value.layerSettings.theme == MapTheme.DAYLIGHT) {
            MapTheme.NIGHT_CABIN
        } else {
            MapTheme.DAYLIGHT
        }
        setTheme(next)
    }

    fun toggleBasemap() {
        updateLayerSettings { it.copy(showBasemap = !it.showBasemap) }
    }

    fun toggleGpsAndTracksLayer() {
        updateLayerSettings { it.copy(showGpsAndTracks = !it.showGpsAndTracks) }
    }

    fun toggleOverlay(role: OverlayRole) {
        updateLayerSettings { settings ->
            val updated = if (role in settings.enabledOverlays) {
                settings.enabledOverlays - role
            } else {
                settings.enabledOverlays + role
            }
            settings.copy(enabledOverlays = updated)
        }
    }

    private fun updateLayerSettings(transform: (MapLayerSettings) -> MapLayerSettings) {
        val next = transform(current.value.layerSettings)
        prefs.edit()
            .putString(PREF_THEME, next.theme.name)
            .putBoolean(PREF_SHOW_BASEMAP, next.showBasemap)
            .putBoolean(PREF_SHOW_GPS_TRACKS, next.showGpsAndTracks)
            .putStringSet(PREF_ENABLED_OVERLAYS, next.enabledOverlays.map { it.name }.toSet())
            .apply()
        current.update { it.copy(layerSettings = next) }
    }

    private fun loadLayerSettings(): MapLayerSettings {
        val themeName = prefs.getString(PREF_THEME, MapTheme.DAYLIGHT.name)
        val theme = MapTheme.entries.firstOrNull { it.name == themeName } ?: MapTheme.DAYLIGHT
        val showBasemap = prefs.getBoolean(PREF_SHOW_BASEMAP, true)
        val showGps = prefs.getBoolean(PREF_SHOW_GPS_TRACKS, true)
        val defaultOverlays = OverlayRole.entries.filter { it.defaultEnabled }.map { it.name }.toSet()
        val storedOverlays = prefs.getStringSet(PREF_ENABLED_OVERLAYS, defaultOverlays).orEmpty()
        val overlays = storedOverlays.mapNotNull { name ->
            OverlayRole.entries.firstOrNull { it.name == name }
        }.toSet()
        return MapLayerSettings(
            theme = theme,
            showBasemap = showBasemap,
            showGpsAndTracks = showGps,
            enabledOverlays = overlays,
        )
    }

    private fun persistDisplayedTrackId(trackId: String?) {
        prefs.edit().apply {
            if (trackId == null) remove(PREF_DISPLAYED_TRACK_ID)
            else putString(PREF_DISPLAYED_TRACK_ID, trackId)
        }.apply()
    }

    private fun persistActiveWaypointId(waypointId: String?) {
        prefs.edit().apply {
            if (waypointId == null) remove(PREF_ACTIVE_WAYPOINT_ID)
            else putString(PREF_ACTIVE_WAYPOINT_ID, waypointId)
        }.apply()
    }

    private suspend fun attempt(block: suspend () -> Unit) {
        try {
            block()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            proofLogW("error ${error.message}")
            current.update { it.copy(error = error.message ?: "The operation failed.") }
        }
    }
}

private fun hasLocationPermission(context: Context): Boolean =
    context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
        context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

@SuppressLint("MissingPermission")
@Composable
private fun rememberLiveGpsUpdates(
    hasPermission: Boolean,
    onFix: (GpsFix) -> Unit,
) {
    val context = LocalContext.current
    DisposableEffect(context, hasPermission) {
        if (!hasPermission) return@DisposableEffect onDispose {}
        val locationManager = context.getSystemService(LocationManager::class.java)
            ?: return@DisposableEffect onDispose {}

        val listener = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                val fix = runCatching {
                    GpsFix(
                        latitude = location.latitude,
                        longitude = location.longitude,
                        elevationMeters = if (location.hasAltitude()) location.altitude else null,
                        accuracyMeters = if (location.hasAccuracy()) location.accuracy else null,
                        timeEpochMs = location.time.takeIf { it > 0L } ?: System.currentTimeMillis(),
                    )
                }.getOrNull() ?: return
                onFix(fix)
            }

            @Deprecated("Deprecated in Java")
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
            override fun onProviderEnabled(provider: String) = Unit
            override fun onProviderDisabled(provider: String) = Unit
        }

        val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
        for (provider in providers) {
            runCatching {
                if (locationManager.allProviders.contains(provider)) {
                    locationManager.requestLocationUpdates(
                        provider,
                        400L,
                        0f,
                        listener,
                        Looper.getMainLooper(),
                    )
                }
            }
        }

        onDispose {
            runCatching { locationManager.removeUpdates(listener) }
        }
    }
}

@Composable
private fun rememberConnectivityState(): State<ConnectivityState> {
    val context = LocalContext.current
    val state = remember { mutableStateOf(readConnectivity(context)) }
    DisposableEffect(context) {
        val manager = context.getSystemService(ConnectivityManager::class.java)
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                state.value = readConnectivity(context)
            }

            override fun onLost(network: Network) {
                state.value = readConnectivity(context)
            }

            override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                state.value = readConnectivity(context)
            }
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                state.value = readConnectivity(context)
            }
        }
        runCatching { manager?.registerDefaultNetworkCallback(callback) }
        val filter = IntentFilter(Intent.ACTION_AIRPLANE_MODE_CHANGED)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            context.registerReceiver(receiver, filter)
        }
        state.value = readConnectivity(context)
        onDispose {
            runCatching { manager?.unregisterNetworkCallback(callback) }
            runCatching { context.unregisterReceiver(receiver) }
        }
    }
    return state
}

private fun readConnectivity(context: Context): ConnectivityState {
    val airplane = runCatching {
        Settings.Global.getInt(context.contentResolver, Settings.Global.AIRPLANE_MODE_ON, 0) != 0
    }.getOrDefault(false)
    val manager = context.getSystemService(ConnectivityManager::class.java)
    val active = manager?.activeNetwork
    val capabilities = active?.let { manager.getNetworkCapabilities(it) }
    val connected = capabilities != null &&
        capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
        !airplane
    return ConnectivityState(hasNetwork = connected, airplaneMode = airplane)
}

@Composable
private fun TalusCockpitScreen(
    manifestOverride: String,
    onConsumeManifestOverride: () -> Unit,
    autoDownloadOverride: Boolean = false,
    onConsumeAutoDownload: () -> Unit = {},
    initialSearchOverride: String = "",
    onConsumeInitialSearch: () -> Unit = {},
    model: TalusViewModel = viewModel(),
) {
    val context = LocalContext.current
    val state by model.state.collectAsStateWithLifecycle()
    val connectivity by rememberConnectivityState()
    val focusManager = LocalFocusManager.current
    val night = state.layerSettings.theme == MapTheme.NIGHT_CABIN
    val palette = if (night) AppleDarkPalette else AppleLightPalette

    var hasLocPerm by remember { mutableStateOf(hasLocationPermission(context)) }
    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestMultiplePermissions(),
    ) { grants ->
        hasLocPerm = grants.values.any { it } || hasLocationPermission(context)
    }

    rememberLiveGpsUpdates(hasPermission = hasLocPerm, onFix = model::onGpsFix)

    var address by rememberSaveable {
        mutableStateOf(manifestOverride.ifBlank { DEFAULT_EMULATOR_MANIFEST_URL })
    }
    var search by rememberSaveable { mutableStateOf("") }
    var showSearchOverlay by rememberSaveable { mutableStateOf(false) }
    var showLayersSheet by rememberSaveable { mutableStateOf(false) }
    var activeDrawerTab by rememberSaveable { mutableStateOf<DrawerTab?>(null) }
    var waypointDraft by remember { mutableStateOf<WaypointDraft?>(null) }
    var overviewTrigger by remember { mutableIntStateOf(0) }
    var wasLoading by remember { mutableStateOf(false) }

    val pasteFromClipboard: () -> Unit = {
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        val rawClip = clipboard?.primaryClip
            ?.takeIf { it.itemCount > 0 }
            ?.getItemAt(0)
            ?.coerceToText(context)
            ?.toString()
            .orEmpty()
        if (rawClip.isBlank()) {
            model.reportError("Clipboard is empty — copy a Talus rig URL or QR text first.")
        } else {
            model.resolvePastedRigLink(rawClip) { normalized ->
                address = normalized
            }
        }
    }

    LaunchedEffect(manifestOverride, autoDownloadOverride) {
        if (manifestOverride.isNotBlank()) {
            address = manifestOverride
            if (autoDownloadOverride) {
                model.download(manifestOverride)
                onConsumeAutoDownload()
            } else if (state.pack != null) {
                activeDrawerTab = DrawerTab.RIG_SYNC
            }
            onConsumeManifestOverride()
        }
    }

    LaunchedEffect(initialSearchOverride, state.pack?.id) {
        if (initialSearchOverride.isNotBlank() && state.pack != null) {
            search = initialSearchOverride
            model.search(initialSearchOverride)
            onConsumeInitialSearch()
        }
    }

    LaunchedEffect(state.loading, state.pack?.id) {
        if (wasLoading && !state.loading && state.pack != null) {
            activeDrawerTab = null
        }
        wasLoading = state.loading
    }

    if (showLayersSheet) {
        AppleLayersSheet(
            settings = state.layerSettings,
            availableOverlays = state.pack?.overlays.orEmpty(),
            palette = palette,
            onDismiss = { showLayersSheet = false },
            onSelectTheme = model::setTheme,
            onToggleBasemap = model::toggleBasemap,
            onToggleGpsAndTracks = model::toggleGpsAndTracksLayer,
            onToggleOverlay = model::toggleOverlay,
        )
    }

    waypointDraft?.let { draft ->
        AppleWaypointComposerSheet(
            draft = draft,
            palette = palette,
            onDismiss = { waypointDraft = null },
            onSave = { name, category, note ->
                model.addWaypoint(
                    name = name,
                    latitude = draft.latitude,
                    longitude = draft.longitude,
                    category = category,
                    note = note,
                    elevationMeters = draft.elevationMeters,
                )
                waypointDraft = null
            },
        )
    }

    activeDrawerTab?.let { tab ->
        AppleFieldDrawerSheet(
            currentTab = tab,
            onSelectTab = { activeDrawerTab = it },
            onDismiss = { activeDrawerTab = null },
            palette = palette,
            packs = state.installedPacks,
            activePackId = state.pack?.id,
            onActivatePack = model::activatePack,
            onDeletePack = model::deletePack,
            waypoints = state.waypoints,
            activeWaypointId = state.activeWaypoint?.id,
            gpsFix = state.gpsFix,
            onDropPinAtCenter = {
                val centerLat = state.gpsFix?.latitude ?: state.pack?.manifest?.bounds?.centerLatitude ?: 39.2508
                val centerLon = state.gpsFix?.longitude ?: state.pack?.manifest?.bounds?.centerLongitude ?: -106.2925
                activeDrawerTab = null
                waypointDraft = WaypointDraft(
                    latitude = centerLat,
                    longitude = centerLon,
                    elevationMeters = state.gpsFix?.elevationMeters,
                )
            },
            onToggleTargetWaypoint = { wp ->
                model.toggleActiveWaypoint(wp)
                activeDrawerTab = null
            },
            onDeleteWaypoint = model::deleteWaypoint,
            onExportAndShareWaypoints = {
                model.exportWaypointsGpx { exportedFile ->
                    runCatching {
                        shareGpxFile(context, exportedFile, "Share Talus waypoints GPX")
                    }.onFailure { err ->
                        model.reportError(err.message ?: "Unable to open Android GPX share sheet.")
                    }
                }
            },
            savedTracks = state.savedTracks,
            displayedTrackId = state.displayedTrack?.id,
            isRecording = state.isRecordingTrack,
            activePointCount = state.activeTrackPoints.size,
            activeDistanceMeters = state.activeTrackDistanceMeters,
            onStartRecording = {
                if (!hasLocPerm) {
                    permissionLauncher.launch(
                        arrayOf(
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION,
                        ),
                    )
                }
                model.startTrackRecording()
            },
            onStopRecording = model::stopAndSaveTrackRecording,
            onToggleTrackDisplay = { track ->
                model.toggleSavedTrackDisplay(track)
                activeDrawerTab = null
            },
            onShareTrack = { track ->
                runCatching {
                    shareGpxFile(context, track.file, "Share ${track.name} GPX")
                }.onFailure { err ->
                    model.reportError(err.message ?: "Unable to share GPX track.")
                }
            },
            onDeleteTrack = model::deleteSavedTrack,
            address = address,
            onAddressChange = { address = it },
            onPasteClipboardLink = pasteFromClipboard,
            loading = state.loading,
            inspecting = state.inspecting,
            progress = state.progress,
            preview = state.preview,
            error = state.error,
            onInspect = {
                focusManager.clearFocus()
                model.inspect(address)
            },
            onDownload = {
                focusManager.clearFocus()
                model.download(address)
            },
            onDownloadRigPack = { rigPack ->
                focusManager.clearFocus()
                address = rigPack.manifestUri.toString()
                model.download(rigPack.manifestUri.toString())
            },
        )
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.mapGround),
    ) {
        val activePack = state.pack
        if (activePack != null) {
            FullBleedOfflineMap(
                pack = activePack,
                layerSettings = state.layerSettings,
                selected = state.selected,
                gpsFix = state.gpsFix,
                followGps = state.followGps,
                activeTrackPoints = state.activeTrackPoints,
                displayedTrack = state.displayedTrack,
                waypoints = state.waypoints,
                activeWaypoint = state.activeWaypoint,
                overviewTrigger = overviewTrigger,
                onMapLongPress = { lat, lon ->
                    focusManager.clearFocus()
                    showSearchOverlay = false
                    waypointDraft = WaypointDraft(
                        latitude = lat,
                        longitude = lon,
                    )
                },
            )
        } else {
            EmptyCartographicBackdrop(palette = palette)
        }

        // Top Floating Apple Maps Capsule Search Bar + Live Recording Pill + Search Dropdown
        Column(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .statusBarsPadding()
                .padding(start = 16.dp, end = 16.dp, top = 8.dp)
                .fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            AppleSearchCapsule(
                pack = activePack,
                connectivity = connectivity,
                query = search,
                palette = palette,
                onQueryChange = {
                    search = it
                    if (it.isBlank()) {
                        showSearchOverlay = false
                    }
                },
                onSearch = {
                    if (search.isNotBlank()) {
                        focusManager.clearFocus()
                        model.search(search)
                        showSearchOverlay = true
                    }
                },
                onClearSearch = {
                    search = ""
                    showSearchOverlay = false
                    model.clearSearch()
                    focusManager.clearFocus()
                },
            )

            if (activePack != null && state.isRecordingTrack) {
                Surface(
                    onClick = model::stopAndSaveTrackRecording,
                    enabled = state.activeTrackPoints.isNotEmpty(),
                    color = palette.red,
                    shape = RoundedCornerShape(999.dp),
                    shadowElevation = 6.dp,
                    modifier = Modifier.height(30.dp),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(7.dp)
                                .background(Color.White, RoundedCornerShape(1.5.dp)),
                        )
                        Text(
                            text = "REC · ${state.activeTrackPoints.size} pts · ${formatCompactDistance(state.activeTrackDistanceMeters)}",
                            style = TextStyle(
                                color = Color.White,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                fontFeatureSettings = "tnum",
                            ),
                        )
                    }
                }
            }

            state.error?.takeIf { activePack != null && activeDrawerTab == null }?.let { message ->
                Surface(
                    color = palette.glassSurface,
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(0.5.dp, palette.red.copy(alpha = 0.45f)),
                    shadowElevation = 6.dp,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = message,
                            color = palette.red,
                            fontSize = 13.sp,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = "Dismiss",
                            color = palette.blue,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .padding(start = 12.dp)
                                .clickable(onClick = model::dismissError),
                        )
                    }
                }
            }

            if (activePack != null && showSearchOverlay && state.searched) {
                AppleSearchDropdownCard(
                    results = state.results,
                    selected = state.selected,
                    filterInBounds = state.filterInBounds,
                    palette = palette,
                    onToggleBounds = { model.toggleBoundsFilter(search) },
                    onSelectPlace = { place ->
                        focusManager.clearFocus()
                        model.select(place)
                        showSearchOverlay = false
                    },
                    onPinPlace = { place ->
                        focusManager.clearFocus()
                        model.select(place)
                        showSearchOverlay = false
                        waypointDraft = WaypointDraft(
                            latitude = place.latitude,
                            longitude = place.longitude,
                            suggestedName = place.name,
                            suggestedCategory = inferWaypointCategory(place.category),
                        )
                    },
                    onClose = { showSearchOverlay = false },
                )
            }
        }

        // Onboarding Inset-Grouped Card when no local pack is installed yet
        if (activePack == null && activeDrawerTab == null) {
            Surface(
                color = palette.glassSurface,
                shape = RoundedCornerShape(20.dp),
                border = BorderStroke(0.5.dp, palette.glassBorder),
                shadowElevation = 12.dp,
                modifier = Modifier
                    .align(Alignment.Center)
                    .padding(horizontal = 16.dp)
                    .fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(vertical = 8.dp)) {
                    RigTransferInsetContent(
                        address = address,
                        onAddressChange = { address = it },
                        onPasteClipboardLink = pasteFromClipboard,
                        loading = state.loading,
                        inspecting = state.inspecting,
                        progress = state.progress,
                        preview = state.preview,
                        error = state.error,
                        palette = palette,
                        insideGroupedSheet = false,
                        onInspect = {
                            focusManager.clearFocus()
                            model.inspect(address)
                        },
                        onDownload = {
                            focusManager.clearFocus()
                            model.download(address)
                        },
                        onDownloadRigPack = { rigPack ->
                            focusManager.clearFocus()
                            address = rigPack.manifestUri.toString()
                            model.download(rigPack.manifestUri.toString())
                        },
                    )
                }
            }
        }

        // Single Cohesive Right-Edge Vertical Glass Pill (Layers, Dark/Light, Locate/Follow, Record)
        if (activePack != null) {
            AppleRightControlPill(
                night = night,
                followGps = state.followGps,
                isRecording = state.isRecordingTrack,
                canSaveRecording = state.activeTrackPoints.isNotEmpty(),
                palette = palette,
                onOpenLayers = { showLayersSheet = true },
                onToggleTheme = model::toggleTheme,
                onToggleFollow = {
                    if (!hasLocPerm) {
                        permissionLauncher.launch(
                            arrayOf(
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION,
                            ),
                        )
                    } else {
                        model.setFollowGps(!state.followGps)
                    }
                },
                onStartRecording = {
                    if (!hasLocPerm) {
                        permissionLauncher.launch(
                            arrayOf(
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION,
                            ),
                        )
                    }
                    model.startTrackRecording()
                },
                onStopAndSaveRecording = model::stopAndSaveTrackRecording,
                modifier = Modifier
                    .align(Alignment.CenterEnd)
                    .padding(end = 14.dp),
            )

            // Apple Maps Bottom Grabber Sheet Bar
            AppleBottomGrabberBar(
                pack = activePack,
                packCount = state.installedPacks.size,
                verified = state.packVerified,
                isOffline = connectivity.isOffline,
                gpsFix = state.gpsFix,
                followGps = state.followGps,
                selected = state.selected,
                activeWaypoint = state.activeWaypoint,
                waypointCount = state.waypoints.size,
                displayedTrack = state.displayedTrack,
                savedTrackCount = state.savedTracks.size,
                palette = palette,
                onExpandPacks = { activeDrawerTab = DrawerTab.PACKS },
                onExpandWaypoints = { activeDrawerTab = DrawerTab.WAYPOINTS },
                onExpandTracks = { activeDrawerTab = DrawerTab.TRACKS },
                onExpandRigSync = { activeDrawerTab = DrawerTab.RIG_SYNC },
                onClearActiveWaypoint = { model.toggleActiveWaypoint(null) },
                onResetOverview = {
                    model.select(null)
                    model.toggleActiveWaypoint(null)
                    model.setFollowGps(false)
                    overviewTrigger++
                },
                modifier = Modifier.align(Alignment.BottomCenter),
            )
        }
    }
}

@Composable
private fun EmptyCartographicBackdrop(palette: ApplePalette) {
    Canvas(modifier = Modifier.fillMaxSize()) {
        val step = 42.dp.toPx()
        var x = 0f
        while (x <= size.width) {
            drawLine(
                color = palette.separator,
                start = Offset(x, 0f),
                end = Offset(x, size.height),
                strokeWidth = 1f,
            )
            x += step
        }
        var y = 0f
        while (y <= size.height) {
            drawLine(
                color = palette.separator,
                start = Offset(0f, y),
                end = Offset(size.width, y),
                strokeWidth = 1f,
            )
            y += step
        }
    }
}

@Suppress("DEPRECATION")
@Composable
private fun AppleSearchCapsule(
    pack: InstalledPack?,
    connectivity: ConnectivityState,
    query: String,
    palette: ApplePalette,
    onQueryChange: (String) -> Unit,
    onSearch: () -> Unit,
    onClearSearch: () -> Unit,
) {
    val shortRegion = remember(pack?.manifest?.title) {
        pack?.manifest?.title
            ?.substringBefore(",")
            ?.removeSuffix(" Basemap")
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
    }

    Surface(
        color = palette.glassSurface,
        shape = RoundedCornerShape(999.dp),
        border = BorderStroke(0.5.dp, palette.glassBorder),
        shadowElevation = 8.dp,
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            SearchMagnifierIcon(color = palette.secondaryLabel)

            Box(
                modifier = Modifier.weight(1f),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (query.isEmpty()) {
                    Text(
                        text = if (shortRegion != null) "Search $shortRegion…" else "Search offline maps…",
                        color = palette.secondaryLabel,
                        fontSize = 15.sp,
                        letterSpacing = (-0.2).sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (pack != null) {
                    BasicTextField(
                        value = query,
                        onValueChange = onQueryChange,
                        singleLine = true,
                        textStyle = TextStyle(
                            color = palette.label,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Normal,
                            letterSpacing = (-0.2).sp,
                        ),
                        cursorBrush = SolidColor(palette.blue),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { onSearch() }),
                        modifier = Modifier
                            .fillMaxWidth()
                            .semantics { contentDescription = "Find a place" },
                    )
                }
            }

            if (pack != null && query.isNotBlank()) {
                // Authentic iOS circular clear icon
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(20.dp)
                        .clip(CircleShape)
                        .background(palette.tertiaryFill)
                        .clickable(role = Role.Button, onClick = onClearSearch)
                        .semantics { contentDescription = "Clear" },
                ) {
                    Canvas(modifier = Modifier.size(8.dp)) {
                        val s = 1.6.dp.toPx()
                        drawLine(palette.secondaryLabel, Offset(0f, 0f), Offset(size.width, size.height), s, StrokeCap.Round)
                        drawLine(palette.secondaryLabel, Offset(size.width, 0f), Offset(0f, size.height), s, StrokeCap.Round)
                    }
                }

                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .height(28.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(palette.blue)
                        .clickable(role = Role.Button, onClick = onSearch)
                        .padding(horizontal = 12.dp),
                ) {
                    Text(
                        text = "Search",
                        color = Color.White,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(palette.secondaryFill)
                    .padding(horizontal = 9.dp, vertical = 5.dp)
                    .semantics { contentDescription = connectivity.badgeLabel },
            ) {
                Box(
                    modifier = Modifier
                        .size(6.5.dp)
                        .clip(CircleShape)
                        .background(if (connectivity.isOffline) palette.orange else palette.green),
                )
                Text(
                    text = connectivity.capsuleLabel,
                    color = palette.secondaryLabel,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        }
    }
}

@Composable
private fun AppleSearchDropdownCard(
    results: List<Place>,
    selected: Place?,
    filterInBounds: Boolean,
    palette: ApplePalette,
    onToggleBounds: () -> Unit,
    onSelectPlace: (Place) -> Unit,
    onPinPlace: (Place) -> Unit,
    onClose: () -> Unit,
) {
    Surface(
        color = palette.glassSurface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(0.5.dp, palette.glassBorder),
        shadowElevation = 10.dp,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Matching places (${results.size})",
                    style = TextStyle(
                        color = palette.label,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = (-0.2).sp,
                        fontFeatureSettings = "tnum",
                    ),
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (filterInBounds) "In Bounds ✓" else "All Pack",
                        color = palette.blue,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.clickable(role = Role.Button, onClick = onToggleBounds),
                    )
                    Text(
                        text = "Done",
                        color = palette.blue,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .clickable(role = Role.Button, onClick = onClose)
                            .semantics { contentDescription = "Close" },
                    )
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = palette.separator)

            if (results.isEmpty()) {
                Text(
                    text = "No matching offline places in this pack.",
                    color = palette.secondaryLabel,
                    fontSize = 14.sp,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                )
            } else {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 220.dp),
                ) {
                    itemsIndexed(
                        items = results,
                        key = { _, it -> "${it.name}:${it.longitude}:${it.latitude}" },
                    ) { index, place ->
                        if (index > 0) {
                            HorizontalDivider(
                                modifier = Modifier.padding(start = 16.dp),
                                thickness = 0.5.dp,
                                color = palette.separator,
                            )
                        }
                        val isSelected = selected == place
                        val category = place.category.replace('_', ' ').ifBlank { "place" }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(if (isSelected) palette.blueTint else Color.Transparent)
                                .clickable { onSelectPlace(place) }
                                .padding(horizontal = 16.dp, vertical = 11.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = place.name,
                                    color = palette.label,
                                    fontSize = 15.sp,
                                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                                    letterSpacing = (-0.2).sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = category,
                                    color = palette.secondaryLabel,
                                    fontSize = 12.sp,
                                    maxLines = 1,
                                )
                            }
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                modifier = Modifier.padding(start = 10.dp),
                            ) {
                                Text(
                                    text = formatCoordinate(place.latitude, place.longitude),
                                    style = TextStyle(
                                        color = palette.secondaryLabel,
                                        fontSize = 12.sp,
                                        fontFeatureSettings = "tnum",
                                    ),
                                )
                                Text(
                                    text = "+ Pin",
                                    color = palette.blue,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(palette.secondaryFill)
                                        .clickable(role = Role.Button) { onPinPlace(place) }
                                        .padding(horizontal = 9.dp, vertical = 4.dp)
                                        .semantics { contentDescription = "Pin ${place.name} as waypoint" },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun AppleRightControlPill(
    night: Boolean,
    followGps: Boolean,
    isRecording: Boolean,
    canSaveRecording: Boolean,
    palette: ApplePalette,
    onOpenLayers: () -> Unit,
    onToggleTheme: () -> Unit,
    onToggleFollow: () -> Unit,
    onStartRecording: () -> Unit,
    onStopAndSaveRecording: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        color = palette.glassSurface,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(0.5.dp, palette.glassBorder),
        shadowElevation = 8.dp,
        modifier = modifier.width(44.dp),
    ) {
        Column(modifier = Modifier.width(44.dp)) {
            ApplePillCell(
                description = "Layers",
                activeTint = Color.Transparent,
                onClick = onOpenLayers,
            ) {
                LayersVectorIcon(color = palette.label)
            }

            HorizontalDivider(
                modifier = Modifier.padding(horizontal = 8.dp),
                thickness = 0.5.dp,
                color = palette.separator,
            )

            ApplePillCell(
                description = if (night) "Daylight" else "Night Cabin",
                activeTint = if (night) palette.blueTint else Color.Transparent,
                onClick = onToggleTheme,
            ) {
                ThemeVectorIcon(
                    night = night,
                    color = if (night) palette.blue else palette.label,
                )
            }

            HorizontalDivider(
                modifier = Modifier.padding(horizontal = 8.dp),
                thickness = 0.5.dp,
                color = palette.separator,
            )

            ApplePillCell(
                description = if (followGps) "Following GPS" else "Follow GPS",
                activeTint = if (followGps) palette.blueTint else Color.Transparent,
                onClick = onToggleFollow,
            ) {
                AppleLocateArrowIcon(
                    filled = followGps,
                    color = if (followGps) palette.blue else palette.label,
                )
            }

            HorizontalDivider(
                modifier = Modifier.padding(horizontal = 8.dp),
                thickness = 0.5.dp,
                color = palette.separator,
            )

            if (!isRecording) {
                ApplePillCell(
                    description = "Record track",
                    activeTint = Color.Transparent,
                    onClick = onStartRecording,
                ) {
                    Canvas(modifier = Modifier.size(18.dp)) {
                        drawCircle(
                            color = palette.secondaryLabel.copy(alpha = 0.45f),
                            radius = size.minDimension / 2f,
                            style = Stroke(width = 1.4.dp.toPx()),
                        )
                        drawCircle(
                            color = palette.red,
                            radius = 4.6.dp.toPx(),
                        )
                    }
                }
            } else {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(44.dp)
                        .background(palette.red)
                        .clickable(
                            enabled = canSaveRecording,
                            role = Role.Button,
                            onClick = onStopAndSaveRecording,
                        )
                        .semantics { contentDescription = "Stop & save GPX" },
                ) {
                    Box(
                        modifier = Modifier
                            .size(11.dp)
                            .background(Color.White, RoundedCornerShape(2.dp)),
                    )
                }
            }
        }
    }
}

@Composable
private fun ApplePillCell(
    description: String,
    activeTint: Color,
    onClick: () -> Unit,
    icon: @Composable () -> Unit,
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(44.dp)
            .background(activeTint)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description },
    ) {
        icon()
    }
}

@Composable
private fun AppleBottomGrabberBar(
    pack: InstalledPack,
    packCount: Int,
    verified: Boolean,
    isOffline: Boolean,
    gpsFix: GpsFix?,
    followGps: Boolean,
    selected: Place?,
    activeWaypoint: Waypoint?,
    waypointCount: Int,
    displayedTrack: SavedTrack?,
    savedTrackCount: Int,
    palette: ApplePalette,
    onExpandPacks: () -> Unit,
    onExpandWaypoints: () -> Unit,
    onExpandTracks: () -> Unit,
    onExpandRigSync: () -> Unit,
    onClearActiveWaypoint: () -> Unit,
    onResetOverview: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        color = palette.bottomBarGlass,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
        border = BorderStroke(0.5.dp, palette.glassBorder),
        shadowElevation = 12.dp,
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding(),
        ) {
            // iOS 36dp × 5dp grabber handle pill
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(role = Role.Button, onClick = onExpandPacks)
                    .padding(top = 8.dp, bottom = 6.dp),
            ) {
                Box(
                    modifier = Modifier
                        .width(36.dp)
                        .height(5.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(palette.grabber),
                )
            }

            // Main region title + iOS capsule action buttons
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 18.dp, end = 16.dp, bottom = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .clickable(role = Role.Button, onClick = onExpandPacks),
                    verticalArrangement = Arrangement.spacedBy(1.dp),
                ) {
                    Text(
                        text = pack.manifest.title,
                        color = palette.label,
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = (-0.35).sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val packsWord = if (packCount == 1) "1 pack" else "$packCount packs"
                    val stateWord = if (isOffline) "Offline" else "Ready"
                    Text(
                        text = "${pack.manifest.placeCount} places · $packsWord · $stateWord",
                        style = TextStyle(
                            color = palette.secondaryLabel,
                            fontSize = 13.sp,
                            letterSpacing = (-0.15).sp,
                            fontFeatureSettings = "tnum",
                        ),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(start = 8.dp),
                ) {
                    AppleCapsuleActionButton(
                        label = "Packs",
                        accessibilityLabel = "Packs ($packCount)",
                        palette = palette,
                        onClick = onExpandPacks,
                    )
                    AppleCapsuleActionButton(
                        label = "Pins",
                        accessibilityLabel = "Waypoints ($waypointCount)",
                        palette = palette,
                        onClick = onExpandWaypoints,
                    )
                    AppleCapsuleActionButton(
                        label = "Tracks",
                        accessibilityLabel = "Tracks ($savedTrackCount)",
                        palette = palette,
                        onClick = onExpandTracks,
                    )
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(32.dp)
                            .clip(CircleShape)
                            .background(palette.secondaryFill)
                            .clickable(role = Role.Button, onClick = onExpandRigSync)
                            .semantics { contentDescription = "Rig sync" },
                    ) {
                        RigSyncIcon(color = palette.blue)
                    }
                }
            }

            if (activeWaypoint != null) {
                HorizontalDivider(
                    modifier = Modifier.padding(start = 18.dp, end = 16.dp),
                    thickness = 0.5.dp,
                    color = palette.separator,
                )
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(palette.blueTint)
                        .padding(start = 18.dp, end = 16.dp, top = 7.dp, bottom = 7.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        modifier = Modifier.weight(1f),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(8.dp)
                                .clip(CircleShape)
                                .background(categoryColor(activeWaypoint.category)),
                        )
                        val navText = if (gpsFix != null) {
                            val nav = navigationReadout(gpsFix, activeWaypoint)
                            "→ ${activeWaypoint.name} · ${nav.summary}"
                        } else {
                            "→ ${activeWaypoint.name} (${activeWaypoint.category.label}) · Awaiting GPS fix"
                        }
                        Text(
                            text = navText,
                            style = TextStyle(
                                color = palette.label,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                fontFeatureSettings = "tnum",
                            ),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.semantics { contentDescription = "Active waypoint bearing and distance" },
                        )
                    }
                    Text(
                        text = "Clear",
                        color = palette.blue,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .padding(start = 10.dp)
                            .clickable(role = Role.Button, onClick = onClearActiveWaypoint),
                    )
                }
            }

            HorizontalDivider(
                modifier = Modifier.padding(start = 18.dp, end = 16.dp),
                thickness = 0.5.dp,
                color = palette.separator,
            )

            // Full-width tabular telemetry strip (zero truncation)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 18.dp, end = 16.dp, top = 8.dp, bottom = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    modifier = Modifier.weight(1f),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(7.dp)
                            .clip(CircleShape)
                            .background(if (gpsFix != null) palette.blue else palette.green),
                    )
                    val telemetryLine = when {
                        gpsFix != null && displayedTrack != null -> buildString {
                            append(formatCoordinate(gpsFix.latitude, gpsFix.longitude))
                            gpsFix.elevationMeters?.let { append(String.format(Locale.US, " · %,.0f m", it)) }
                            append(" · GPX ${formatCompactDistance(displayedTrack.distanceMeters)}")
                        }
                        gpsFix != null -> buildString {
                            append(formatCoordinate(gpsFix.latitude, gpsFix.longitude))
                            gpsFix.elevationMeters?.let { append(String.format(Locale.US, " · %,.0f m", it)) }
                        }
                        displayedTrack != null ->
                            "GPX: ${displayedTrack.name} · ${displayedTrack.pointCount} pts · ${formatCompactDistance(displayedTrack.distanceMeters)}"
                        selected != null ->
                            "${selected.name} · ${formatCoordinate(selected.latitude, selected.longitude)}"
                        else -> buildString {
                            append(formatBytes(pack.diskBytes))
                            if (verified) append(" · SHA-256 verified")
                            append(" · Apple Maps Topo")
                        }
                    }
                    Text(
                        text = telemetryLine,
                        style = TextStyle(
                            color = palette.secondaryLabel,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            fontFeatureSettings = "tnum",
                        ),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                if (selected != null || followGps || displayedTrack != null || activeWaypoint != null) {
                    Text(
                        text = "Overview",
                        color = palette.blue,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .padding(start = 10.dp)
                            .clickable(role = Role.Button, onClick = onResetOverview),
                    )
                }
            }
        }
    }
}

@Composable
private fun AppleCapsuleActionButton(
    label: String,
    accessibilityLabel: String,
    palette: ApplePalette,
    onClick: () -> Unit,
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .height(32.dp)
            .clip(RoundedCornerShape(999.dp))
            .background(palette.secondaryFill)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 11.dp)
            .semantics { contentDescription = accessibilityLabel },
    ) {
        Text(
            text = label,
            color = palette.blue,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = (-0.15).sp,
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AppleFieldDrawerSheet(
    currentTab: DrawerTab,
    onSelectTab: (DrawerTab) -> Unit,
    onDismiss: () -> Unit,
    palette: ApplePalette,
    packs: List<InstalledPack>,
    activePackId: String?,
    onActivatePack: (String) -> Unit,
    onDeletePack: (String) -> Unit,
    waypoints: List<Waypoint>,
    activeWaypointId: String?,
    gpsFix: GpsFix?,
    onDropPinAtCenter: () -> Unit,
    onToggleTargetWaypoint: (Waypoint) -> Unit,
    onDeleteWaypoint: (String) -> Unit,
    onExportAndShareWaypoints: () -> Unit,
    savedTracks: List<SavedTrack>,
    displayedTrackId: String?,
    isRecording: Boolean,
    activePointCount: Int,
    activeDistanceMeters: Double,
    onStartRecording: () -> Unit,
    onStopRecording: () -> Unit,
    onToggleTrackDisplay: (SavedTrack) -> Unit,
    onShareTrack: (SavedTrack) -> Unit,
    onDeleteTrack: (String) -> Unit,
    address: String,
    onAddressChange: (String) -> Unit,
    onPasteClipboardLink: () -> Unit,
    loading: Boolean,
    inspecting: Boolean,
    progress: TransferProgress?,
    preview: RemotePackPreview?,
    error: String?,
    onInspect: () -> Unit,
    onDownload: () -> Unit,
    onDownloadRigPack: (RemoteRigPack) -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = palette.sheetCanvas,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Authentic iOS Segmented Control
            AppleSegmentedControl(
                options = DrawerTab.entries,
                selected = currentTab,
                palette = palette,
                labelFor = { tab ->
                    when (tab) {
                        DrawerTab.PACKS -> "Packs (${packs.size})"
                        DrawerTab.WAYPOINTS -> "Pins (${waypoints.size})"
                        DrawerTab.TRACKS -> "Tracks (${savedTracks.size})"
                        DrawerTab.RIG_SYNC -> "Rig"
                    }
                },
                onSelect = onSelectTab,
                modifier = Modifier.padding(horizontal = 16.dp),
            )

            when (currentTab) {
                DrawerTab.PACKS -> {
                    val totalDisk = packs.sumOf { it.diskBytes }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 20.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "Installed trip packs (${packs.size}) · ${formatBytes(totalDisk)}",
                            style = TextStyle(
                                color = palette.secondaryLabel,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Medium,
                                fontFeatureSettings = "tnum",
                            ),
                        )
                        Text(
                            text = "Add Pack",
                            color = palette.blue,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.clickable(role = Role.Button) {
                                onSelectTab(DrawerTab.RIG_SYNC)
                            },
                        )
                    }

                    // iOS Inset Grouped Card
                    Column(
                        modifier = Modifier
                            .padding(horizontal = 16.dp)
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(palette.groupedCard),
                    ) {
                        for ((index, item) in packs.withIndex()) {
                            if (index > 0) {
                                HorizontalDivider(
                                    modifier = Modifier.padding(start = 16.dp),
                                    thickness = 0.5.dp,
                                    color = palette.separator,
                                )
                            }
                            val isActive = item.id == activePackId
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(if (isActive) palette.blueTint else Color.Transparent)
                                    .padding(horizontal = 16.dp, vertical = 13.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(2.dp),
                                ) {
                                    Text(
                                        text = item.manifest.title + if (isActive) " · Active" else "",
                                        color = palette.label,
                                        fontSize = 15.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        letterSpacing = (-0.2).sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = buildString {
                                            append(formatBytes(item.diskBytes))
                                            append(" · ${item.manifest.placeCount} places · ")
                                            append(if (item.verified) "Verified" else "Unverified")
                                        },
                                        style = TextStyle(
                                            color = palette.secondaryLabel,
                                            fontSize = 12.sp,
                                            fontFeatureSettings = "tnum",
                                        ),
                                    )
                                }

                                Row(
                                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier.padding(start = 12.dp),
                                ) {
                                    if (!isActive) {
                                        Text(
                                            text = "Switch",
                                            color = palette.blue,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier
                                                .clickable(role = Role.Button) { onActivatePack(item.id) }
                                                .padding(vertical = 4.dp),
                                        )
                                    }
                                    Text(
                                        text = "Delete",
                                        color = palette.red,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { onDeletePack(item.id) }
                                            .padding(vertical = 4.dp)
                                            .semantics { contentDescription = "Delete ${item.manifest.title}" },
                                    )
                                }
                            }
                        }
                    }
                }

                DrawerTab.WAYPOINTS -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 20.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "Offline waypoints (${waypoints.size})",
                            style = TextStyle(
                                color = palette.secondaryLabel,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Medium,
                                fontFeatureSettings = "tnum",
                            ),
                        )
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "New Pin",
                                color = palette.blue,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.clickable(role = Role.Button, onClick = onDropPinAtCenter),
                            )
                            if (waypoints.isNotEmpty()) {
                                Text(
                                    text = "Share GPX",
                                    color = palette.blue,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier
                                        .clickable(role = Role.Button, onClick = onExportAndShareWaypoints)
                                        .semantics { contentDescription = "Export and share waypoints GPX" },
                                )
                            }
                        }
                    }

                    LazyColumn(
                        modifier = Modifier
                            .padding(horizontal = 16.dp)
                            .fillMaxWidth()
                            .heightIn(max = 300.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(palette.groupedCard),
                    ) {
                        if (waypoints.isEmpty()) {
                            item {
                                Text(
                                    text = "Long-press anywhere on the map or tap + Pin in search results to save an offline waypoint.",
                                    color = palette.secondaryLabel,
                                    fontSize = 14.sp,
                                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 16.dp),
                                )
                            }
                        } else {
                            itemsIndexed(
                                items = waypoints,
                                key = { _, wp -> wp.id },
                            ) { index, wp ->
                                if (index > 0) {
                                    HorizontalDivider(
                                        modifier = Modifier.padding(start = 16.dp),
                                        thickness = 0.5.dp,
                                        color = palette.separator,
                                    )
                                }
                                val isTarget = wp.id == activeWaypointId
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(if (isTarget) palette.blueTint else Color.Transparent)
                                        .padding(horizontal = 16.dp, vertical = 12.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(
                                        modifier = Modifier.weight(1f),
                                        verticalArrangement = Arrangement.spacedBy(2.dp),
                                    ) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(7.dp),
                                        ) {
                                            Box(
                                                modifier = Modifier
                                                    .size(8.dp)
                                                    .clip(CircleShape)
                                                    .background(categoryColor(wp.category)),
                                            )
                                            Text(
                                                text = wp.name,
                                                color = palette.label,
                                                fontSize = 15.sp,
                                                fontWeight = FontWeight.SemiBold,
                                                letterSpacing = (-0.2).sp,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                        val detail = if (gpsFix != null) {
                                            "${wp.category.label} · ${navigationReadout(gpsFix, wp).summary}"
                                        } else {
                                            "${wp.category.label} · ${formatCoordinate(wp.latitude, wp.longitude)}"
                                        }
                                        Text(
                                            text = detail,
                                            style = TextStyle(
                                                color = palette.secondaryLabel,
                                                fontSize = 12.sp,
                                                fontFeatureSettings = "tnum",
                                            ),
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        if (wp.note.isNotBlank()) {
                                            Text(
                                                text = wp.note,
                                                color = palette.secondaryLabel,
                                                fontSize = 12.sp,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                    }

                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        modifier = Modifier.padding(start = 10.dp),
                                    ) {
                                        Text(
                                            text = if (isTarget) "Active" else "Target",
                                            color = palette.blue,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier
                                                .clickable(role = Role.Button) { onToggleTargetWaypoint(wp) }
                                                .padding(vertical = 4.dp),
                                        )
                                        Text(
                                            text = "Delete",
                                            color = palette.red,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.Medium,
                                            modifier = Modifier
                                                .clickable(role = Role.Button) { onDeleteWaypoint(wp.id) }
                                                .padding(vertical = 4.dp)
                                                .semantics { contentDescription = "Delete waypoint ${wp.name}" },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                DrawerTab.TRACKS -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 20.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = if (isRecording) {
                                "Recording · $activePointCount pts · ${formatDistance(activeDistanceMeters)}"
                            } else {
                                "Saved GPX 1.1 trails"
                            },
                            style = TextStyle(
                                color = if (isRecording) palette.red else palette.secondaryLabel,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Medium,
                                fontFeatureSettings = "tnum",
                            ),
                            modifier = Modifier.weight(1f),
                        )
                        if (!isRecording) {
                            Text(
                                text = "New Track",
                                color = palette.blue,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.clickable(role = Role.Button, onClick = onStartRecording),
                            )
                        } else {
                            Text(
                                text = "Stop & save GPX",
                                color = palette.red,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.clickable(
                                    enabled = activePointCount > 0,
                                    role = Role.Button,
                                    onClick = onStopRecording,
                                ),
                            )
                        }
                    }

                    Column(
                        modifier = Modifier
                            .padding(horizontal = 16.dp)
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(palette.groupedCard),
                    ) {
                        if (savedTracks.isEmpty()) {
                            Text(
                                text = "No saved GPX tracks yet.",
                                color = palette.secondaryLabel,
                                fontSize = 14.sp,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 16.dp),
                            )
                        } else {
                            for ((index, track) in savedTracks.withIndex()) {
                                if (index > 0) {
                                    HorizontalDivider(
                                        modifier = Modifier.padding(start = 16.dp),
                                        thickness = 0.5.dp,
                                        color = palette.separator,
                                    )
                                }
                                val isShown = track.id == displayedTrackId
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(if (isShown) palette.blueTint else Color.Transparent)
                                        .padding(horizontal = 16.dp, vertical = 13.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(
                                        modifier = Modifier.weight(1f),
                                        verticalArrangement = Arrangement.spacedBy(2.dp),
                                    ) {
                                        Text(
                                            text = track.name,
                                            color = palette.label,
                                            fontSize = 15.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            letterSpacing = (-0.2).sp,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = "${track.pointCount} pts · ${formatDistance(track.distanceMeters)}",
                                            style = TextStyle(
                                                color = palette.secondaryLabel,
                                                fontSize = 12.sp,
                                                fontFeatureSettings = "tnum",
                                            ),
                                        )
                                    }
                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        modifier = Modifier.padding(start = 10.dp),
                                    ) {
                                        Text(
                                            text = if (isShown) "Showing" else "Show",
                                            color = palette.blue,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier
                                                .clickable(role = Role.Button) { onToggleTrackDisplay(track) }
                                                .padding(vertical = 4.dp),
                                        )
                                        Text(
                                            text = "Share",
                                            color = palette.blue,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier
                                                .clickable(role = Role.Button) { onShareTrack(track) }
                                                .padding(vertical = 4.dp)
                                                .semantics { contentDescription = "Share GPX track ${track.name}" },
                                        )
                                        Text(
                                            text = "Delete",
                                            color = palette.red,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.Medium,
                                            modifier = Modifier
                                                .clickable(role = Role.Button) { onDeleteTrack(track.id) }
                                                .padding(vertical = 4.dp)
                                                .semantics { contentDescription = "Delete track ${track.name}" },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                DrawerTab.RIG_SYNC -> {
                    RigTransferInsetContent(
                        address = address,
                        onAddressChange = onAddressChange,
                        onPasteClipboardLink = onPasteClipboardLink,
                        loading = loading,
                        inspecting = inspecting,
                        progress = progress,
                        preview = preview,
                        error = error,
                        palette = palette,
                        insideGroupedSheet = true,
                        onInspect = onInspect,
                        onDownload = onDownload,
                        onDownloadRigPack = onDownloadRigPack,
                    )
                }
            }
        }
    }
}

@Suppress("DEPRECATION")
@Composable
private fun RigTransferInsetContent(
    address: String,
    onAddressChange: (String) -> Unit,
    onPasteClipboardLink: () -> Unit,
    loading: Boolean,
    inspecting: Boolean,
    progress: TransferProgress?,
    preview: RemotePackPreview?,
    error: String?,
    palette: ApplePalette,
    insideGroupedSheet: Boolean,
    onInspect: () -> Unit,
    onDownload: () -> Unit,
    onDownloadRigPack: (RemoteRigPack) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "Connect to Talus rig",
                color = palette.label,
                fontSize = 17.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = (-0.3).sp,
            )
            Text(
                text = "Paste QR / Link",
                color = palette.blue,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier
                    .clickable(enabled = !loading, role = Role.Button, onClick = onPasteClipboardLink)
                    .semantics { contentDescription = "Paste Talus rig URL or QR payload from clipboard" },
            )
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(if (insideGroupedSheet) palette.groupedCard else palette.secondaryFill)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.secondaryFill)
                    .padding(horizontal = 12.dp, vertical = 11.dp),
            ) {
                if (address.isEmpty()) {
                    Text(
                        text = "http://10.0.2.2:8090/trip-pack/manifest.json",
                        color = palette.secondaryLabel,
                        fontSize = 14.sp,
                    )
                }
                BasicTextField(
                    value = address,
                    onValueChange = onAddressChange,
                    singleLine = true,
                    textStyle = TextStyle(
                        color = palette.label,
                        fontSize = 14.sp,
                    ),
                    cursorBrush = SolidColor(palette.blue),
                    keyboardOptions = KeyboardOptions(
                        keyboardType = KeyboardType.Uri,
                        imeAction = ImeAction.Done,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics { contentDescription = "Trip pack manifest or rig URL" },
                )
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                    onClick = onInspect,
                    enabled = address.isNotBlank() && !loading && !inspecting,
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = palette.secondaryFill,
                        contentColor = palette.blue,
                    ),
                    elevation = ButtonDefaults.buttonElevation(0.dp, 0.dp, 0.dp),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
                ) {
                    Text(
                        text = if (inspecting) "Inspecting…" else "Inspect pack",
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                Button(
                    onClick = onDownload,
                    enabled = address.isNotBlank() && !loading,
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = palette.blue,
                        contentColor = Color.White,
                    ),
                    elevation = ButtonDefaults.buttonElevation(0.dp, 0.dp, 0.dp),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                ) {
                    Text(
                        text = "Download trip pack",
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            error?.let { msg ->
                Text(
                    text = msg,
                    color = palette.red,
                    fontSize = 13.sp,
                )
            }

            if (loading) {
                if (progress == null || progress.total <= 0L) {
                    LinearProgressIndicator(
                        color = palette.blue,
                        trackColor = palette.secondaryFill,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        text = "Staging offline pack transfer…",
                        color = palette.secondaryLabel,
                        fontSize = 12.sp,
                    )
                } else {
                    LinearProgressIndicator(
                        progress = { (progress.bytes.toDouble() / progress.total).toFloat().coerceIn(0f, 1f) },
                        color = palette.blue,
                        trackColor = palette.secondaryFill,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        text = "Staging ${progress.currentAsset} · ${formatBytes(progress.bytes)} / ${formatBytes(progress.total)}",
                        style = TextStyle(
                            color = palette.secondaryLabel,
                            fontSize = 12.sp,
                            fontFeatureSettings = "tnum",
                        ),
                    )
                }
            }
        }

        preview?.let { info ->
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(if (insideGroupedSheet) palette.groupedCard else palette.secondaryFill)
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                val m = info.manifest
                val healthText = when (info.rigReady) {
                    true -> " · Rig healthy"
                    false -> " · Rig degraded"
                    null -> ""
                }
                Text(
                    text = "Rig manifest preview$healthText — ${m.title}",
                    color = palette.label,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = "${formatBytes(m.totalBytes)} · ${m.placeCount} places · ${m.bounds.formatSummary()}",
                    style = TextStyle(
                        color = palette.secondaryLabel,
                        fontSize = 12.sp,
                        fontFeatureSettings = "tnum",
                    ),
                )

                if (info.availableRigPacks.isNotEmpty()) {
                    HorizontalDivider(
                        modifier = Modifier.padding(vertical = 4.dp),
                        thickness = 0.5.dp,
                        color = palette.separator,
                    )
                    Text(
                        text = "Rig multi-pack catalog (${info.availableRigPacks.size})",
                        style = TextStyle(
                            color = palette.label,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            fontFeatureSettings = "tnum",
                        ),
                    )
                    for (rigPack in info.availableRigPacks) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 5.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "${rigPack.name} · ${formatBytes(rigPack.bytes)} · ${rigPack.placeCount} places",
                                style = TextStyle(
                                    color = palette.secondaryLabel,
                                    fontSize = 12.sp,
                                    fontFeatureSettings = "tnum",
                                ),
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                text = "Install",
                                color = palette.blue,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .padding(start = 12.dp)
                                    .clickable(enabled = !loading, role = Role.Button) {
                                        onDownloadRigPack(rigPack)
                                    },
                            )
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AppleLayersSheet(
    settings: MapLayerSettings,
    availableOverlays: List<LocalOverlayLayer>,
    palette: ApplePalette,
    onDismiss: () -> Unit,
    onSelectTheme: (MapTheme) -> Unit,
    onToggleBasemap: () -> Unit,
    onToggleGpsAndTracks: () -> Unit,
    onToggleOverlay: (OverlayRole) -> Unit,
) {
    val installedByRole = remember(availableOverlays) { availableOverlays.associateBy { it.role } }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = palette.sheetCanvas,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(
                text = "Map layers & cockpit theme",
                color = palette.label,
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = (-0.35).sp,
                modifier = Modifier.padding(horizontal = 4.dp),
            )

            AppleSegmentedControl(
                options = MapTheme.entries,
                selected = settings.theme,
                palette = palette,
                labelFor = { it.label },
                onSelect = onSelectTheme,
            )

            // Primary Map Layers Inset Grouped Card
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(palette.groupedCard),
            ) {
                AppleInsetSwitchRow(
                    title = "Apple Maps Topo basemap",
                    subtitle = "Landcover · Water · Roads · Buildings · POIs",
                    checked = settings.showBasemap,
                    enabled = true,
                    palette = palette,
                    onToggle = onToggleBasemap,
                )
                HorizontalDivider(
                    modifier = Modifier.padding(start = 16.dp),
                    thickness = 0.5.dp,
                    color = palette.separator,
                )
                AppleInsetSwitchRow(
                    title = "GPS location & GPX trails",
                    subtitle = "Live blue location puck and breadcrumb polylines",
                    checked = settings.showGpsAndTracks,
                    enabled = true,
                    palette = palette,
                    onToggle = onToggleGpsAndTracks,
                )
            }

            Text(
                text = "Regional overlays",
                color = palette.secondaryLabel,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier.padding(horizontal = 4.dp),
            )

            // Optional Regional Overlays Inset Grouped Card
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(palette.groupedCard),
            ) {
                for ((index, role) in OverlayRole.entries.withIndex()) {
                    if (index > 0) {
                        HorizontalDivider(
                            modifier = Modifier.padding(start = 16.dp),
                            thickness = 0.5.dp,
                            color = palette.separator,
                        )
                    }
                    val localLayer = installedByRole[role]
                    val subtitle = if (localLayer != null) {
                        "${localLayer.file.name} · ${formatBytes(localLayer.file.length())}"
                    } else {
                        "Not bundled in active pack"
                    }
                    AppleInsetSwitchRow(
                        title = role.label,
                        subtitle = subtitle,
                        checked = localLayer != null && role in settings.enabledOverlays,
                        enabled = localLayer != null,
                        palette = palette,
                        onToggle = { onToggleOverlay(role) },
                    )
                }
            }
        }
    }
}

@Composable
private fun <T> AppleSegmentedControl(
    options: List<T>,
    selected: T,
    palette: ApplePalette,
    labelFor: (T) -> String,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(9.dp))
            .background(palette.secondaryFill)
            .padding(2.dp),
    ) {
        for (option in options) {
            val isActive = option == selected
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(7.dp))
                    .background(if (isActive) palette.segmentedActive else Color.Transparent)
                    .clickable(role = Role.Tab) { onSelect(option) }
                    .padding(vertical = 7.dp),
            ) {
                Text(
                    text = labelFor(option),
                    style = TextStyle(
                        color = if (isActive) palette.label else palette.secondaryLabel,
                        fontSize = 13.sp,
                        fontWeight = if (isActive) FontWeight.SemiBold else FontWeight.Medium,
                        fontFeatureSettings = "tnum",
                    ),
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun AppleInsetSwitchRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    enabled: Boolean,
    palette: ApplePalette,
    onToggle: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                color = if (enabled) palette.label else palette.secondaryLabel,
                fontSize = 15.sp,
                fontWeight = FontWeight.Medium,
                letterSpacing = (-0.2).sp,
            )
            Text(
                text = subtitle,
                color = palette.secondaryLabel,
                fontSize = 12.sp,
            )
        }
        Switch(
            checked = checked,
            onCheckedChange = { onToggle() },
            enabled = enabled,
            colors = SwitchDefaults.colors(
                checkedThumbColor = Color.White,
                checkedTrackColor = palette.green,
                uncheckedThumbColor = Color.White,
                uncheckedTrackColor = palette.tertiaryFill,
                uncheckedBorderColor = Color.Transparent,
            ),
        )
    }
}

@Suppress("DEPRECATION")
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AppleWaypointComposerSheet(
    draft: WaypointDraft,
    palette: ApplePalette,
    onDismiss: () -> Unit,
    onSave: (name: String, category: WaypointCategory, note: String) -> Unit,
) {
    var name by rememberSaveable(draft.latitude, draft.longitude, draft.suggestedName) {
        mutableStateOf(draft.suggestedName)
    }
    var category by rememberSaveable(draft.latitude, draft.longitude, draft.suggestedCategory) {
        mutableStateOf(draft.suggestedCategory)
    }
    var note by rememberSaveable(draft.latitude, draft.longitude) {
        mutableStateOf("")
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = palette.sheetCanvas,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Pin offline waypoint",
                    color = palette.label,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = (-0.35).sp,
                )
                Text(
                    text = formatCoordinate(draft.latitude, draft.longitude),
                    style = TextStyle(
                        color = palette.secondaryLabel,
                        fontSize = 12.sp,
                        fontFeatureSettings = "tnum",
                    ),
                )
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                for (option in WaypointCategory.entries) {
                    val selected = option == category
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(if (selected) palette.blueTint else palette.groupedCard)
                            .border(
                                width = 0.75.dp,
                                color = if (selected) palette.blue else palette.glassBorder,
                                shape = RoundedCornerShape(999.dp),
                            )
                            .clickable(role = Role.RadioButton) { category = option }
                            .padding(horizontal = 12.dp, vertical = 7.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(8.dp)
                                .clip(CircleShape)
                                .background(categoryColor(option)),
                        )
                        Text(
                            text = option.label,
                            color = if (selected) palette.blue else palette.label,
                            fontSize = 13.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                        )
                    }
                }
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(palette.groupedCard)
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(palette.secondaryFill)
                        .padding(horizontal = 12.dp, vertical = 11.dp),
                ) {
                    if (name.isEmpty()) {
                        Text(
                            text = "Waypoint name (optional — e.g. ${category.label} 1)",
                            color = palette.secondaryLabel,
                            fontSize = 14.sp,
                        )
                    }
                    BasicTextField(
                        value = name,
                        onValueChange = { if (it.length <= MAX_WAYPOINT_NAME) name = it },
                        singleLine = true,
                        textStyle = TextStyle(color = palette.label, fontSize = 14.sp),
                        cursorBrush = SolidColor(palette.blue),
                        modifier = Modifier
                            .fillMaxWidth()
                            .semantics { contentDescription = "Waypoint name" },
                    )
                }

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(palette.secondaryFill)
                        .padding(horizontal = 12.dp, vertical = 11.dp),
                ) {
                    if (note.isEmpty()) {
                        Text(
                            text = "Field note (water status, gate code, hazard…)",
                            color = palette.secondaryLabel,
                            fontSize = 14.sp,
                        )
                    }
                    BasicTextField(
                        value = note,
                        onValueChange = { if (it.length <= MAX_WAYPOINT_NOTE) note = it },
                        singleLine = false,
                        textStyle = TextStyle(color = palette.label, fontSize = 14.sp),
                        cursorBrush = SolidColor(palette.blue),
                        modifier = Modifier
                            .fillMaxWidth()
                            .semantics { contentDescription = "Waypoint note" },
                    )
                }

                Button(
                    onClick = { onSave(name, category, note) },
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = palette.blue,
                        contentColor = Color.White,
                    ),
                    elevation = ButtonDefaults.buttonElevation(0.dp, 0.dp, 0.dp),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 11.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = "Save Waypoint",
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
    }
}

// Counts features drawn from the trip pack basemap source so the offline proof can tell
// a rendered pack map from an empty canvas.
private fun renderedPackFeatureCount(map: MapLibreMap, width: Int, height: Int): Int {
    val packLayers = map.style?.layers.orEmpty().filter { layer ->
        when (layer) {
            is FillLayer -> layer.sourceId == "pack"
            is LineLayer -> layer.sourceId == "pack"
            is CircleLayer -> layer.sourceId == "pack"
            is SymbolLayer -> layer.sourceId == "pack"
            else -> false
        }
    }.map { it.id }
    if (packLayers.isEmpty() || width <= 0 || height <= 0) return 0
    return map.queryRenderedFeatures(RectF(0f, 0f, width.toFloat(), height.toFloat()), *packLayers.toTypedArray()).size
}

@Composable
private fun FullBleedOfflineMap(
    pack: InstalledPack,
    layerSettings: MapLayerSettings,
    selected: Place?,
    gpsFix: GpsFix?,
    followGps: Boolean,
    activeTrackPoints: List<TrackPoint>,
    displayedTrack: SavedTrack?,
    waypoints: List<Waypoint>,
    activeWaypoint: Waypoint?,
    overviewTrigger: Int,
    onMapLongPress: (Double, Double) -> Unit,
) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val mapFile = remember(pack.directory) { File(pack.directory, MAP_FILE) }
    val currentOnLongPress by rememberUpdatedState(onMapLongPress)

    val view = remember {
        MapView(context).apply {
            onCreate(null)
            addOnDidFailLoadingMapListener { message -> proofLogW("map_failed $message") }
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
                    currentOnLongPress(latLng.latitude, latLng.longitude)
                    true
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

    LaunchedEffect(view, pack.id, layerSettings) {
        val styleJson = mapStyle(
            file = mapFile,
            settings = layerSettings,
            overlays = pack.overlays,
            selectedPlace = selected,
            gpsFix = gpsFix,
            activeTrackPoints = activeTrackPoints,
            savedTrackPoints = displayedTrack?.points.orEmpty(),
            waypoints = waypoints,
            activeWaypointId = activeWaypoint?.id,
        )
        view.getMapAsync { map ->
            map.setStyle(Style.Builder().fromJson(styleJson))
        }
    }

    LaunchedEffect(view, pack.id) {
        view.getMapAsync { map ->
            val bounds = pack.manifest.bounds
            val trackMid = displayedTrack?.points?.takeIf { it.isNotEmpty() }
                ?.let { pts -> pts[pts.size / 2] }
                ?.takeIf { bounds.contains(it.longitude, it.latitude) }
            if (trackMid != null && selected == null && !followGps) {
                map.cameraPosition = CameraPosition.Builder()
                    .target(LatLng(trackMid.latitude, trackMid.longitude))
                    .zoom(13.5)
                    .build()
            } else {
                map.cameraPosition = CameraPosition.Builder()
                    .target(LatLng(bounds.centerLatitude, bounds.centerLongitude))
                    .zoom(11.0)
                    .build()
            }
        }
    }

    LaunchedEffect(
        view,
        selected,
        gpsFix,
        activeTrackPoints,
        displayedTrack?.id,
        waypoints,
        activeWaypoint?.id,
        layerSettings.showGpsAndTracks,
    ) {
        val placeJson = selectedPlaceGeoJson(selected)
        val gpsJson = gpsLocationGeoJson(if (layerSettings.showGpsAndTracks) gpsFix else null)
        val activeJson = trackGeoJson(if (layerSettings.showGpsAndTracks) activeTrackPoints else emptyList())
        val savedJson = trackGeoJson(
            if (layerSettings.showGpsAndTracks) displayedTrack?.points.orEmpty() else emptyList(),
        )
        val waypointsJson = waypointsGeoJson(
            if (layerSettings.showGpsAndTracks) waypoints else emptyList(),
            activeWaypoint?.id,
        )
        view.getMapAsync { map ->
            val updateSources: (Style) -> Unit = { style ->
                style.getSourceAs<GeoJsonSource>(SELECTED_PLACE_SOURCE)?.setGeoJson(placeJson)
                style.getSourceAs<GeoJsonSource>(GPS_LOCATION_SOURCE)?.setGeoJson(gpsJson)
                style.getSourceAs<GeoJsonSource>(ACTIVE_TRACK_SOURCE)?.setGeoJson(activeJson)
                style.getSourceAs<GeoJsonSource>(SAVED_TRACK_SOURCE)?.setGeoJson(savedJson)
                style.getSourceAs<GeoJsonSource>(WAYPOINTS_SOURCE)?.setGeoJson(waypointsJson)
            }
            val currentStyle = map.style
            if (currentStyle != null && currentStyle.isFullyLoaded) {
                updateSources(currentStyle)
            } else {
                map.getStyle(updateSources)
            }
        }
    }

    LaunchedEffect(view, selected, followGps, gpsFix, activeWaypoint?.id, displayedTrack?.id, overviewTrigger) {
        view.getMapAsync { map ->
            when {
                selected != null -> {
                    map.cameraPosition = CameraPosition.Builder()
                        .target(LatLng(selected.latitude, selected.longitude))
                        .zoom(13.6)
                        .build()
                }
                followGps && gpsFix != null -> {
                    map.cameraPosition = CameraPosition.Builder()
                        .target(LatLng(gpsFix.latitude, gpsFix.longitude))
                        .zoom(13.8)
                        .build()
                }
                activeWaypoint != null -> {
                    map.cameraPosition = CameraPosition.Builder()
                        .target(LatLng(activeWaypoint.latitude, activeWaypoint.longitude))
                        .zoom(13.6)
                        .build()
                }
                displayedTrack != null && displayedTrack.points.isNotEmpty() -> {
                    val mid = displayedTrack.points[displayedTrack.points.size / 2]
                    if (pack.manifest.bounds.contains(mid.longitude, mid.latitude)) {
                        map.cameraPosition = CameraPosition.Builder()
                            .target(LatLng(mid.latitude, mid.longitude))
                            .zoom(13.5)
                            .build()
                    }
                }
                overviewTrigger > 0 -> {
                    val bounds = pack.manifest.bounds
                    map.cameraPosition = CameraPosition.Builder()
                        .target(LatLng(bounds.centerLatitude, bounds.centerLongitude))
                        .zoom(11.0)
                        .build()
                }
            }
        }
    }

    AndroidView(
        factory = { view },
        modifier = Modifier
            .fillMaxSize()
            .semantics { contentDescription = "Offline map" },
    )
}

@Composable
private fun SearchMagnifierIcon(color: Color) {
    Canvas(modifier = Modifier.size(16.dp)) {
        val stroke = 1.7.dp.toPx()
        val r = size.minDimension * 0.36f
        val center = Offset(size.width * 0.42f, size.height * 0.42f)
        drawCircle(color = color, radius = r, center = center, style = Stroke(width = stroke))
        drawLine(
            color = color,
            start = Offset(center.x + r * 0.72f, center.y + r * 0.72f),
            end = Offset(size.width * 0.90f, size.height * 0.90f),
            strokeWidth = stroke,
            cap = StrokeCap.Round,
        )
    }
}

@Composable
private fun LayersVectorIcon(color: Color) {
    Canvas(modifier = Modifier.size(18.dp)) {
        val stroke = 1.65.dp.toPx()
        val w = size.width
        val h = size.height
        val top = Path().apply {
            moveTo(w * 0.50f, h * 0.14f)
            lineTo(w * 0.90f, h * 0.38f)
            lineTo(w * 0.50f, h * 0.62f)
            lineTo(w * 0.10f, h * 0.38f)
            close()
        }
        drawPath(top, color = color, style = Stroke(width = stroke, join = StrokeJoin.Round))
        val bottom = Path().apply {
            moveTo(w * 0.12f, h * 0.62f)
            lineTo(w * 0.50f, h * 0.85f)
            lineTo(w * 0.88f, h * 0.62f)
        }
        drawPath(
            bottom,
            color = color,
            style = Stroke(width = stroke, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
    }
}

@Composable
private fun ThemeVectorIcon(night: Boolean, color: Color) {
    Canvas(modifier = Modifier.size(18.dp)) {
        val stroke = 1.65.dp.toPx()
        val cx = size.width / 2f
        val cy = size.height / 2f
        if (night) {
            val r = size.minDimension * 0.22f
            drawCircle(color = color, radius = r, center = Offset(cx, cy), style = Stroke(width = stroke))
            val inner = size.minDimension * 0.34f
            val outer = size.minDimension * 0.46f
            val dirs = listOf(
                1f to 0f, -1f to 0f, 0f to 1f, 0f to -1f,
                0.707f to 0.707f, -0.707f to 0.707f, 0.707f to -0.707f, -0.707f to -0.707f,
            )
            for ((dx, dy) in dirs) {
                drawLine(
                    color = color,
                    start = Offset(cx + dx * inner, cy + dy * inner),
                    end = Offset(cx + dx * outer, cy + dy * outer),
                    strokeWidth = stroke,
                    cap = StrokeCap.Round,
                )
            }
        } else {
            val w = size.width
            val h = size.height
            val moon = Path().apply {
                moveTo(w * 0.68f, h * 0.15f)
                cubicTo(w * 0.34f, h * 0.18f, w * 0.14f, h * 0.48f, w * 0.24f, h * 0.75f)
                cubicTo(w * 0.34f, h * 0.92f, w * 0.68f, h * 0.90f, w * 0.85f, h * 0.66f)
                cubicTo(w * 0.60f, h * 0.72f, w * 0.42f, h * 0.54f, w * 0.48f, h * 0.30f)
                cubicTo(w * 0.51f, h * 0.22f, w * 0.59f, h * 0.17f, w * 0.68f, h * 0.15f)
                close()
            }
            drawPath(moon, color = color, style = Stroke(width = stroke, join = StrokeJoin.Round))
        }
    }
}

/**
 * Apple Maps iOS `location` / `location.fill` diagonal navigation arrow icon.
 */
@Composable
private fun AppleLocateArrowIcon(filled: Boolean, color: Color) {
    Canvas(modifier = Modifier.size(18.dp)) {
        val w = size.width
        val h = size.height
        val arrow = Path().apply {
            moveTo(w * 0.84f, h * 0.16f)
            lineTo(w * 0.14f, h * 0.47f)
            lineTo(w * 0.46f, h * 0.54f)
            lineTo(w * 0.53f, h * 0.86f)
            close()
        }
        if (filled) {
            drawPath(arrow, color = color, style = Fill)
        } else {
            drawPath(
                arrow,
                color = color,
                style = Stroke(width = 1.65.dp.toPx(), join = StrokeJoin.Round),
            )
        }
    }
}

@Composable
private fun RigSyncIcon(color: Color) {
    Canvas(modifier = Modifier.size(15.dp)) {
        val stroke = 1.7.dp.toPx()
        val w = size.width
        val h = size.height
        drawLine(color, Offset(w * 0.50f, h * 0.14f), Offset(w * 0.50f, h * 0.68f), stroke, StrokeCap.Round)
        drawLine(color, Offset(w * 0.28f, h * 0.48f), Offset(w * 0.50f, h * 0.70f), stroke, StrokeCap.Round)
        drawLine(color, Offset(w * 0.72f, h * 0.48f), Offset(w * 0.50f, h * 0.70f), stroke, StrokeCap.Round)
        drawLine(color, Offset(w * 0.20f, h * 0.86f), Offset(w * 0.80f, h * 0.86f), stroke, StrokeCap.Round)
    }
}

private fun formatCompactDistance(meters: Double): String =
    if (meters >= 1_000.0) {
        String.format(Locale.US, "%.2f km", meters / 1_000.0)
    } else {
        String.format(Locale.US, "%.0f m", meters)
    }

private fun formatCoordinate(latitude: Double, longitude: Double): String {
    val latHemi = if (latitude >= 0) "N" else "S"
    val lonHemi = if (longitude >= 0) "E" else "W"
    return String.format(Locale.US, "%.4f°%s, %.4f°%s", abs(latitude), latHemi, abs(longitude), lonHemi)
}

private fun categoryColor(category: WaypointCategory): Color = when (category) {
    WaypointCategory.CAMP -> Color(0xFF34C759)
    WaypointCategory.TRAILHEAD -> Color(0xFFFF9500)
    WaypointCategory.WATER -> Color(0xFF30B0C7)
    WaypointCategory.HAZARD -> Color(0xFFFFCC00)
    WaypointCategory.FUEL -> Color(0xFFA2845E)
    WaypointCategory.PASS -> Color(0xFFAF52DE)
    WaypointCategory.OTHER -> Color(0xFF8E8E93)
}

private fun inferWaypointCategory(rawPlaceCategory: String): WaypointCategory {
    val lower = rawPlaceCategory.lowercase(Locale.US)
    return when {
        "camp" in lower || "shelter" in lower || "hut" in lower -> WaypointCategory.CAMP
        "trail" in lower || "parking" in lower -> WaypointCategory.TRAILHEAD
        "water" in lower || "spring" in lower || "lake" in lower || "stream" in lower -> WaypointCategory.WATER
        "hazard" in lower || "danger" in lower || "mine" in lower -> WaypointCategory.HAZARD
        "fuel" in lower || "gas" in lower -> WaypointCategory.FUEL
        "pass" in lower || "saddle" in lower || "peak" in lower -> WaypointCategory.PASS
        else -> WaypointCategory.CAMP
    }
}

private fun shareGpxFile(context: Context, file: File, title: String) {
    require(file.isFile) { "GPX file not found on device storage." }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "application/gpx+xml"
        putExtra(Intent.EXTRA_STREAM, uri)
        putExtra(Intent.EXTRA_SUBJECT, title)
        clipData = ClipData.newRawUri(title, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val chooser = Intent.createChooser(send, title).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    context.startActivity(chooser)
}
