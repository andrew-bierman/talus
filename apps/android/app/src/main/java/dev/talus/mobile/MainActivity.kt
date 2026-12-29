package dev.talus.mobile

import android.Manifest
import android.app.Application
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentCallbacks
import android.content.ComponentName
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.RectF
import android.location.Location
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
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
import androidx.compose.material3.TextButton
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
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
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
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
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
import androidx.core.content.IntentCompat
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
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
import kotlin.math.roundToInt

private const val PREFS_NAME = "talus_prefs"

private const val PREF_THEME = "map_theme"
private const val PREF_SHOW_BASEMAP = "show_basemap"
private const val PREF_SHOW_GPS_TRACKS = "show_gps_tracks"
private const val PREF_ENABLED_OVERLAYS = "enabled_overlays"
private const val PREF_DISPLAYED_TRACK_ID = "displayed_track_id"
private const val PREF_ACTIVE_WAYPOINT_ID = "active_waypoint_id"
private const val PREF_RIG_ADDRESS = "rig_address"
/** Empty while the followed line is the live recording. */
private const val PREF_FOLLOWED_TRACK_ID = "followed_track_id"
private const val PREF_FOLLOW_REVERSED = "follow_reversed"
private const val PREF_FOLLOW_POINT_LIMIT = "follow_point_limit"
private const val PREF_FOLLOW_POSITION = "follow_position"
private const val SAVED_POSITION_STEP_METERS = 50

private const val TRACK_LIST_ERROR = "Couldn't list your saved tracks. Restart Talus to try again."

private const val PENDING_MANIFEST_URL = "pending_manifest_url"
private const val PENDING_AUTO_DOWNLOAD = "pending_auto_download"
private const val PENDING_INITIAL_SEARCH = "pending_initial_search"
private const val PENDING_GPX = "pending_gpx"

/**
 * Apple Maps / iOS 18 HIG surface, vibrancy, and semantic color tokens.
 */
internal data class ApplePalette(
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

internal val AppleLightPalette = ApplePalette(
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

internal val AppleDarkPalette = ApplePalette(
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

internal enum class DrawerTab {
    PACKS,
    WAYPOINTS,
    TRACKS,
    RIG_SYNC,
}

internal data class WaypointDraft(
    val latitude: Double,
    val longitude: Double,
    val suggestedName: String = "",
    val suggestedCategory: WaypointCategory = WaypointCategory.CAMP,
    val elevationMeters: Double? = null,
)

/** Keeps a half-typed pin open across rotation and process death. */
internal val WaypointDraftSaver: Saver<WaypointDraft?, Any> = listSaver(
    save = { draft ->
        if (draft == null) {
            emptyList()
        } else {
            listOf(
                draft.latitude,
                draft.longitude,
                draft.suggestedName,
                draft.suggestedCategory.name,
                draft.elevationMeters,
            )
        }
    },
    restore = { saved ->
        WaypointDraft(
            latitude = saved[0] as Double,
            longitude = saved[1] as Double,
            suggestedName = saved[2] as String,
            suggestedCategory = WaypointCategory.fromText(saved[3] as String),
            elevationMeters = saved[4] as Double?,
        )
    },
)

private enum class LocationAction { FOLLOW, RECORD }

class MainActivity : ComponentActivity() {
    private val incomingManifestUrl = MutableStateFlow("")
    private val incomingAutoDownload = MutableStateFlow(false)
    private val incomingInitialSearch = MutableStateFlow("")
    private val incomingGpx = MutableStateFlow("")

    override fun onCreate(savedInstanceState: Bundle?) {
        applyEdgeToEdge(MapTheme.DAYLIGHT)
        super.onCreate(savedInstanceState)
        MapLibre.getInstance(applicationContext)
        ProofSession.requested = intent?.getBooleanExtra(PROOF_EXTRA, false) == true
        if (savedInstanceState == null) {
            incomingManifestUrl.value = extractIncomingRigAddress(intent)
            incomingAutoDownload.value = requestsAutoDownload(intent)
            incomingInitialSearch.value = intent?.getStringExtra("initial_search")?.trim().orEmpty()
            incomingGpx.value = extractIncomingGpx(intent)
        } else {
            // A rotation redelivers the launch intent; only carry over what was not handled yet.
            incomingManifestUrl.value = savedInstanceState.getString(PENDING_MANIFEST_URL).orEmpty()
            incomingAutoDownload.value = savedInstanceState.getBoolean(PENDING_AUTO_DOWNLOAD)
            incomingInitialSearch.value = savedInstanceState.getString(PENDING_INITIAL_SEARCH).orEmpty()
            incomingGpx.value = savedInstanceState.getString(PENDING_GPX).orEmpty()
        }
        setContent {
            val model: TalusViewModel = viewModel()
            val state by model.state.collectAsStateWithLifecycle()
            val manifestOverride by incomingManifestUrl.collectAsStateWithLifecycle()
            val autoDownloadOverride by incomingAutoDownload.collectAsStateWithLifecycle()
            val initialSearchOverride by incomingInitialSearch.collectAsStateWithLifecycle()
            val gpxOverride by incomingGpx.collectAsStateWithLifecycle()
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
                    gpxOverride = gpxOverride,
                    onConsumeGpx = { incomingGpx.value = "" },
                    model = model,
                )
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(PENDING_MANIFEST_URL, incomingManifestUrl.value)
        outState.putBoolean(PENDING_AUTO_DOWNLOAD, incomingAutoDownload.value)
        outState.putString(PENDING_INITIAL_SEARCH, incomingInitialSearch.value)
        outState.putString(PENDING_GPX, incomingGpx.value)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val incoming = extractIncomingRigAddress(intent)
        if (incoming.isNotBlank()) {
            incomingManifestUrl.value = incoming
        }
        if (requestsAutoDownload(intent)) {
            incomingAutoDownload.value = true
        }
        if (intent.getBooleanExtra(PROOF_EXTRA, false)) {
            ProofSession.requested = true
        }
        val incomingSearch = intent.getStringExtra("initial_search")?.trim().orEmpty()
        if (incomingSearch.isNotBlank()) {
            incomingInitialSearch.value = incomingSearch
        }
        extractIncomingGpx(intent).takeIf { it.isNotEmpty() }?.let { incomingGpx.value = it }
    }

    // Any app can start this exported activity, so only debug builds (the offline proof) may skip the tap.
    private fun requestsAutoDownload(intent: Intent?): Boolean =
        BuildConfig.DEBUG && intent?.getBooleanExtra("auto_download", false) == true

    private fun extractIncomingRigAddress(intent: Intent?): String {
        if (intent == null) return ""
        val raw = intent.getStringExtra("manifest_url")?.takeIf { it.isNotBlank() }
            ?: intent.dataString?.takeIf {
                intent.action == Intent.ACTION_VIEW && it.isNotBlank() && intent.scheme != ContentResolver.SCHEME_CONTENT
            }
            ?: return ""
        return runCatching { parseRigLink(raw) }.getOrDefault(raw)
    }

    /** The file another app opens in Talus or shares to it. Reading it only shows what it holds. */
    private fun extractIncomingGpx(intent: Intent?): String {
        // Recents starts Talus with the old intent again, when its right to read the file has ended.
        if (intent == null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return ""
        val uri = when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND -> IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
            else -> null
        }
        return uri?.takeIf { it.scheme == ContentResolver.SCHEME_CONTENT }?.toString().orEmpty()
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

/** A settings screen that can resolve the current error. */
internal enum class ErrorAction { APP_SETTINGS, LOCATION_SETTINGS }

internal data class ScreenState(
    val starting: Boolean = false,
    val pack: InstalledPack? = null,
    val packVerified: Boolean = false,
    val installedPacks: List<InstalledPack> = emptyList(),
    val preview: RemotePackPreview? = null,
    val inspecting: Boolean = false,
    val loading: Boolean = false,
    val cancelling: Boolean = false,
    val progress: TransferProgress? = null,
    val failedDownloadAddress: String? = null,
    val completedDownloads: Int = 0,
    val busyPackId: String? = null,
    val results: List<Place> = emptyList(),
    val searched: Boolean = false,
    val searching: Boolean = false,
    val searchError: String? = null,
    val filterInBounds: Boolean = true,
    val selected: Place? = null,
    val gpsFix: GpsFix? = null,
    val followGps: Boolean = false,
    val isRecordingTrack: Boolean = false,
    val activeTrackPointCount: Int = 0,
    val activeTrackRevision: Int = 0,
    val activeTrackDistanceMeters: Double = 0.0,
    val savedTracks: List<SavedTrack> = emptyList(),
    val loadingTracks: Boolean = true,
    val displayedTrack: LoadedTrack? = null,
    val following: Following? = null,
    /** Recordings an earlier run did not finish, until the person has seen the notice. */
    val recoveredTracks: List<RecoveredTrack> = emptyList(),
    val waypoints: List<Waypoint> = emptyList(),
    val activeWaypoint: Waypoint? = null,
    val savingWaypoint: Boolean = false,
    val waypointError: String? = null,
    val readingGpx: Boolean = false,
    /** A file that waits for the person to save or cancel it. */
    val gpxImport: GpxImport? = null,
    val savingImport: Boolean = false,
    val importError: String? = null,
    val overviewRequest: Int = 0,
    val layerSettings: MapLayerSettings = MapLayerSettings(),
    val error: String? = null,
    val errorAction: ErrorAction? = null,
)

internal fun interface PlaceSearch {
    suspend fun find(pack: InstalledPack, query: String, bounds: GeoBounds?): List<Place>
}

internal class TalusViewModel @JvmOverloads constructor(
    application: Application,
    private val trackSession: TrackSession = (application as TalusApplication).trackSession,
    placeSearch: PlaceSearch? = null,
) : AndroidViewModel(application) {
    private val prefs = application.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val packs = PackStore(
        directory = File(application.filesDir, "packs"),
        sharedOverlaysDirectory = File(application.filesDir, "overlays"),
    )
    private val placeSearch = placeSearch ?: PlaceSearch { pack, query, bounds -> packs.search(pack, query, bounds) }
    private val waypointStore = WaypointStore(File(application.filesDir, "waypoints"))
    private val exportsDirectory = File(application.filesDir, "exports")

    private val current = MutableStateFlow(ScreenState(starting = true, layerSettings = loadLayerSettings()))
    val state = current.asStateFlow()

    /** The last rig that answered, so a cold start doesn't ask for its address again. */
    val lastRigAddress: String get() = prefs.getString(PREF_RIG_ADDRESS, null).orEmpty()

    private val startup: Job
    private var inspectJob: Job? = null
    private var downloadJob: Job? = null
    private var searchJob: Job? = null
    private var showJob: Job? = null
    private var importReading: Job? = null
    private var importSaving: Job? = null
    private val trackListing = Mutex()
    private var savingTrack = false
    private var backgroundWarningShown = false
    private var followingRestored = false

    init {
        viewModelScope.launch {
            trackSession.fix.collect { fix -> current.update { it.copy(gpsFix = fix) } }
        }
        viewModelScope.launch {
            trackSession.recording.collect { recording ->
                val blocked = recording.backgroundBlocked
                val savedElsewhere = current.value.isRecordingTrack && !recording.active && !savingTrack
                current.update {
                    it.copy(
                        isRecordingTrack = recording.active,
                        activeTrackPointCount = recording.pointCount,
                        activeTrackRevision = recording.revision,
                        activeTrackDistanceMeters = recording.distanceMeters,
                    )
                }
                if (blocked && !backgroundWarningShown) {
                    reportError("Android blocked background recording. Keep Talus on screen until you save this track.")
                }
                backgroundWarningShown = blocked
                // Closing and reopening Talus during a long save leaves the save to the earlier screen.
                if (savedElsewhere) viewModelScope.launch { attempt(TRACK_LIST_ERROR) { refreshTracks() } }
            }
        }
        viewModelScope.launch {
            trackSession.following.collect { following ->
                current.update { it.copy(following = following) }
                if (following != null || followingRestored) persistFollowing(following)
            }
        }
        startup = viewModelScope.launch {
            attempt("Couldn't open your offline maps. Restart Talus to try again.") { openStoredData() }
            current.update { it.copy(starting = false) }
            // On its own, so a long track holds up neither the map nor a download that waits for startup.
            viewModelScope.launch { attempt(TRACK_LIST_ERROR) { openSavedTracks() } }
            attempt("Couldn't list the installed trip packs.") {
                val installed = withContext(Dispatchers.IO) { packs.listInstalled() }
                current.update { it.copy(installedPacks = installed) }
            }
        }
    }

    private suspend fun openStoredData() {
        var problem: String? = null
        val snapshot = withContext(Dispatchers.IO) {
            var activePack = try {
                packs.installed()
            } catch (error: Exception) {
                proofLogW("error active pack unreadable: ${error.message}")
                problem = "Your last trip pack couldn't be opened. Download it again from the rig."
                null
            }
            var isVerified = activePack?.let { packs.verify(it) } ?: false
            if (activePack != null && !isVerified) {
                problem = "${activePack.manifest.title} failed its SHA-256 check and may be damaged. " +
                    "Download it again from the rig to repair it."
            }
            if (activePack == null) {
                // Another verified pack beats an onboarding screen when there is no signal.
                activePack = packs.listInstalled().firstOrNull { it.verified }?.let { packs.activate(it.id) }
                isVerified = activePack != null
                if (activePack != null && problem != null) {
                    problem = "Your last trip pack couldn't be opened, so Talus switched to ${activePack.manifest.title}."
                }
            }
            val savedWaypoints = waypointStore.list()
            problem = problem ?: waypointStore.loadIssue
            StartupSnapshot(
                active = activePack?.copy(verified = isVerified),
                verified = isVerified,
                waypoints = savedWaypoints,
            )
        }
        proofLogI("startup active=${snapshot.active?.id ?: "none"} sha256_verified=${snapshot.verified}")
        // Read here, not with the files: a waypoint chosen while they were read must not be undone.
        val activeWaypointId = prefs.getString(PREF_ACTIVE_WAYPOINT_ID, null)
        current.update {
            it.copy(
                pack = snapshot.active,
                packVerified = snapshot.verified,
                installedPacks = listOfNotNull(snapshot.active),
                waypoints = snapshot.waypoints,
                activeWaypoint = snapshot.waypoints.firstOrNull { waypoint -> waypoint.id == activeWaypointId },
                error = problem ?: it.error,
            )
        }
    }

    private suspend fun openSavedTracks() {
        refreshTracks()
        val followed = restoreFollowing()
        val shown = current.value.savedTracks.firstOrNull { it.id == prefs.getString(PREF_DISPLAYED_TRACK_ID, null) } ?: return
        if (followed?.track?.id == shown.id) {
            showJob?.cancel()
            current.update { it.copy(displayedTrack = followed) }
        } else {
            showTrack(shown)
        }
    }

    /**
     * Takes up the line again after Android ended the app. A recording that was followed is a recovered track by now.
     * Returns the track it read, so that showing it does not read a long file twice.
     */
    private suspend fun restoreFollowing(): LoadedTrack? {
        val id = prefs.getString(PREF_FOLLOWED_TRACK_ID, null)
        val track = when {
            id == null -> null
            id.isEmpty() -> current.value.recoveredTracks.maxByOrNull { it.stoppedAt }?.track
            else -> current.value.savedTracks.firstOrNull { it.id == id }
        }
        var loaded: LoadedTrack? = null
        fun nothingChosenSince() = trackSession.following.value == null && current.value.activeWaypoint == null
        if (track != null && track.problem == null && nothingChosenSince()) {
            val limit = if (prefs.contains(PREF_FOLLOW_POINT_LIMIT)) prefs.getInt(PREF_FOLLOW_POINT_LIMIT, 0) else null
            val reversed = if (prefs.contains(PREF_FOLLOW_REVERSED)) prefs.getBoolean(PREF_FOLLOW_REVERSED, false) else null
            val line = withContext(Dispatchers.IO) {
                val read = trackSession.loadTrack(track).also { loaded = it }
                FollowLine(if (limit == null) read.segments else listOf(read.segments.flatten().take(limit)))
            }
            val position = if (prefs.contains(PREF_FOLLOW_POSITION)) prefs.getInt(PREF_FOLLOW_POSITION, 0).toDouble() else null
            if (nothingChosenSince()) {
                trackSession.follow(Following(line, track.name, track.id, limit, reversed, resumeAt = position))
            }
        }
        followingRestored = true
        persistFollowing(trackSession.following.value)
        return loaded
    }

    /** Called on every fix: a value that did not change is not written again. */
    private fun persistFollowing(following: Following?) = prefs.edit().apply {
        if (following == null) remove(PREF_FOLLOWED_TRACK_ID) else putString(PREF_FOLLOWED_TRACK_ID, following.trackId.orEmpty())
        val reversed = following?.reversed
        if (reversed == null) remove(PREF_FOLLOW_REVERSED) else putBoolean(PREF_FOLLOW_REVERSED, reversed)
        val limit = following?.pointLimit
        if (limit == null) remove(PREF_FOLLOW_POINT_LIMIT) else putInt(PREF_FOLLOW_POINT_LIMIT, limit)
        val position = following?.run { readout?.furthest ?: resumeAt }
        if (position == null) {
            remove(PREF_FOLLOW_POSITION)
        } else {
            putInt(PREF_FOLLOW_POSITION, (position / SAVED_POSITION_STEP_METERS).roundToInt() * SAVED_POSITION_STEP_METERS)
        }
    }.apply()

    /** One listing at a time, so the last one published is the newest. */
    private suspend fun refreshTracks() = trackListing.withLock {
        val recovered = withContext(Dispatchers.IO) { trackSession.recoverInterrupted() }
        current.update { it.copy(recoveredTracks = it.recoveredTracks + recovered) }
        if (trackSession.hasUnsavedRecording) {
            reportError("A recording that was cut off couldn't be saved yet. Delete a track or a trip pack to free some space.")
        }
        val tracks = withContext(Dispatchers.IO) { trackSession.listSavedTracks() }
        current.update { it.copy(savedTracks = tracks, loadingTracks = false) }
    }

    private suspend fun changeTracks(change: (List<SavedTrack>) -> List<SavedTrack>) {
        // A listing under way may have read the folder before this change.
        val outdated = current.value.loadingTracks || trackListing.isLocked
        current.update { it.copy(savedTracks = change(it.savedTracks)) }
        if (outdated || trackSession.hasUnsavedRecording) refreshTracks()
    }

    /** Puts a track on the map. The newest request wins, and a track that cannot be drawn is left alone. */
    private fun showTrack(track: SavedTrack) {
        showJob?.cancel()
        if (track.problem != null) return
        showJob = viewModelScope.launch {
            attempt("Couldn't open that track. Try again.") {
                val loaded = withContext(Dispatchers.IO) { trackSession.loadTrack(track) }
                current.update { it.copy(displayedTrack = loaded) }
            }
        }
    }

    /** Follows a saved track and puts it on the map. */
    fun followTrack(track: SavedTrack) {
        if (track.problem != null) return
        showJob?.cancel()
        showJob = viewModelScope.launch {
            attempt("Couldn't open that track. Try again.") {
                val loaded = current.value.displayedTrack?.takeIf { it.track.id == track.id }
                    ?: withContext(Dispatchers.IO) { trackSession.loadTrack(track) }
                startFollowing(track.name, track.id, loaded.segments)
                persistDisplayedTrackId(track.id)
                current.update { it.copy(displayedTrack = loaded) }
            }
        }
    }

    /** Follows the live recording back to its start, as far as it goes now. The recording continues. */
    fun followBack() {
        viewModelScope.launch {
            val points = withContext(Dispatchers.Default) { trackSession.recordingPoints() }
            if (points.isNotEmpty()) startFollowing("Your recording", null, listOf(points), points.size, reversed = true)
        }
    }

    private suspend fun startFollowing(
        name: String,
        trackId: String?,
        segments: List<List<TrackPoint>>,
        pointLimit: Int? = null,
        reversed: Boolean? = null,
    ) {
        val line = withContext(Dispatchers.Default) { FollowLine(segments) }
        persistActiveWaypointId(null)
        current.update { it.copy(activeWaypoint = null) }
        trackSession.follow(Following(line, name, trackId, pointLimit, reversed))
    }

    fun reverseFollowing() = trackSession.reverseFollowing()

    fun stopFollowing() = trackSession.stopFollowing()

    private data class StartupSnapshot(
        val active: InstalledPack?,
        val verified: Boolean,
        val waypoints: List<Waypoint>,
    )

    fun dismissError() = current.update { it.copy(error = null, errorAction = null) }

    fun reportError(message: String, action: ErrorAction? = null) =
        current.update { it.copy(error = message, errorAction = action) }

    fun resolvePastedRigLink(rawText: String, onResolved: (String) -> Unit) {
        runCatching { parseRigLink(rawText) }
            .onSuccess { normalized ->
                dismissError()
                onResolved(normalized)
            }
            .onFailure { error -> reportError(error.message ?: "Clipboard has no valid Talus rig link.") }
    }

    /** Drops a preview that describes a different address from the one now in the field. */
    fun discardPreview() {
        inspectJob?.cancel()
        current.update { it.copy(preview = null, inspecting = false) }
    }

    fun inspect(address: String) {
        if (current.value.loading || current.value.inspecting) return
        current.update { it.copy(inspecting = true, preview = null, error = null, errorAction = null) }
        inspectJob = viewModelScope.launch {
            attempt("Couldn't inspect that rig. Check the address and try again.") {
                val normalized = parseRigLink(address)
                val preview = packs.inspect(normalized)
                current.update { it.copy(preview = preview, error = null, errorAction = null) }
                rememberRigAddress(address)
            }
            // Skipped when cancelled: whoever cancelled this already owns the flag.
            current.update { it.copy(inspecting = false) }
        }
    }

    fun download(address: String) {
        if (current.value.loading || current.value.busyPackId != null) return
        inspectJob?.cancel()
        current.update {
            it.copy(
                loading = true,
                cancelling = false,
                inspecting = false,
                progress = null,
                failedDownloadAddress = null,
                error = null,
                errorAction = null,
            )
        }
        downloadJob = viewModelScope.launch {
            try {
                // Startup writes the active pack too; let it finish so it can't undo this one.
                startup.join()
                val normalized = parseRigLink(address)
                val startedAssets = mutableSetOf<String>()
                val installed = packs.fetch(normalized) { progress ->
                    if (startedAssets.add(progress.currentAsset)) {
                        proofLogI("transfer_start asset=${progress.currentAsset} progress=${progress.bytes} total=${progress.total}")
                    }
                    current.update { it.copy(progress = progress) }
                }
                val allPacks = withContext(Dispatchers.IO) { packs.listInstalled() }
                rememberRigAddress(address)
                publishDownloaded(installed, allPacks)
            } catch (cancelled: CancellationException) {
                if (current.value.cancelling) withContext(NonCancellable) { finishCancelledDownload() }
                throw cancelled
            } catch (error: Exception) {
                if (current.value.cancelling) {
                    withContext(NonCancellable) { finishCancelledDownload() }
                    return@launch
                }
                proofLogW("error ${error.message}")
                current.update {
                    it.copy(
                        loading = false,
                        cancelling = false,
                        progress = null,
                        failedDownloadAddress = address,
                        error = friendlyError(error, "Couldn't download the trip pack. Try again."),
                        errorAction = null,
                    )
                }
            }
        }
    }

    /** Stops the transfer. Finished bytes stay staged, so downloading again resumes from there. */
    fun cancelDownload() {
        if (!current.value.loading || current.value.cancelling) return
        current.update { it.copy(cancelling = true) }
        downloadJob?.cancel()
    }

    private suspend fun finishCancelledDownload() {
        // The pack may have been activated just before the cancel arrived.
        val active = withContext(Dispatchers.IO) { runCatching { packs.installed() }.getOrNull() }
        if (active != null && active.id != current.value.pack?.id) {
            publishDownloaded(active, withContext(Dispatchers.IO) { packs.listInstalled() })
        } else {
            current.update { it.copy(loading = false, cancelling = false, progress = null) }
        }
    }

    private fun publishDownloaded(installed: InstalledPack, allPacks: List<InstalledPack>) {
        proofLogI(
            "pack_installed id=${installed.id} sha256_verified=true " +
                installed.manifest.assets.joinToString(" ") { "${it.name}=${it.sha256}" },
        )
        searchJob?.cancel()
        current.update {
            it.withPack(installed, verified = true, allPacks = allPacks).copy(
                preview = null,
                loading = false,
                cancelling = false,
                progress = null,
                completedDownloads = it.completedDownloads + 1,
            )
        }
    }

    private fun ScreenState.withPack(
        next: InstalledPack?,
        verified: Boolean,
        allPacks: List<InstalledPack>,
    ): ScreenState = copy(
        pack = next,
        packVerified = verified,
        installedPacks = allPacks,
        results = emptyList(),
        searched = false,
        searching = false,
        searchError = null,
        selected = null,
        error = null,
        errorAction = null,
    )

    fun activatePack(packId: String) = changePack(packId, "Couldn't switch trip packs. Try again.") {
        val (activated, allPacks) = withContext(Dispatchers.IO) {
            val next = packs.activate(packId)
            next to packs.listInstalled()
        }
        searchJob?.cancel()
        current.update { it.withPack(activated, verified = true, allPacks = allPacks).copy(followGps = false) }
    }

    fun deletePack(packId: String) = changePack(packId, "Couldn't delete that trip pack. Try again.") {
        val previousActiveId = current.value.pack?.id
        val (remainingActive, allPacks) = withContext(Dispatchers.IO) {
            val next = packs.delete(packId)
            next to packs.listInstalled()
        }
        if (previousActiveId != remainingActive?.id) {
            searchJob?.cancel()
            current.update { it.withPack(remainingActive, remainingActive?.verified == true, allPacks) }
        } else {
            current.update { it.copy(installedPacks = allPacks, error = null, errorAction = null) }
        }
        // On its own, because no other pack change can start until this one ends.
        if (trackSession.hasUnsavedRecording) viewModelScope.launch { attempt(TRACK_LIST_ERROR) { refreshTracks() } }
    }

    /** One pack change at a time, so two quick taps can't leave the map and disk disagreeing. */
    private fun changePack(packId: String, failure: String, change: suspend () -> Unit) {
        if (current.value.loading || current.value.busyPackId != null) return
        current.update { it.copy(busyPackId = packId) }
        viewModelScope.launch {
            startup.join()
            var succeeded = false
            attempt(failure) {
                change()
                succeeded = true
            }
            if (!succeeded) {
                attempt(failure) {
                    val installed = withContext(Dispatchers.IO) { packs.listInstalled() }
                    current.update { it.copy(installedPacks = installed) }
                }
            }
            current.update { it.copy(busyPackId = null) }
        }
    }

    fun search(query: String) {
        val pack = current.value.pack ?: return
        // Only the newest query may publish; a slow older one would replace its results.
        searchJob?.cancel()
        current.update { it.copy(searching = true, searchError = null) }
        searchJob = viewModelScope.launch {
            try {
                val bounds = if (current.value.filterInBounds) pack.manifest.bounds else null
                val results = placeSearch.find(pack, query, bounds)
                ensureActive()
                searchProofMessage(
                    debugBuild = BuildConfig.DEBUG,
                    proofRequested = ProofSession.requested,
                    query = query,
                    packId = pack.id,
                    hitCount = results.size,
                    names = results.map { it.name },
                )?.let(::proofLogI)
                current.update { state ->
                    state.copy(
                        results = results,
                        searched = true,
                        searching = false,
                        selected = results.firstOrNull() ?: state.selected,
                        followGps = if (results.isNotEmpty()) false else state.followGps,
                    )
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                proofLogW("error ${error.message}")
                current.update {
                    it.copy(
                        results = emptyList(),
                        searched = true,
                        searching = false,
                        searchError = friendlyError(error, "Search couldn't read this trip pack. Try again."),
                    )
                }
            }
        }
    }

    fun clearSearch() {
        searchJob?.cancel()
        current.update {
            it.copy(
                results = emptyList(),
                searched = false,
                searching = false,
                searchError = null,
            )
        }
    }

    fun toggleBoundsFilter(query: String) {
        val next = !current.value.filterInBounds
        current.update { it.copy(filterInBounds = next) }
        if ((current.value.searched || current.value.searching) && query.isNotBlank()) {
            search(query)
        }
    }

    fun select(place: Place?) = current.update {
        it.copy(
            selected = place,
            followGps = if (place != null) false else it.followGps,
        )
    }

    fun setFollowGps(enabled: Boolean) {
        current.update {
            it.copy(
                followGps = enabled,
                selected = if (enabled) null else it.selected,
            )
        }
        if (enabled) warnIfLocationIsOff()
    }

    fun showOverview() {
        persistActiveWaypointId(null)
        current.update {
            it.copy(
                selected = null,
                activeWaypoint = null,
                followGps = false,
                overviewRequest = it.overviewRequest + 1,
            )
        }
    }

    fun setScreenVisible(visible: Boolean) = trackSession.setScreenVisible(visible)

    fun onLocationPermissionChanged() = trackSession.refreshLocationUpdates()

    fun reportLocationDenied() = reportError(
        "Talus needs location access to show your position and record tracks.",
        ErrorAction.APP_SETTINGS,
    )

    private fun warnIfLocationIsOff() {
        if (!trackSession.isLocationEnabled()) {
            reportError("Location is turned off on this device.", ErrorAction.LOCATION_SETTINGS)
        }
    }

    fun startTrackRecording() {
        if (current.value.isRecordingTrack || savingTrack) return
        dismissError()
        val mapTitle = current.value.pack?.manifest?.title?.substringBefore(",")?.trim()
        val name = TrackRecorder.defaultTrackName(listOfNotNull(mapTitle, "Trail").joinToString(" "))
        trackSession.start(unusedName(name, current.value.savedTracks.mapTo(HashSet()) { it.name }))
        if (!hasFineLocationPermission(getApplication())) {
            reportError(
                "Only approximate location is allowed, so this track will be rough. Turn on precise location for Talus.",
                ErrorAction.APP_SETTINGS,
            )
        }
        warnIfLocationIsOff()
    }

    fun stopAndSaveTrackRecording() {
        if (savingTrack || !current.value.isRecordingTrack) return
        savingTrack = true
        val hadPoints = current.value.activeTrackPointCount > 0
        viewModelScope.launch {
            attempt("Couldn't save the track. It is still recording, so try again.") {
                val saved = withContext(Dispatchers.IO) { trackSession.finish() }
                savingTrack = false
                if (saved == null && hadPoints) {
                    refreshTracks()
                } else if (saved == null) {
                    reportError("No GPS points arrived, so there was no track to save.")
                } else {
                    persistDisplayedTrackId(saved.id)
                    dismissError()
                    showTrack(saved)
                    changeTracks { tracks -> listOf(saved) + tracks.filterNot { it.id == saved.id } }
                }
            }
            savingTrack = false
        }
    }

    /** Copies every point of the live recording; the map calls it when it redraws. */
    fun activeTrackPoints(): List<TrackPoint> = trackSession.recordingPoints()

    fun dismissRecoveredTrack(recovered: RecoveredTrack) = current.update { it.copy(recoveredTracks = it.recoveredTracks - recovered) }

    fun showRecoveredTrack(recovered: RecoveredTrack) {
        dismissRecoveredTrack(recovered)
        if (current.value.displayedTrack?.track?.id != recovered.track.id) toggleSavedTrackDisplay(recovered.track)
    }

    fun toggleSavedTrackDisplay(track: SavedTrack) {
        val hide = current.value.displayedTrack?.track?.id == track.id
        persistDisplayedTrackId(if (hide) null else track.id)
        showJob?.cancel()
        if (hide) {
            current.update { it.copy(displayedTrack = null) }
        } else {
            current.update { it.copy(selected = null, followGps = false) }
            showTrack(track)
        }
    }

    fun deleteSavedTrack(trackId: String) {
        viewModelScope.launch {
            attempt("Couldn't delete that track. Try again.") {
                if (!withContext(Dispatchers.IO) { trackSession.deleteTrack(trackId) }) {
                    refreshTracks()
                    error("Couldn't delete that track. Try again.")
                }
                if (prefs.getString(PREF_DISPLAYED_TRACK_ID, null) == trackId) {
                    showJob?.cancel()
                    persistDisplayedTrackId(null)
                }
                current.update {
                    it.copy(
                        displayedTrack = it.displayedTrack?.takeIf { shown -> shown.track.id != trackId },
                        recoveredTracks = it.recoveredTracks.filterNot { recovered -> recovered.track.id == trackId },
                        error = null,
                    )
                }
                changeTracks { tracks -> tracks.filterNot { it.id == trackId } }
            }
        }
    }

    /**
     * Reads a GPX file for the person to check. A save is finished first. An earlier file that is still being read is
     * given up, because the app that hands it over may never finish.
     */
    fun openGpx(uri: Uri) {
        importReading?.cancel()
        importReading = viewModelScope.launch {
            importSaving?.join()
            current.update { it.copy(readingGpx = true, gpxImport = null, importError = null, error = null, errorAction = null) }
            attempt("Couldn't open that file. Choose it again, or share it to Talus from the app that has it.") {
                val resolver = getApplication<Application>().contentResolver
                val listed = current.value.savedTracks.takeUnless { current.value.loadingTracks }
                val import = withContext(Dispatchers.IO) {
                    val takenNames = (listed ?: trackSession.listSavedTracks()).mapTo(HashSet()) { it.name }
                    readImport(
                        fileName = displayName(resolver, uri),
                        copy = File.createTempFile("import", ".gpx", getApplication<Application>().cacheDir),
                        takenNames = takenNames,
                        waypointRoom = MAX_WAYPOINTS - waypointStore.list().size,
                    ) { resolver.openInputStream(uri) }
                }
                current.update { it.copy(gpxImport = import) }
            }
            current.update { it.copy(readingGpx = false) }
        }
    }

    fun dismissGpxImport() = current.update { it.copy(gpxImport = null, importError = null) }

    /** Saves the file that was read, then shows its first track. */
    fun saveGpxImport(onSaved: (List<SavedTrack>) -> Unit = {}) {
        val import = current.value.gpxImport ?: return
        if (current.value.savingImport) return
        current.update { it.copy(savingImport = true, importError = null) }
        importSaving = viewModelScope.launch {
            try {
                val (saved, pins) = withContext(Dispatchers.IO) {
                    trackSession.saveImport(import, waypointStore) to waypointStore.list()
                }
                current.update { it.copy(waypoints = pins, gpxImport = null) }
                saved.firstOrNull()?.let(::toggleSavedTrackDisplay)
                onSaved(saved)
                changeTracks { tracks -> (saved + tracks).distinctBy { it.id }.sortedByDescending { it.id } }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                proofLogW("error ${error.message}")
                val message = friendlyError(error, "Couldn't save that file. Nothing was imported. Try again.")
                // The sheet may have been swiped away during the save.
                if (current.value.gpxImport == null) reportError(message) else current.update { it.copy(importError = message) }
                // A listing under way may have seen tracks that are gone again.
                changeTracks { it }
            } finally {
                current.update { it.copy(savingImport = false) }
            }
        }
    }

    private fun displayName(resolver: ContentResolver, uri: Uri): String = runCatching {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
    }.getOrNull().orEmpty()

    fun addWaypoint(
        name: String,
        latitude: Double,
        longitude: Double,
        category: WaypointCategory,
        note: String,
        elevationMeters: Double? = null,
        onSaved: () -> Unit = {},
    ) {
        if (current.value.savingWaypoint) return
        current.update { it.copy(savingWaypoint = true, waypointError = null) }
        viewModelScope.launch {
            try {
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
                // A pin dropped on the way must not end the line that is being followed.
                val target = created.takeIf { trackSession.following.value == null }
                persistActiveWaypointId(target?.id)
                current.update {
                    it.copy(
                        waypoints = all,
                        activeWaypoint = target,
                        selected = null,
                        savingWaypoint = false,
                    )
                }
                onSaved()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                proofLogW("error ${error.message}")
                current.update {
                    it.copy(
                        savingWaypoint = false,
                        waypointError = friendlyError(error, "Couldn't save the waypoint. Try again."),
                    )
                }
            }
        }
    }

    fun clearWaypointError() = current.update { it.copy(waypointError = null) }

    fun toggleActiveWaypoint(waypoint: Waypoint?) {
        val next = when {
            waypoint == null -> null
            current.value.activeWaypoint?.id == waypoint.id -> null
            else -> waypoint
        }
        if (next != null) trackSession.stopFollowing()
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
            attempt("Couldn't delete that waypoint. Try again.") {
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
            attempt("Couldn't export the waypoints. Try again.") {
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

    private fun rememberRigAddress(address: String) = prefs.edit().putString(PREF_RIG_ADDRESS, address.trim()).apply()

    private suspend fun attempt(fallback: String, block: suspend () -> Unit) {
        try {
            block()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            // Work that was given up may still fail later, and nobody waits for it any more.
            currentCoroutineContext().ensureActive()
            proofLogW("error ${error.message}")
            reportError(friendlyError(error, fallback))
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

/** What the map reports back to the screen around it. */
internal class MapEvents(
    val onLongPress: (Double, Double) -> Unit,
    val onUserPan: () -> Unit,
    val onLoadFailed: () -> Unit,
    val onLoaded: () -> Unit,
)

/** The map slot. Tests replace it because MapLibre's native library only loads on a device. */
internal typealias CockpitMap = @Composable (pack: InstalledPack, state: ScreenState, attempt: Int, events: MapEvents) -> Unit

@Composable
internal fun TalusCockpitScreen(
    manifestOverride: String,
    onConsumeManifestOverride: () -> Unit,
    autoDownloadOverride: Boolean = false,
    onConsumeAutoDownload: () -> Unit = {},
    initialSearchOverride: String = "",
    onConsumeInitialSearch: () -> Unit = {},
    gpxOverride: String = "",
    onConsumeGpx: () -> Unit = {},
    model: TalusViewModel = viewModel(),
    map: CockpitMap = { pack, state, attempt, events -> FullBleedOfflineMap(pack, state, attempt, events, model::activeTrackPoints) },
) {
    val context = LocalContext.current
    val state by model.state.collectAsStateWithLifecycle()
    val connectivity by rememberConnectivityState()
    val focusManager = LocalFocusManager.current
    val night = state.layerSettings.theme == MapTheme.NIGHT_CABIN
    val palette = if (night) AppleDarkPalette else AppleLightPalette

    var pendingLocationAction by rememberSaveable { mutableStateOf<LocationAction?>(null) }
    val performLocationAction: (LocationAction) -> Unit = { action ->
        when (action) {
            LocationAction.FOLLOW -> model.setFollowGps(true)
            LocationAction.RECORD -> model.startTrackRecording()
        }
    }
    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestMultiplePermissions(),
    ) { grants ->
        val action = pendingLocationAction
        pendingLocationAction = null
        model.onLocationPermissionChanged()
        when {
            hasLocationPermission(context) -> action?.let(performLocationAction)
            // An empty result means the prompt was interrupted, not refused.
            grants.isNotEmpty() -> model.reportLocationDenied()
        }
    }
    val requestLocation: (LocationAction) -> Unit = { action ->
        val missing = missingPermissions(context, forRecording = action == LocationAction.RECORD)
        if (missing.isEmpty() || (action == LocationAction.FOLLOW && hasLocationPermission(context))) {
            performLocationAction(action)
        } else {
            pendingLocationAction = action
            permissionLauncher.launch(missing)
        }
    }

    // The map keeps to the person too, and Android asks for location if it has to.
    val follow: (start: () -> Unit) -> Unit = { start ->
        start()
        requestLocation(LocationAction.FOLLOW)
    }

    val gpxPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) model.openGpx(uri)
    }

    LifecycleStartEffect(model) {
        // Also picks up a permission granted in Settings while Talus was away.
        model.setScreenVisible(true)
        onStopOrDispose { model.setScreenVisible(false) }
    }

    var address by rememberSaveable {
        mutableStateOf(manifestOverride.ifBlank { model.lastRigAddress })
    }
    var search by rememberSaveable { mutableStateOf("") }
    var showSearchOverlay by rememberSaveable { mutableStateOf(false) }
    var showLayersSheet by rememberSaveable { mutableStateOf(false) }
    var activeDrawerTab by rememberSaveable { mutableStateOf<DrawerTab?>(null) }
    var waypointDraft by rememberSaveable(stateSaver = WaypointDraftSaver) { mutableStateOf(null) }
    var seenDownloads by remember { mutableIntStateOf(state.completedDownloads) }
    var mapFailed by remember(state.pack?.id) { mutableStateOf(false) }
    var mapAttempt by remember { mutableIntStateOf(0) }

    val changeAddress: (String) -> Unit = {
        address = it
        model.discardPreview()
    }
    val runErrorAction: (ErrorAction) -> Unit = { action ->
        val intent = when (action) {
            ErrorAction.APP_SETTINGS -> Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", context.packageName, null),
            )
            ErrorAction.LOCATION_SETTINGS -> Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
        }
        runCatching { context.startActivity(intent) }
            .onSuccess { model.dismissError() }
            .onFailure { model.reportError("Open Android Settings and allow location for Talus.") }
    }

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
            model.resolvePastedRigLink(rawClip, changeAddress)
        }
    }

    LaunchedEffect(manifestOverride, autoDownloadOverride, state.starting) {
        if (manifestOverride.isBlank()) return@LaunchedEffect
        if (autoDownloadOverride) {
            changeAddress(manifestOverride)
            model.download(manifestOverride)
            onConsumeAutoDownload()
            onConsumeManifestOverride()
        } else if (!state.starting) {
            // Wait for startup, or a link opened cold looks like there is no pack and shows nothing.
            changeAddress(manifestOverride)
            if (state.pack != null) activeDrawerTab = DrawerTab.RIG_SYNC
            onConsumeManifestOverride()
        }
    }

    LaunchedEffect(gpxOverride) {
        if (gpxOverride.isEmpty()) return@LaunchedEffect
        model.openGpx(Uri.parse(gpxOverride))
        onConsumeGpx()
    }

    LaunchedEffect(initialSearchOverride, state.pack?.id) {
        if (initialSearchOverride.isNotBlank() && state.pack != null) {
            search = initialSearchOverride
            model.search(initialSearchOverride)
            onConsumeInitialSearch()
        }
    }

    LaunchedEffect(state.pack?.id) {
        // After process death the query text comes back but its results do not.
        if (showSearchOverlay && search.isNotBlank() && !state.searched && !state.searching && initialSearchOverride.isBlank()) {
            model.search(search)
        }
    }

    LaunchedEffect(state.completedDownloads) {
        if (state.completedDownloads != seenDownloads) activeDrawerTab = null
        seenDownloads = state.completedDownloads
    }

    BackHandler(enabled = showSearchOverlay || state.searchError != null) {
        showSearchOverlay = false
        model.clearSearch()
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
            saving = state.savingWaypoint,
            error = state.waypointError,
            onDismiss = {
                waypointDraft = null
                model.clearWaypointError()
            },
            onSave = { name, category, note ->
                model.addWaypoint(
                    name = name,
                    latitude = draft.latitude,
                    longitude = draft.longitude,
                    category = category,
                    note = note,
                    elevationMeters = draft.elevationMeters,
                    onSaved = { waypointDraft = null },
                )
            },
        )
    }

    activeDrawerTab?.let { tab ->
        AppleFieldDrawerSheet(palette = palette, onDismiss = { activeDrawerTab = null }) {
            AppleFieldDrawerContent(
                currentTab = tab,
                onSelectTab = { activeDrawerTab = it },
                palette = palette,
                packs = state.installedPacks,
                activePackId = state.pack?.id,
                busyPackId = state.busyPackId,
                packChangesEnabled = !state.loading && state.busyPackId == null,
                onActivatePack = { packId ->
                    showSearchOverlay = false
                    model.activatePack(packId)
                },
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
                loadingTracks = state.loadingTracks,
                displayedTrackId = state.displayedTrack?.track?.id,
                isRecording = state.isRecordingTrack,
                activePointCount = state.activeTrackPointCount,
                activeDistanceMeters = state.activeTrackDistanceMeters,
                onImportGpx = {
                    // Any type, because many file apps do not know what a GPX file is.
                    runCatching { gpxPicker.launch(arrayOf("*/*")) }
                        .onFailure { model.reportError("This device has no app for choosing files. Share the GPX file to Talus instead.") }
                },
                onStartRecording = { requestLocation(LocationAction.RECORD) },
                onStopRecording = model::stopAndSaveTrackRecording,
                followedTrackId = state.following?.trackId,
                onFollowTrack = { track ->
                    activeDrawerTab = null
                    follow { model.followTrack(track) }
                },
                onStopFollowing = model::stopFollowing,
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
                onAddressChange = changeAddress,
                onPasteClipboardLink = pasteFromClipboard,
                loading = state.loading,
                cancelling = state.cancelling,
                downloadFailed = state.failedDownloadAddress == address,
                inspecting = state.inspecting,
                progress = state.progress,
                preview = state.preview,
                error = state.error,
                errorAction = state.errorAction,
                onErrorAction = runErrorAction,
                onDismissError = model::dismissError,
                onCancelDownload = model::cancelDownload,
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

    state.gpxImport?.let { import ->
        LaunchedEffect(import) { activeDrawerTab = null }
        GpxImportSheet(
            import = import,
            hasPack = state.pack != null,
            saving = state.savingImport,
            error = state.importError,
            palette = palette,
            onSave = {
                model.saveGpxImport { saved ->
                    if (saved.isEmpty() && state.pack != null) activeDrawerTab = DrawerTab.WAYPOINTS
                }
            },
            onDismiss = model::dismissGpxImport,
        )
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.mapGround),
    ) {
        val activePack = state.pack
        if (activePack != null) {
            map(
                activePack,
                state,
                mapAttempt,
                MapEvents(
                    onLongPress = { lat, lon ->
                        focusManager.clearFocus()
                        showSearchOverlay = false
                        waypointDraft = WaypointDraft(latitude = lat, longitude = lon)
                    },
                    onUserPan = { model.setFollowGps(false) },
                    onLoadFailed = { mapFailed = true },
                    onLoaded = { mapFailed = false },
                ),
            )
        } else {
            EmptyCartographicBackdrop(palette = palette)
        }

        // Top Floating Apple Maps Capsule Search Bar + Live Recording Pill + Search Dropdown
        Column(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .windowInsetsPadding(
                    WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal),
                )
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
                    color = palette.red,
                    shape = RoundedCornerShape(999.dp),
                    shadowElevation = 6.dp,
                    modifier = Modifier
                        .height(30.dp)
                        .semantics { onClick(label = "Stop and save GPX", action = null) },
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
                            text = if (state.activeTrackPointCount == 0) {
                                "REC · Waiting for GPS"
                            } else {
                                "REC · ${state.activeTrackPointCount} pts · ${formatCompactDistance(state.activeTrackDistanceMeters)}"
                            },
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

            state.recoveredTracks.firstOrNull()?.let { recovered ->
                MessageBanner(
                    message = "Recording was cut off after ${formatLocalTime(recovered.stoppedAt)}. " +
                        "It is saved as “${recovered.track.name}”.",
                    actionLabel = "Show".takeIf { activePack != null && recovered.track.problem == null },
                    palette = palette,
                    isError = false,
                    onAction = { model.showRecoveredTrack(recovered) },
                    onDismiss = { model.dismissRecoveredTrack(recovered) },
                )
            }

            if (state.readingGpx) MessageBanner(message = "Reading the GPX file…", palette = palette, isError = false)

            if (activePack != null && mapFailed) {
                MessageBanner(
                    message = "The offline map couldn't be drawn.",
                    actionLabel = "Retry",
                    palette = palette,
                    onAction = {
                        mapFailed = false
                        mapAttempt++
                    },
                )
            }

            state.error?.takeIf { activePack != null && activeDrawerTab == null }?.let { message ->
                MessageBanner(
                    message = message,
                    actionLabel = state.errorAction?.let { "Settings" },
                    palette = palette,
                    onAction = { state.errorAction?.let(runErrorAction) },
                    onDismiss = model::dismissError,
                )
            }

            val searchVisible = showSearchOverlay && (state.searched || state.searching)
            if (activePack != null && (searchVisible || state.searchError != null)) {
                AppleSearchDropdownCard(
                    results = state.results,
                    searching = state.searching,
                    error = state.searchError,
                    selected = state.selected,
                    filterInBounds = state.filterInBounds,
                    palette = palette,
                    onRetry = { model.search(search) },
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
                            suggestedName = place.name.take(MAX_WAYPOINT_NAME),
                            suggestedCategory = inferWaypointCategory(place.category),
                        )
                    },
                    onClose = {
                        showSearchOverlay = false
                        if (state.searchError != null) model.clearSearch()
                    },
                )
            }
        }

        if (activePack == null && state.starting && !state.loading) {
            StartupCard(palette = palette, modifier = Modifier.align(Alignment.Center))
        } else if (activePack == null && activeDrawerTab == null) {
            // Onboarding Inset-Grouped Card when no local pack is installed yet
            Surface(
                color = palette.glassSurface,
                shape = RoundedCornerShape(20.dp),
                border = BorderStroke(0.5.dp, palette.glassBorder),
                shadowElevation = 12.dp,
                modifier = Modifier
                    .align(Alignment.Center)
                    .windowInsetsPadding(WindowInsets.safeDrawing)
                    .padding(start = 16.dp, end = 16.dp, top = 64.dp)
                    .fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier
                        .verticalScroll(rememberScrollState())
                        .padding(vertical = 8.dp),
                ) {
                    RigTransferInsetContent(
                        address = address,
                        onAddressChange = changeAddress,
                        onPasteClipboardLink = pasteFromClipboard,
                        loading = state.loading,
                        cancelling = state.cancelling,
                        downloadFailed = state.failedDownloadAddress == address,
                        inspecting = state.inspecting,
                        progress = state.progress,
                        preview = state.preview,
                        error = state.error,
                        palette = palette,
                        insideGroupedSheet = false,
                        onCancelDownload = model::cancelDownload,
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
                palette = palette,
                onOpenLayers = { showLayersSheet = true },
                onToggleTheme = model::toggleTheme,
                onToggleFollow = {
                    if (state.followGps) model.setFollowGps(false) else requestLocation(LocationAction.FOLLOW)
                },
                onStartRecording = { requestLocation(LocationAction.RECORD) },
                onStopAndSaveRecording = model::stopAndSaveTrackRecording,
                modifier = Modifier
                    .align(Alignment.CenterEnd)
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.End))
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
                displayedTrack = state.displayedTrack?.track,
                savedTrackCount = state.savedTracks.size,
                palette = palette,
                onExpandPacks = { activeDrawerTab = DrawerTab.PACKS },
                onExpandWaypoints = { activeDrawerTab = DrawerTab.WAYPOINTS },
                onExpandTracks = { activeDrawerTab = DrawerTab.TRACKS },
                onExpandRigSync = { activeDrawerTab = DrawerTab.RIG_SYNC },
                onClearActiveWaypoint = { model.toggleActiveWaypoint(null) },
                onResetOverview = model::showOverview,
                modifier = Modifier.align(Alignment.BottomCenter),
                following = state.following,
            ) {
                val following = state.following
                val shown = state.displayedTrack?.track
                if (following != null) {
                    FollowPanel(following, state.isRecordingTrack, palette, onReverse = model::reverseFollowing, onStop = model::stopFollowing)
                } else {
                    if (state.isRecordingTrack && state.activeTrackPointCount > 1) {
                        FollowOffer("Recording this track", "Follow back", palette) { follow(model::followBack) }
                    }
                    if (shown != null) FollowOffer(shown.name, "Follow", palette) { follow { model.followTrack(shown) } }
                }
            }
        }
    }
}

private fun missingPermissions(context: Context, forRecording: Boolean): Array<String> = buildList {
    if (!hasFineLocationPermission(context)) {
        // Android 12+ ignores a precise-only request, so always ask for both.
        add(Manifest.permission.ACCESS_FINE_LOCATION)
        add(Manifest.permission.ACCESS_COARSE_LOCATION)
    }
    if (
        forRecording &&
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
        context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
        add(Manifest.permission.POST_NOTIFICATIONS)
    }
}.toTypedArray()

@Composable
private fun StartupCard(palette: ApplePalette, modifier: Modifier = Modifier) {
    Surface(
        color = palette.glassSurface,
        shape = RoundedCornerShape(20.dp),
        border = BorderStroke(0.5.dp, palette.glassBorder),
        shadowElevation = 12.dp,
        modifier = modifier
            .padding(horizontal = 16.dp)
            .fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                text = "Opening offline maps…",
                color = palette.label,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
            )
            LinearProgressIndicator(
                color = palette.blue,
                trackColor = palette.secondaryFill,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
internal fun MessageBanner(
    message: String,
    palette: ApplePalette,
    modifier: Modifier = Modifier,
    actionLabel: String? = null,
    isError: Boolean = true,
    onAction: () -> Unit = {},
    onDismiss: (() -> Unit)? = null,
) {
    Surface(
        color = palette.glassSurface,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(0.5.dp, if (isError) palette.red.copy(alpha = 0.45f) else palette.glassBorder),
        shadowElevation = 6.dp,
        modifier = modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = message,
                color = if (isError) palette.red else palette.label,
                fontSize = 13.sp,
                modifier = Modifier
                    .weight(1f)
                    .semantics { liveRegion = LiveRegionMode.Polite },
            )
            if (actionLabel != null) {
                Text(
                    text = actionLabel,
                    color = palette.blue,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .padding(start = 12.dp)
                        .clickable(role = Role.Button, onClick = onAction),
                )
            }
            if (onDismiss != null) {
                Text(
                    text = "Dismiss",
                    color = palette.blue,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .padding(start = 12.dp)
                        .clickable(role = Role.Button, onClick = onDismiss),
                )
            }
        }
    }
}

@Composable
private fun ConfirmDeleteDialog(
    title: String,
    message: String,
    palette: ApplePalette,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = palette.groupedCard,
        titleContentColor = palette.label,
        textContentColor = palette.secondaryLabel,
        title = { Text(text = title, fontSize = 17.sp, fontWeight = FontWeight.Bold) },
        text = { Text(text = message, fontSize = 14.sp) },
        confirmButton = {
            TextButton(onClick = onConfirm) {
                Text(text = "Delete", color = palette.red, fontWeight = FontWeight.SemiBold)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(text = "Cancel", color = palette.blue) }
        },
    )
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
                    .semantics(mergeDescendants = true) { contentDescription = connectivity.badgeLabel },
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
internal fun AppleSearchDropdownCard(
    results: List<Place>,
    searching: Boolean,
    error: String?,
    selected: Place?,
    filterInBounds: Boolean,
    palette: ApplePalette,
    onRetry: () -> Unit,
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
                    text = if (searching) "Searching…" else "Matching places (${results.size})",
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

            if (error != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = error,
                        color = palette.red,
                        fontSize = 14.sp,
                        modifier = Modifier
                            .weight(1f)
                            .semantics { liveRegion = LiveRegionMode.Polite },
                    )
                    Text(
                        text = "Retry",
                        color = palette.blue,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .padding(start = 12.dp)
                            .clickable(role = Role.Button, onClick = onRetry),
                    )
                }
            } else if (results.isEmpty() && searching) {
                LinearProgressIndicator(
                    color = palette.blue,
                    trackColor = palette.secondaryFill,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                )
            } else if (results.isEmpty()) {
                Text(
                    text = if (filterInBounds) {
                        "No matching places inside this pack's map area. Tap In Bounds to search the whole pack."
                    } else {
                        "No matching offline places in this pack."
                    },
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
                        // Packs can list the same name and coordinates twice, and a repeated key crashes.
                        key = { index, it -> "$index:${it.name}:${it.longitude}:${it.latitude}" },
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
internal fun AppleBottomGrabberBar(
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
    following: Following? = null,
    followContent: @Composable () -> Unit = {},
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
                .windowInsetsPadding(
                    WindowInsets.systemBars.union(WindowInsets.displayCutout)
                        .only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal),
                ),
        ) {
            // iOS 36dp × 5dp grabber handle pill
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(role = Role.Button, onClick = onExpandPacks)
                    .padding(top = 8.dp, bottom = 6.dp)
                    .semantics { contentDescription = "Open trip packs" },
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
                            modifier = Modifier.semantics { contentDescription = "Active waypoint ${navText.removePrefix("→ ")}" },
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

            followContent()
            // The follow panel needs the room on a small phone.
            if (following != null) return@Column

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
                        followGps && gpsFix == null -> "Waiting for a GPS fix…"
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
                            append(if (verified) " · SHA-256 verified" else " · Not verified")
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
    palette: ApplePalette,
    onDismiss: () -> Unit,
    content: @Composable () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = palette.sheetCanvas,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
    ) {
        content()
    }
}

@Composable
internal fun AppleFieldDrawerContent(
    currentTab: DrawerTab,
    onSelectTab: (DrawerTab) -> Unit,
    palette: ApplePalette,
    packs: List<InstalledPack>,
    activePackId: String?,
    busyPackId: String?,
    packChangesEnabled: Boolean,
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
    loadingTracks: Boolean,
    displayedTrackId: String?,
    isRecording: Boolean,
    activePointCount: Int,
    activeDistanceMeters: Double,
    onImportGpx: () -> Unit,
    onStartRecording: () -> Unit,
    onStopRecording: () -> Unit,
    followedTrackId: String?,
    onFollowTrack: (SavedTrack) -> Unit,
    onStopFollowing: () -> Unit,
    onToggleTrackDisplay: (SavedTrack) -> Unit,
    onShareTrack: (SavedTrack) -> Unit,
    onDeleteTrack: (String) -> Unit,
    address: String,
    onAddressChange: (String) -> Unit,
    onPasteClipboardLink: () -> Unit,
    loading: Boolean,
    cancelling: Boolean,
    downloadFailed: Boolean,
    inspecting: Boolean,
    progress: TransferProgress?,
    preview: RemotePackPreview?,
    error: String?,
    errorAction: ErrorAction?,
    onErrorAction: (ErrorAction) -> Unit,
    onDismissError: () -> Unit,
    onCancelDownload: () -> Unit,
    onInspect: () -> Unit,
    onDownload: () -> Unit,
    onDownloadRigPack: (RemoteRigPack) -> Unit,
) {
    var pendingDelete by rememberSaveable { mutableStateOf<String?>(null) }
    PendingDeleteDialog(
        pendingDelete = pendingDelete,
        packs = packs,
        activePackId = activePackId,
        waypoints = waypoints,
        savedTracks = savedTracks,
        palette = palette,
        onDeletePack = onDeletePack,
        onDeleteWaypoint = onDeleteWaypoint,
        onDeleteTrack = onDeleteTrack,
        onClose = { pendingDelete = null },
    )

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(remember(currentTab) { ScrollState(0) })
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

        // The Rig tab shows errors next to its own controls.
        if (error != null && currentTab != DrawerTab.RIG_SYNC) {
            MessageBanner(
                message = error,
                actionLabel = errorAction?.let { "Settings" },
                palette = palette,
                onAction = { errorAction?.let(onErrorAction) },
                onDismiss = onDismissError,
                modifier = Modifier.padding(horizontal = 16.dp),
            )
        }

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
                    if (packs.isEmpty()) {
                        Text(
                            text = "No trip packs installed. Tap Add Pack to download one from your rig.",
                            color = palette.secondaryLabel,
                            fontSize = 14.sp,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 16.dp),
                        )
                    }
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
                                        append(if (item.verified) "Verified" else "Damaged")
                                    },
                                    style = TextStyle(
                                        color = palette.secondaryLabel,
                                        fontSize = 12.sp,
                                        fontFeatureSettings = "tnum",
                                    ),
                                )
                                // The map hides MapLibre's own credit, so the data licence is met here.
                                if (item.manifest.displayAttribution.isNotBlank()) {
                                    Text(
                                        text = item.manifest.displayAttribution,
                                        color = palette.secondaryLabel,
                                        fontSize = 11.sp,
                                    )
                                }
                            }

                            Row(
                                horizontalArrangement = Arrangement.spacedBy(14.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.padding(start = 12.dp),
                            ) {
                                if (item.id == busyPackId) {
                                    Text(text = "Working…", color = palette.secondaryLabel, fontSize = 14.sp)
                                } else {
                                    if (!item.verified) {
                                        // Downloading the same pack replaces only its damaged files.
                                        Text(
                                            text = "Download again",
                                            color = palette.blue,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier
                                                .clickable(enabled = packChangesEnabled, role = Role.Button) {
                                                    onSelectTab(DrawerTab.RIG_SYNC)
                                                }
                                                .padding(vertical = 4.dp)
                                                .semantics { contentDescription = "Download ${item.manifest.title} again" },
                                        )
                                    } else if (!isActive) {
                                        Text(
                                            text = "Switch",
                                            color = palette.blue,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier
                                                .clickable(enabled = packChangesEnabled, role = Role.Button) { onActivatePack(item.id) }
                                                .padding(vertical = 4.dp)
                                                .semantics { contentDescription = "Switch to ${item.manifest.title}" },
                                        )
                                    }
                                    Text(
                                        text = "Delete",
                                        color = palette.red,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier
                                            .clickable(enabled = packChangesEnabled, role = Role.Button) {
                                                pendingDelete = DELETE_PACK + item.id
                                            }
                                            .padding(vertical = 4.dp)
                                            .semantics { contentDescription = "Delete ${item.manifest.title}" },
                                    )
                                }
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
                                            .padding(vertical = 4.dp)
                                            .semantics { contentDescription = "${if (isTarget) "Stop navigating to" else "Navigate to"} ${wp.name}" },
                                    )
                                    Text(
                                        text = "Delete",
                                        color = palette.red,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { pendingDelete = DELETE_WAYPOINT + wp.id }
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
                    Text(
                        text = "Import GPX",
                        color = palette.blue,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .clickable(role = Role.Button, onClick = onImportGpx)
                            .padding(end = 16.dp),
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
                            modifier = Modifier.clickable(role = Role.Button, onClick = onStopRecording),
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
                            text = if (loadingTracks) "Reading saved tracks…" else "No saved GPX tracks yet.",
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
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(if (isShown) palette.blueTint else Color.Transparent)
                                    .padding(horizontal = 16.dp, vertical = 10.dp),
                            ) {
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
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
                                        text = track.problem
                                            ?: "${track.pointCount} pts · ${formatDistance(track.distanceMeters)}",
                                        style = TextStyle(
                                            color = palette.secondaryLabel,
                                            fontSize = 12.sp,
                                            fontFeatureSettings = "tnum",
                                        ),
                                    )
                                }
                                FlowRow(horizontalArrangement = Arrangement.spacedBy(24.dp)) {
                                    val isFollowed = track.id == followedTrackId
                                    if (track.problem == null) Text(
                                        text = if (isFollowed) "Stop following" else "Follow",
                                        color = palette.blue,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { if (isFollowed) onStopFollowing() else onFollowTrack(track) }
                                            .padding(vertical = 14.dp)
                                            .semantics { contentDescription = "${if (isFollowed) "Stop following" else "Follow"} track ${track.name}" },
                                    )
                                    if (track.problem == null) Text(
                                        text = if (isShown) "Showing" else "Show",
                                        color = palette.blue,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { onToggleTrackDisplay(track) }
                                            .padding(vertical = 14.dp)
                                            .semantics { contentDescription = "${if (isShown) "Hide" else "Show"} track ${track.name}" },
                                    )
                                    Text(
                                        text = "Share",
                                        color = palette.blue,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { onShareTrack(track) }
                                            .padding(vertical = 14.dp)
                                            .semantics { contentDescription = "Share GPX track ${track.name}" },
                                    )
                                    Text(
                                        text = "Delete",
                                        color = palette.red,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { pendingDelete = DELETE_TRACK + track.id }
                                            .padding(vertical = 14.dp)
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
                    cancelling = cancelling,
                    downloadFailed = downloadFailed,
                    inspecting = inspecting,
                    progress = progress,
                    preview = preview,
                    error = error,
                    palette = palette,
                    insideGroupedSheet = true,
                    onInspect = onInspect,
                    onCancelDownload = onCancelDownload,
                    onDownload = onDownload,
                    onDownloadRigPack = onDownloadRigPack,
                )
            }
        }
    }
}

private const val DELETE_PACK = "pack:"
private const val DELETE_WAYPOINT = "waypoint:"
private const val DELETE_TRACK = "track:"

@Composable
private fun PendingDeleteDialog(
    pendingDelete: String?,
    packs: List<InstalledPack>,
    activePackId: String?,
    waypoints: List<Waypoint>,
    savedTracks: List<SavedTrack>,
    palette: ApplePalette,
    onDeletePack: (String) -> Unit,
    onDeleteWaypoint: (String) -> Unit,
    onDeleteTrack: (String) -> Unit,
    onClose: () -> Unit,
) {
    if (pendingDelete == null) return
    val id = pendingDelete.substringAfter(':')
    val pack = packs.firstOrNull { pendingDelete == DELETE_PACK + it.id }
    val waypoint = waypoints.firstOrNull { pendingDelete == DELETE_WAYPOINT + it.id }
    val track = savedTracks.firstOrNull { pendingDelete == DELETE_TRACK + it.id }
    when {
        pack != null -> ConfirmDeleteDialog(
            title = "Delete ${pack.manifest.title}?",
            message = buildString {
                append("This removes ${formatBytes(pack.diskBytes)} of offline maps. ")
                if (pack.id == activePackId) append("It is the map you are using now. ")
                append("You need the rig to download it again.")
            },
            palette = palette,
            onConfirm = {
                onClose()
                onDeletePack(id)
            },
            onDismiss = onClose,
        )
        waypoint != null -> ConfirmDeleteDialog(
            title = "Delete ${waypoint.name}?",
            message = "This waypoint and its note can't be recovered.",
            palette = palette,
            onConfirm = {
                onClose()
                onDeleteWaypoint(id)
            },
            onDismiss = onClose,
        )
        track != null -> ConfirmDeleteDialog(
            title = "Delete ${track.name}?",
            message = (if (track.problem == null) "This ${formatDistance(track.distanceMeters)} track" else "This file") +
                " can't be recovered. Share it first to keep a copy.",
            palette = palette,
            onConfirm = {
                onClose()
                onDeleteTrack(id)
            },
            onDismiss = onClose,
        )
    }
}

@Suppress("DEPRECATION")
@Composable
internal fun RigTransferInsetContent(
    address: String,
    onAddressChange: (String) -> Unit,
    onPasteClipboardLink: () -> Unit,
    loading: Boolean,
    cancelling: Boolean,
    downloadFailed: Boolean,
    inspecting: Boolean,
    progress: TransferProgress?,
    preview: RemotePackPreview?,
    error: String?,
    palette: ApplePalette,
    insideGroupedSheet: Boolean,
    onInspect: () -> Unit,
    onDownload: () -> Unit,
    onCancelDownload: () -> Unit,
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
                        text = "talus.local:8090",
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
                        text = if (downloadFailed) "Retry download" else "Download trip pack",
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
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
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
                        text = if (progress.bytes >= progress.total) {
                            "Checking the downloaded pack…"
                        } else {
                            "Staging ${progress.currentAsset} · ${formatBytes(progress.bytes)} / ${formatBytes(progress.total)}"
                        },
                        style = TextStyle(
                            color = palette.secondaryLabel,
                            fontSize = 12.sp,
                            fontFeatureSettings = "tnum",
                        ),
                    )
                }
                Text(
                    text = if (cancelling) "Stopping…" else "Stop download",
                    color = if (cancelling) palette.secondaryLabel else palette.red,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.clickable(
                        enabled = !cancelling,
                        role = Role.Button,
                        onClick = onCancelDownload,
                    ),
                )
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
                                    }
                                    .semantics { contentDescription = "Install ${rigPack.name}" },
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
                .verticalScroll(rememberScrollState())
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
                    .selectable(selected = isActive, role = Role.Tab) { onSelect(option) }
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
internal fun AppleInsetSwitchRow(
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
            // One labelled switch for TalkBack, and the whole row is tappable.
            .toggleable(value = checked, enabled = enabled, role = Role.Switch) { onToggle() }
            .heightIn(min = 68.dp)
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
            onCheckedChange = null,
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
    saving: Boolean,
    error: String?,
    onDismiss: () -> Unit,
    onSave: (name: String, category: WaypointCategory, note: String) -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = palette.sheetCanvas,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
    ) {
        AppleWaypointComposerContent(
            draft = draft,
            palette = palette,
            saving = saving,
            error = error,
            onSave = onSave,
        )
    }
}

@Suppress("DEPRECATION")
@Composable
internal fun AppleWaypointComposerContent(
    draft: WaypointDraft,
    palette: ApplePalette,
    saving: Boolean,
    error: String?,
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

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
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
                        .selectable(selected = selected, role = Role.RadioButton) { category = option }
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
                    onValueChange = { name = it.take(MAX_WAYPOINT_NAME) },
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
                    onValueChange = { note = it.take(MAX_WAYPOINT_NOTE) },
                    singleLine = false,
                    textStyle = TextStyle(color = palette.label, fontSize = 14.sp),
                    cursorBrush = SolidColor(palette.blue),
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics { contentDescription = "Waypoint note" },
                )
            }

            error?.let { message ->
                Text(
                    text = message,
                    color = palette.red,
                    fontSize = 13.sp,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }

            Button(
                onClick = { onSave(name, category, note) },
                enabled = !saving,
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
                    text = if (saving) "Saving…" else "Save Waypoint",
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                )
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

private fun MapLibreMap.moveTo(latitude: Double, longitude: Double, zoom: Double) {
    cameraPosition = CameraPosition.Builder().target(LatLng(latitude, longitude)).zoom(zoom).build()
}

@Composable
private fun FullBleedOfflineMap(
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
    GeoJsonSourceUpdates(
        view,
        WAYPOINTS_SOURCE,
        styleRevision,
        (if (showLive) waypoints else emptyList()) to activeWaypoint?.id,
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

/** [name], or the first of `name (2)`, `name (3)`… that is not in [taken]. */
internal fun unusedName(name: String, taken: Set<String>): String =
    if (name !in taken) name else generateSequence(2) { it + 1 }.map { "$name ($it)" }.first { it !in taken }

internal fun formatCompactDistance(meters: Double): String =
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
        // Talus takes GPX files too, but sharing its own track to itself only makes a copy.
        putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(context, MainActivity::class.java)))
    }
    context.startActivity(chooser)
}
