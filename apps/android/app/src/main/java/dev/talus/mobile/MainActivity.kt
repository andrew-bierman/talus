package dev.talus.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.Application
import android.content.BroadcastReceiver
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
import androidx.compose.material3.OutlinedButton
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
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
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

private data class InstrumentPalette(
    val frostedPanel: Color,
    val sheetSurface: Color,
    val secondaryFill: Color,
    val hairline: Color,
    val ink: Color,
    val mutedInk: Color,
    val accent: Color,
    val accentSoft: Color,
    val destructive: Color,
    val offlineDot: Color,
    val onlineDot: Color,
    val canvasGround: Color,
)

private val DaylightPalette = InstrumentPalette(
    frostedPanel = Color(0xF0FFFFFF),
    sheetSurface = Color(0xFFFFFFFF),
    secondaryFill = Color(0xFFF5F6F8),
    hairline = Color(0x180F172A),
    ink = Color(0xFF0F172A),
    mutedInk = Color(0xFF64748B),
    accent = Color(0xFF2563EB),
    accentSoft = Color(0x162563EB),
    destructive = Color(0xFFDC2626),
    offlineDot = Color(0xFFD97706),
    onlineDot = Color(0xFF16A34A),
    canvasGround = Color(0xFFF4F5F7),
)

private val NightCabinPalette = InstrumentPalette(
    frostedPanel = Color(0xEA111419),
    sheetSurface = Color(0xFF0B0D10),
    secondaryFill = Color(0xFF161A21),
    hairline = Color(0x18FFFFFF),
    ink = Color(0xFFF1F5F9),
    mutedInk = Color(0xFF8B949E),
    accent = Color(0xFF60A5FA),
    accentSoft = Color(0x243B82F6),
    destructive = Color(0xFFEF4444),
    offlineDot = Color(0xFFF59E0B),
    onlineDot = Color(0xFF22C55E),
    canvasGround = Color(0xFF0B0D10),
)

private val DaylightColorScheme = lightColorScheme(
    primary = Color(0xFF2563EB),
    onPrimary = Color(0xFFFFFFFF),
    secondary = Color(0xFF475569),
    onSecondary = Color(0xFFFFFFFF),
    surface = Color(0xFFFFFFFF),
    background = Color(0xFFF4F5F7),
    onBackground = Color(0xFF0F172A),
    onSurface = Color(0xFF0F172A),
    surfaceVariant = Color(0xFFE2E8F0),
    onSurfaceVariant = Color(0xFF64748B),
    error = Color(0xFFDC2626),
)

private val NightCabinColorScheme = darkColorScheme(
    primary = Color(0xFF60A5FA),
    onPrimary = Color(0xFF08111F),
    secondary = Color(0xFF94A3B8),
    onSecondary = Color(0xFF0B0D10),
    surface = Color(0xFF0F1217),
    background = Color(0xFF0B0D10),
    onBackground = Color(0xFFF1F5F9),
    onSurface = Color(0xFFF1F5F9),
    surfaceVariant = Color(0xFF1E242E),
    onSurfaceVariant = Color(0xFF8B949E),
    error = Color(0xFFEF4444),
)

private enum class DrawerTab(val title: String) {
    PACKS("Packs"),
    TRACKS("Tracks"),
    RIG_SYNC("Rig sync"),
}

class MainActivity : ComponentActivity() {
    private val incomingManifestUrl = MutableStateFlow("")

    override fun onCreate(savedInstanceState: Bundle?) {
        applyEdgeToEdge(MapTheme.DAYLIGHT)
        super.onCreate(savedInstanceState)
        MapLibre.getInstance(applicationContext)
        incomingManifestUrl.value = intent?.getStringExtra("manifest_url").orEmpty()
        setContent {
            val model: TalusViewModel = viewModel()
            val state by model.state.collectAsStateWithLifecycle()
            val manifestOverride by incomingManifestUrl.collectAsStateWithLifecycle()
            val theme = state.layerSettings.theme

            LaunchedEffect(theme) {
                applyEdgeToEdge(theme)
            }

            MaterialTheme(
                colorScheme = if (theme == MapTheme.NIGHT_CABIN) NightCabinColorScheme else DaylightColorScheme,
            ) {
                TalusCockpitScreen(
                    manifestOverride = manifestOverride,
                    onConsumeManifestOverride = { incomingManifestUrl.value = "" },
                    model = model,
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val extra = intent.getStringExtra("manifest_url").orEmpty()
        if (extra.isNotBlank()) {
            incomingManifestUrl.value = extra
        }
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

    val shortStatus: String
        get() = when {
            airplaneMode -> "Airplane"
            !hasNetwork -> "Offline"
            else -> "Online"
        }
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
                    StartupSnapshot(activePack, isVerified, installedList, savedList, restoredTrack)
                }
                current.update {
                    it.copy(
                        pack = snapshot.active,
                        packVerified = snapshot.verified,
                        installedPacks = snapshot.allPacks,
                        savedTracks = snapshot.tracks,
                        displayedTrack = snapshot.initialTrack,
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
    )

    fun dismissError() = current.update { it.copy(error = null) }

    fun inspect(address: String) {
        if (current.value.loading || current.value.inspecting) return
        current.update { it.copy(inspecting = true, error = null) }
        viewModelScope.launch {
            attempt {
                val preview = packs.inspect(address)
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
                installed = packs.fetch(address) { progress ->
                    current.update { it.copy(progress = progress) }
                }
                allPacks = withContext(Dispatchers.IO) { packs.listInstalled() }
            }
            val activated = installed
            if (activated != null) {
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

    private suspend fun attempt(block: suspend () -> Unit) {
        try {
            block()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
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
    model: TalusViewModel = viewModel(),
) {
    val context = LocalContext.current
    val state by model.state.collectAsStateWithLifecycle()
    val connectivity by rememberConnectivityState()
    val focusManager = LocalFocusManager.current
    val night = state.layerSettings.theme == MapTheme.NIGHT_CABIN
    val palette = if (night) NightCabinPalette else DaylightPalette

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
    var overviewTrigger by remember { mutableIntStateOf(0) }
    var wasLoading by remember { mutableStateOf(false) }

    LaunchedEffect(manifestOverride) {
        if (manifestOverride.isNotBlank()) {
            address = manifestOverride
            if (state.pack != null) {
                activeDrawerTab = DrawerTab.RIG_SYNC
            }
            onConsumeManifestOverride()
        }
    }

    LaunchedEffect(state.loading, state.pack?.id) {
        if (wasLoading && !state.loading && state.pack != null) {
            activeDrawerTab = null
        }
        wasLoading = state.loading
    }

    if (showLayersSheet) {
        LayersBottomSheet(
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

    activeDrawerTab?.let { tab ->
        FieldDrawerBottomSheet(
            currentTab = tab,
            onSelectTab = { activeDrawerTab = it },
            onDismiss = { activeDrawerTab = null },
            palette = palette,
            packs = state.installedPacks,
            activePackId = state.pack?.id,
            onActivatePack = { id ->
                model.activatePack(id)
            },
            onDeletePack = model::deletePack,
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
            onDeleteTrack = model::deleteSavedTrack,
            address = address,
            onAddressChange = { address = it },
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
            .background(palette.canvasGround),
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
                overviewTrigger = overviewTrigger,
            )
        } else {
            EmptyCartographicBackdrop(palette = palette)
        }

        // Floating Top Omnibox + Search Overlay
        Column(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .statusBarsPadding()
                .padding(start = 12.dp, end = 12.dp, top = 8.dp)
                .fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            TopFloatingOmnibox(
                pack = activePack,
                packCount = state.installedPacks.size,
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
                onOpenPacks = { activeDrawerTab = DrawerTab.PACKS },
                onOpenRigSync = { activeDrawerTab = DrawerTab.RIG_SYNC },
            )

            state.error?.takeIf { activePack != null && activeDrawerTab == null }?.let { message ->
                Surface(
                    color = palette.frostedPanel,
                    shape = RoundedCornerShape(8.dp),
                    border = BorderStroke(1.dp, palette.destructive.copy(alpha = 0.45f)),
                    shadowElevation = 3.dp,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = message,
                            color = palette.destructive,
                            fontSize = 12.sp,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = "Dismiss",
                            color = palette.mutedInk,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier
                                .padding(start = 10.dp)
                                .clickable(onClick = model::dismissError),
                        )
                    }
                }
            }

            if (activePack != null && showSearchOverlay && state.searched) {
                SearchResultsOverlay(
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
                    onClose = { showSearchOverlay = false },
                )
            }
        }

        // Onboarding Rig Connection Panel when no local pack is installed yet
        if (activePack == null && activeDrawerTab == null) {
            Surface(
                color = palette.frostedPanel,
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(1.dp, palette.hairline),
                shadowElevation = 6.dp,
                modifier = Modifier
                    .align(Alignment.Center)
                    .padding(horizontal = 16.dp)
                    .fillMaxWidth(),
            ) {
                RigTransferContent(
                    address = address,
                    onAddressChange = { address = it },
                    loading = state.loading,
                    inspecting = state.inspecting,
                    progress = state.progress,
                    preview = state.preview,
                    error = state.error,
                    palette = palette,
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

        // Floating Right-Side Precision Tool Rail
        if (activePack != null) {
            RightPrecisionToolRail(
                night = night,
                followGps = state.followGps,
                isRecording = state.isRecordingTrack,
                activePointCount = state.activeTrackPoints.size,
                activeDistanceMeters = state.activeTrackDistanceMeters,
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
                    .padding(end = 12.dp),
            )

            // Floating Bottom Telemetry Bar
            BottomTelemetryBar(
                pack = activePack,
                verified = state.packVerified,
                gpsFix = state.gpsFix,
                followGps = state.followGps,
                selected = state.selected,
                displayedTrack = state.displayedTrack,
                savedTrackCount = state.savedTracks.size,
                palette = palette,
                onResetOverview = {
                    model.select(null)
                    model.setFollowGps(false)
                    overviewTrigger++
                },
                onOpenTracks = { activeDrawerTab = DrawerTab.TRACKS },
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(start = 12.dp, end = 12.dp, bottom = 10.dp),
            )
        }
    }
}

@Composable
private fun EmptyCartographicBackdrop(palette: InstrumentPalette) {
    Canvas(modifier = Modifier.fillMaxSize()) {
        val step = 36.dp.toPx()
        var x = 0f
        while (x <= size.width) {
            drawLine(
                color = palette.hairline,
                start = Offset(x, 0f),
                end = Offset(x, size.height),
                strokeWidth = 1f,
            )
            x += step
        }
        var y = 0f
        while (y <= size.height) {
            drawLine(
                color = palette.hairline,
                start = Offset(0f, y),
                end = Offset(size.width, y),
                strokeWidth = 1f,
            )
            y += step
        }
    }
}

@Composable
private fun TopFloatingOmnibox(
    pack: InstalledPack?,
    packCount: Int,
    connectivity: ConnectivityState,
    query: String,
    palette: InstrumentPalette,
    onQueryChange: (String) -> Unit,
    onSearch: () -> Unit,
    onClearSearch: () -> Unit,
    onOpenPacks: () -> Unit,
    onOpenRigSync: () -> Unit,
) {
    Surface(
        color = palette.frostedPanel,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, palette.hairline),
        shadowElevation = 4.dp,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(44.dp)
                    .padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                SearchMagnifierIcon(color = palette.mutedInk)

                Box(
                    modifier = Modifier.weight(1f),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    if (query.isEmpty()) {
                        Text(
                            text = if (pack != null) "Find a place…" else "Talus field cartography",
                            color = palette.mutedInk,
                            fontSize = 14.sp,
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
                                color = palette.ink,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Normal,
                            ),
                            cursorBrush = SolidColor(palette.accent),
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                            keyboardActions = KeyboardActions(onSearch = { onSearch() }),
                            modifier = Modifier
                                .fillMaxWidth()
                                .semantics { contentDescription = "Find a place" },
                        )
                    }
                }

                if (pack != null && query.isNotBlank()) {
                    Text(
                        text = "Clear",
                        color = palette.mutedInk,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier
                            .clickable(role = Role.Button, onClick = onClearSearch)
                            .padding(horizontal = 4.dp, vertical = 4.dp),
                    )
                    Text(
                        text = "Search",
                        color = palette.accent,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .clickable(role = Role.Button, onClick = onSearch)
                            .padding(horizontal = 4.dp, vertical = 4.dp),
                    )
                }

                Box(
                    modifier = Modifier
                        .width(1.dp)
                        .height(16.dp)
                        .background(palette.hairline),
                )

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    modifier = Modifier.semantics { contentDescription = connectivity.badgeLabel },
                ) {
                    Box(
                        modifier = Modifier
                            .size(6.dp)
                            .clip(CircleShape)
                            .background(if (connectivity.isOffline) palette.offlineDot else palette.onlineDot),
                    )
                    Text(
                        text = connectivity.shortStatus,
                        color = palette.mutedInk,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }

            if (pack != null) {
                HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 7.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        modifier = Modifier.weight(1f),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = pack.manifest.title,
                            color = palette.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        Text(
                            text = " · ${pack.manifest.placeCount} places",
                            style = TextStyle(
                                color = palette.mutedInk,
                                fontSize = 12.sp,
                                fontFeatureSettings = "tnum",
                            ),
                            maxLines = 1,
                        )
                    }

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(start = 10.dp),
                    ) {
                        Text(
                            text = "Packs ($packCount)",
                            style = TextStyle(
                                color = palette.accent,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                fontFeatureSettings = "tnum",
                            ),
                            modifier = Modifier
                                .clickable(role = Role.Button, onClick = onOpenPacks)
                                .padding(vertical = 2.dp),
                        )
                        Text(
                            text = "Rig sync",
                            color = palette.mutedInk,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier
                                .clickable(role = Role.Button, onClick = onOpenRigSync)
                                .padding(vertical = 2.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SearchResultsOverlay(
    results: List<Place>,
    selected: Place?,
    filterInBounds: Boolean,
    palette: InstrumentPalette,
    onToggleBounds: () -> Unit,
    onSelectPlace: (Place) -> Unit,
    onClose: () -> Unit,
) {
    Surface(
        color = palette.frostedPanel,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, palette.hairline),
        shadowElevation = 6.dp,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Matching places (${results.size})",
                    style = TextStyle(
                        color = palette.ink,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        fontFeatureSettings = "tnum",
                    ),
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (filterInBounds) "In pack bounds ✓" else "All indexed",
                        color = if (filterInBounds) palette.accent else palette.mutedInk,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.clickable(role = Role.Button, onClick = onToggleBounds),
                    )
                    Text(
                        text = "Close",
                        color = palette.mutedInk,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.clickable(role = Role.Button, onClick = onClose),
                    )
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

            if (results.isEmpty()) {
                Text(
                    text = "No matching offline places in this pack.",
                    color = palette.mutedInk,
                    fontSize = 13.sp,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 12.dp),
                )
            } else {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 216.dp),
                ) {
                    itemsIndexed(
                        items = results,
                        key = { _, it -> "${it.name}:${it.longitude}:${it.latitude}" },
                    ) { index, place ->
                        if (index > 0) {
                            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
                        }
                        val isSelected = selected == place
                        val category = place.category.replace('_', ' ').ifBlank { "place" }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(if (isSelected) palette.accentSoft else Color.Transparent)
                                .clickable { onSelectPlace(place) }
                                .padding(horizontal = 12.dp, vertical = 9.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = place.name,
                                    color = palette.ink,
                                    fontSize = 14.sp,
                                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = category,
                                    color = palette.mutedInk,
                                    fontSize = 12.sp,
                                    maxLines = 1,
                                )
                            }
                            Text(
                                text = formatCoordinate(place.latitude, place.longitude),
                                style = TextStyle(
                                    color = palette.mutedInk,
                                    fontSize = 12.sp,
                                    fontFeatureSettings = "tnum",
                                ),
                                modifier = Modifier.padding(start = 8.dp),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RightPrecisionToolRail(
    night: Boolean,
    followGps: Boolean,
    isRecording: Boolean,
    activePointCount: Int,
    activeDistanceMeters: Double,
    palette: InstrumentPalette,
    onOpenLayers: () -> Unit,
    onToggleTheme: () -> Unit,
    onToggleFollow: () -> Unit,
    onStartRecording: () -> Unit,
    onStopAndSaveRecording: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.End,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Surface(
            color = palette.frostedPanel,
            shape = RoundedCornerShape(8.dp),
            border = BorderStroke(1.dp, palette.hairline),
            shadowElevation = 4.dp,
            modifier = Modifier.width(42.dp),
        ) {
            Column(modifier = Modifier.width(42.dp)) {
                ToolRailButton(
                    description = "Layers",
                    active = false,
                    palette = palette,
                    onClick = onOpenLayers,
                ) {
                    LayersVectorIcon(color = palette.ink)
                }
                HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
                ToolRailButton(
                    description = if (night) "Daylight" else "Night Cabin",
                    active = night,
                    palette = palette,
                    onClick = onToggleTheme,
                ) {
                    ThemeVectorIcon(
                        night = night,
                        color = if (night) palette.accent else palette.ink,
                    )
                }
                HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
                ToolRailButton(
                    description = if (followGps) "Following GPS" else "Follow GPS",
                    active = followGps,
                    palette = palette,
                    onClick = onToggleFollow,
                ) {
                    CrosshairVectorIcon(
                        color = if (followGps) palette.accent else palette.ink,
                    )
                }
            }
        }

        if (!isRecording) {
            Surface(
                onClick = onStartRecording,
                color = palette.frostedPanel,
                shape = RoundedCornerShape(8.dp),
                border = BorderStroke(1.dp, palette.hairline),
                shadowElevation = 4.dp,
                modifier = Modifier
                    .size(42.dp)
                    .semantics {
                        contentDescription = "Record track"
                        role = Role.Button
                    },
            ) {
                Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
                    Canvas(modifier = Modifier.size(18.dp)) {
                        drawCircle(
                            color = palette.mutedInk.copy(alpha = 0.45f),
                            radius = size.minDimension / 2f,
                            style = Stroke(width = 1.4.dp.toPx()),
                        )
                        drawCircle(
                            color = palette.destructive,
                            radius = 4.5.dp.toPx(),
                        )
                    }
                }
            }
        } else {
            Surface(
                onClick = onStopAndSaveRecording,
                enabled = activePointCount > 0,
                color = Color(0xFFDC2626),
                shape = RoundedCornerShape(8.dp),
                shadowElevation = 5.dp,
                modifier = Modifier
                    .height(40.dp)
                    .semantics {
                        contentDescription = "Stop & save GPX"
                        role = Role.Button
                    },
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .background(Color.White, RoundedCornerShape(1.5.dp)),
                    )
                    Text(
                        text = "REC · $activePointCount pts · ${formatCompactDistance(activeDistanceMeters)}",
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
    }
}

@Composable
private fun ToolRailButton(
    description: String,
    active: Boolean,
    palette: InstrumentPalette,
    onClick: () -> Unit,
    icon: @Composable () -> Unit,
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(42.dp)
            .background(if (active) palette.accentSoft else Color.Transparent)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description },
    ) {
        icon()
    }
}

@Composable
private fun BottomTelemetryBar(
    pack: InstalledPack,
    verified: Boolean,
    gpsFix: GpsFix?,
    followGps: Boolean,
    selected: Place?,
    displayedTrack: SavedTrack?,
    savedTrackCount: Int,
    palette: InstrumentPalette,
    onResetOverview: () -> Unit,
    onOpenTracks: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        color = palette.frostedPanel,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, palette.hairline),
        shadowElevation = 4.dp,
        modifier = modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 9.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (gpsFix != null) {
                        Box(
                            modifier = Modifier
                                .size(7.dp)
                                .clip(CircleShape)
                                .background(palette.accent),
                        )
                    }
                    val primaryReadout = when {
                        gpsFix != null -> buildString {
                            append(formatCoordinate(gpsFix.latitude, gpsFix.longitude))
                            gpsFix.elevationMeters?.let {
                                append(String.format(Locale.US, " · %,.0f m", it))
                            }
                        }
                        selected != null ->
                            "${selected.name} · ${formatCoordinate(selected.latitude, selected.longitude)}"
                        else ->
                            pack.manifest.bounds.formatSummary()
                    }
                    Text(
                        text = primaryReadout,
                        style = TextStyle(
                            color = palette.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            fontFeatureSettings = "tnum",
                        ),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                val secondaryParts = buildList {
                    if (displayedTrack != null) {
                        add("GPX: ${displayedTrack.name} · ${displayedTrack.pointCount} pts · ${formatCompactDistance(displayedTrack.distanceMeters)}")
                    } else if (selected != null && gpsFix != null) {
                        add("Pin: ${selected.name} · ${formatCoordinate(selected.latitude, selected.longitude)}")
                    }
                    if (isEmpty()) {
                        add(formatBytes(pack.diskBytes))
                        if (verified) add("SHA-256 verified")
                        add("Offline PMTiles")
                    }
                }
                Text(
                    text = secondaryParts.joinToString(" · "),
                    style = TextStyle(
                        color = palette.mutedInk,
                        fontSize = 12.sp,
                        fontFeatureSettings = "tnum",
                    ),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(start = 10.dp),
            ) {
                if (selected != null || followGps || displayedTrack != null) {
                    Text(
                        text = "Overview",
                        color = palette.mutedInk,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier
                            .clickable(role = Role.Button, onClick = onResetOverview)
                            .padding(vertical = 3.dp),
                    )
                }
                Text(
                    text = "Tracks ($savedTrackCount)",
                    style = TextStyle(
                        color = palette.accent,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        fontFeatureSettings = "tnum",
                    ),
                    modifier = Modifier
                        .clickable(role = Role.Button, onClick = onOpenTracks)
                        .padding(vertical = 3.dp),
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FieldDrawerBottomSheet(
    currentTab: DrawerTab,
    onSelectTab: (DrawerTab) -> Unit,
    onDismiss: () -> Unit,
    palette: InstrumentPalette,
    packs: List<InstalledPack>,
    activePackId: String?,
    onActivatePack: (String) -> Unit,
    onDeletePack: (String) -> Unit,
    savedTracks: List<SavedTrack>,
    displayedTrackId: String?,
    isRecording: Boolean,
    activePointCount: Int,
    activeDistanceMeters: Double,
    onStartRecording: () -> Unit,
    onStopRecording: () -> Unit,
    onToggleTrackDisplay: (SavedTrack) -> Unit,
    onDeleteTrack: (String) -> Unit,
    address: String,
    onAddressChange: (String) -> Unit,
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
        containerColor = palette.sheetSurface,
        shape = RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 24.dp),
        ) {
            // Clean underline tab bar (zero pill chips)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 18.dp),
                horizontalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                for (tab in DrawerTab.entries) {
                    val isSelected = currentTab == tab
                    val label = when (tab) {
                        DrawerTab.PACKS -> "Packs (${packs.size})"
                        DrawerTab.TRACKS -> "Tracks (${savedTracks.size})"
                        DrawerTab.RIG_SYNC -> "Rig sync"
                    }
                    Column(
                        modifier = Modifier
                            .clickable(role = Role.Tab) { onSelectTab(tab) }
                            .padding(vertical = 8.dp),
                    ) {
                        Text(
                            text = label,
                            style = TextStyle(
                                color = if (isSelected) palette.ink else palette.mutedInk,
                                fontSize = 14.sp,
                                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                                fontFeatureSettings = "tnum",
                            ),
                        )
                        Spacer(modifier = Modifier.height(6.dp))
                        Box(
                            modifier = Modifier
                                .height(2.dp)
                                .width(58.dp)
                                .background(if (isSelected) palette.accent else Color.Transparent),
                        )
                    }
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

            when (currentTab) {
                DrawerTab.PACKS -> {
                    val totalDisk = packs.sumOf { it.diskBytes }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 18.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "Installed trip packs (${packs.size}) · ${formatBytes(totalDisk)}",
                            style = TextStyle(
                                color = palette.mutedInk,
                                fontSize = 13.sp,
                                fontFeatureSettings = "tnum",
                            ),
                        )
                        Text(
                            text = "+ Add pack",
                            color = palette.accent,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.clickable(role = Role.Button) {
                                onSelectTab(DrawerTab.RIG_SYNC)
                            },
                        )
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

                    for ((index, item) in packs.withIndex()) {
                        if (index > 0) {
                            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
                        }
                        val isActive = item.id == activePackId
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(if (isActive) palette.accentSoft else Color.Transparent)
                                .padding(horizontal = 18.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(
                                modifier = Modifier.weight(1f),
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                Text(
                                    text = item.manifest.title + if (isActive) " · Active" else "",
                                    color = palette.ink,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = buildString {
                                        append(formatBytes(item.diskBytes))
                                        append(" · ${item.manifest.placeCount} places · ")
                                        append(if (item.verified) "SHA-256 verified" else "Unverified")
                                    },
                                    style = TextStyle(
                                        color = palette.mutedInk,
                                        fontSize = 12.sp,
                                        fontFeatureSettings = "tnum",
                                    ),
                                )
                                Text(
                                    text = item.manifest.bounds.formatSummary(),
                                    style = TextStyle(
                                        color = palette.mutedInk,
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
                                        color = palette.accent,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { onActivatePack(item.id) }
                                            .padding(vertical = 4.dp),
                                    )
                                }
                                Text(
                                    text = "Delete",
                                    color = palette.destructive,
                                    fontSize = 13.sp,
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

                DrawerTab.TRACKS -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 18.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = if (isRecording) {
                                "Recording · $activePointCount pts · ${formatDistance(activeDistanceMeters)}"
                            } else {
                                "Offline GPX 1.1 breadcrumb tracks"
                            },
                            style = TextStyle(
                                color = if (isRecording) palette.destructive else palette.mutedInk,
                                fontSize = 13.sp,
                                fontWeight = if (isRecording) FontWeight.SemiBold else FontWeight.Normal,
                                fontFeatureSettings = "tnum",
                            ),
                            modifier = Modifier.weight(1f),
                        )
                        if (!isRecording) {
                            Text(
                                text = "+ Record track",
                                color = palette.accent,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.clickable(role = Role.Button, onClick = onStartRecording),
                            )
                        } else {
                            Text(
                                text = "Stop & save GPX",
                                color = palette.destructive,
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
                    HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

                    if (savedTracks.isEmpty()) {
                        Text(
                            text = "No saved GPX tracks on device yet.",
                            color = palette.mutedInk,
                            fontSize = 13.sp,
                            modifier = Modifier.padding(horizontal = 18.dp, vertical = 16.dp),
                        )
                    } else {
                        for ((index, track) in savedTracks.withIndex()) {
                            if (index > 0) {
                                HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
                            }
                            val isShown = track.id == displayedTrackId
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(if (isShown) palette.accentSoft else Color.Transparent)
                                    .padding(horizontal = 18.dp, vertical = 12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(2.dp),
                                ) {
                                    Text(
                                        text = track.name,
                                        color = palette.ink,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = "${track.pointCount} pts · ${formatDistance(track.distanceMeters)} · GPX 1.1",
                                        style = TextStyle(
                                            color = palette.mutedInk,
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
                                    Text(
                                        text = if (isShown) "Showing" else "Show",
                                        color = palette.accent,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { onToggleTrackDisplay(track) }
                                            .padding(vertical = 4.dp),
                                    )
                                    Text(
                                        text = "Delete",
                                        color = palette.destructive,
                                        fontSize = 13.sp,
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

                DrawerTab.RIG_SYNC -> {
                    RigTransferContent(
                        address = address,
                        onAddressChange = onAddressChange,
                        loading = loading,
                        inspecting = inspecting,
                        progress = progress,
                        preview = preview,
                        error = error,
                        palette = palette,
                        onInspect = onInspect,
                        onDownload = onDownload,
                        onDownloadRigPack = onDownloadRigPack,
                    )
                }
            }
        }
    }
}

@Composable
private fun RigTransferContent(
    address: String,
    onAddressChange: (String) -> Unit,
    loading: Boolean,
    inspecting: Boolean,
    progress: TransferProgress?,
    preview: RemotePackPreview?,
    error: String?,
    palette: InstrumentPalette,
    onInspect: () -> Unit,
    onDownload: () -> Unit,
    onDownloadRigPack: (RemoteRigPack) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 18.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            text = "Connect to Talus rig",
            color = palette.ink,
            fontSize = 15.sp,
            fontWeight = FontWeight.SemiBold,
        )

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .background(palette.secondaryFill, RoundedCornerShape(6.dp))
                .border(1.dp, palette.hairline, RoundedCornerShape(6.dp))
                .padding(horizontal = 12.dp, vertical = 10.dp),
        ) {
            if (address.isEmpty()) {
                Text(
                    text = "http://10.0.2.2:8090/trip-pack/manifest.json",
                    color = palette.mutedInk,
                    fontSize = 13.sp,
                )
            }
            BasicTextField(
                value = address,
                onValueChange = onAddressChange,
                singleLine = true,
                textStyle = TextStyle(
                    color = palette.ink,
                    fontSize = 13.sp,
                ),
                cursorBrush = SolidColor(palette.accent),
                keyboardOptions = KeyboardOptions(
                    keyboardType = KeyboardType.Uri,
                    imeAction = ImeAction.Done,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .semantics { contentDescription = "Trip pack manifest or rig URL" },
            )
        }

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(
                onClick = onInspect,
                enabled = address.isNotBlank() && !loading && !inspecting,
                shape = RoundedCornerShape(6.dp),
                border = BorderStroke(1.dp, palette.hairline),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
            ) {
                Text(
                    text = if (inspecting) "Inspecting…" else "Inspect pack",
                    color = palette.ink,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
            Button(
                onClick = onDownload,
                enabled = address.isNotBlank() && !loading,
                shape = RoundedCornerShape(6.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = palette.accent,
                    contentColor = Color.White,
                ),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
            ) {
                Text(
                    text = "Download trip pack",
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }

        error?.let { msg ->
            Text(
                text = msg,
                color = palette.destructive,
                fontSize = 12.sp,
            )
        }

        if (loading) {
            if (progress == null || progress.total <= 0L) {
                LinearProgressIndicator(
                    color = palette.accent,
                    trackColor = palette.secondaryFill,
                    modifier = Modifier.fillMaxWidth(),
                )
                Text(
                    text = "Fetching manifest and staging transfer…",
                    color = palette.mutedInk,
                    fontSize = 12.sp,
                )
            } else {
                LinearProgressIndicator(
                    progress = { (progress.bytes.toDouble() / progress.total).toFloat().coerceIn(0f, 1f) },
                    color = palette.accent,
                    trackColor = palette.secondaryFill,
                    modifier = Modifier.fillMaxWidth(),
                )
                Text(
                    text = "Staging ${progress.currentAsset} · ${formatBytes(progress.bytes)} / ${formatBytes(progress.total)} · SHA-256 verified on completion",
                    style = TextStyle(
                        color = palette.mutedInk,
                        fontSize = 12.sp,
                        fontFeatureSettings = "tnum",
                    ),
                )
            }
        }

        preview?.let { info ->
            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
            val m = info.manifest
            val healthText = when (info.rigReady) {
                true -> " · Rig healthy"
                false -> " · Rig degraded"
                null -> ""
            }
            Text(
                text = "Rig manifest preview$healthText — ${m.title}",
                color = palette.ink,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = "${formatBytes(m.totalBytes)} · ${m.placeCount} places · ${m.bounds.formatSummary()}",
                style = TextStyle(
                    color = palette.mutedInk,
                    fontSize = 12.sp,
                    fontFeatureSettings = "tnum",
                ),
            )
            val rights = listOf(m.displayLicense, m.displayAttribution)
                .filter { it.isNotBlank() }
                .joinToString(" · ")
            if (rights.isNotBlank()) {
                Text(
                    text = rights,
                    color = palette.mutedInk,
                    fontSize = 11.sp,
                )
            }

            if (info.availableRigPacks.isNotEmpty()) {
                HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
                Text(
                    text = "Rig multi-pack catalog (${info.availableRigPacks.size})",
                    style = TextStyle(
                        color = palette.ink,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        fontFeatureSettings = "tnum",
                    ),
                )
                for (rigPack in info.availableRigPacks) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "${rigPack.name} · ${formatBytes(rigPack.bytes)} · ${rigPack.placeCount} places",
                            style = TextStyle(
                                color = palette.mutedInk,
                                fontSize = 12.sp,
                                fontFeatureSettings = "tnum",
                            ),
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = "Install",
                            color = palette.accent,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .padding(start = 10.dp)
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LayersBottomSheet(
    settings: MapLayerSettings,
    availableOverlays: List<LocalOverlayLayer>,
    palette: InstrumentPalette,
    onDismiss: () -> Unit,
    onSelectTheme: (MapTheme) -> Unit,
    onToggleBasemap: () -> Unit,
    onToggleGpsAndTracks: () -> Unit,
    onToggleOverlay: (OverlayRole) -> Unit,
) {
    val installedByRole = remember(availableOverlays) { availableOverlays.associateBy { it.role } }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = palette.sheetSurface,
        shape = RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 24.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 18.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Map layers & cockpit theme",
                    color = palette.ink,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                )

                // Clean architectural 2-segment control (tight 6dp radius, zero pill bubbles)
                Row(
                    modifier = Modifier
                        .background(palette.secondaryFill, RoundedCornerShape(6.dp))
                        .border(1.dp, palette.hairline, RoundedCornerShape(6.dp))
                        .padding(2.dp),
                ) {
                    for (theme in MapTheme.entries) {
                        val active = settings.theme == theme
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(4.dp))
                                .background(if (active) palette.sheetSurface else Color.Transparent)
                                .clickable(role = Role.RadioButton) { onSelectTheme(theme) }
                                .padding(horizontal = 10.dp, vertical = 5.dp),
                        ) {
                            Text(
                                text = theme.label,
                                color = if (active) palette.ink else palette.mutedInk,
                                fontSize = 12.sp,
                                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                            )
                        }
                    }
                }
            }

            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

            LayerToggleFlatRow(
                title = "Offline vector basemap",
                subtitle = "Earth · Water · Landcover · Roads · Buildings · POIs",
                checked = settings.showBasemap,
                enabled = true,
                palette = palette,
                onToggle = onToggleBasemap,
            )
            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

            LayerToggleFlatRow(
                title = "GPS position & GPX tracks",
                subtitle = "Live blue-dot location marker and breadcrumb polylines",
                checked = settings.showGpsAndTracks,
                enabled = true,
                palette = palette,
                onToggle = onToggleGpsAndTracks,
            )
            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

            Text(
                text = "Regional overlays",
                color = palette.ink,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.padding(horizontal = 18.dp, vertical = 10.dp),
            )
            HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

            for ((index, role) in OverlayRole.entries.withIndex()) {
                if (index > 0) {
                    HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
                }
                val localLayer = installedByRole[role]
                val subtitle = if (localLayer != null) {
                    "${localLayer.file.name} · ${formatBytes(localLayer.file.length())}"
                } else {
                    "Not bundled in active pack"
                }
                LayerToggleFlatRow(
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

@Composable
private fun LayerToggleFlatRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    enabled: Boolean,
    palette: InstrumentPalette,
    onToggle: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 18.dp, vertical = 9.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                color = if (enabled) palette.ink else palette.mutedInk,
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
            )
            Text(
                text = subtitle,
                color = palette.mutedInk,
                fontSize = 12.sp,
            )
        }
        Switch(
            checked = checked,
            onCheckedChange = { onToggle() },
            enabled = enabled,
            colors = SwitchDefaults.colors(
                checkedThumbColor = Color.White,
                checkedTrackColor = palette.accent,
            ),
        )
    }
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
    overviewTrigger: Int,
) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val mapFile = remember(pack.directory) { File(pack.directory, MAP_FILE) }

    val view = remember {
        MapView(context).apply {
            onCreate(null)
            getMapAsync { map ->
                map.uiSettings.isAttributionEnabled = false
                map.uiSettings.isLogoEnabled = false
                map.uiSettings.isCompassEnabled = false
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

    // Apply or rebuild MapLibre style when active pack or layer/theme settings change.
    LaunchedEffect(view, pack.id, layerSettings) {
        val styleJson = mapStyle(
            file = mapFile,
            settings = layerSettings,
            overlays = pack.overlays,
            selectedPlace = selected,
            gpsFix = gpsFix,
            activeTrackPoints = activeTrackPoints,
            savedTrackPoints = displayedTrack?.points.orEmpty(),
        )
        view.getMapAsync { map ->
            map.setStyle(Style.Builder().fromJson(styleJson))
        }
    }

    // Recenter camera onto the active pack's bounds whenever the active pack switches.
    LaunchedEffect(view, pack.id) {
        view.getMapAsync { map ->
            val bounds = pack.manifest.bounds
            val trackMid = displayedTrack?.points?.takeIf { it.isNotEmpty() }
                ?.let { pts -> pts[pts.size / 2] }
                ?.takeIf { bounds.contains(it.longitude, it.latitude) }
            if (trackMid != null && selected == null && !followGps) {
                map.cameraPosition = CameraPosition.Builder()
                    .target(LatLng(trackMid.latitude, trackMid.longitude))
                    .zoom(13.4)
                    .build()
            } else {
                map.cameraPosition = CameraPosition.Builder()
                    .target(LatLng(bounds.centerLatitude, bounds.centerLongitude))
                    .zoom(11.0)
                    .build()
            }
        }
    }

    // Fast in-place GeoJSON updates for selected place, GPS blue dot, and breadcrumb trails.
    LaunchedEffect(
        view,
        selected,
        gpsFix,
        activeTrackPoints,
        displayedTrack?.id,
        layerSettings.showGpsAndTracks,
    ) {
        val placeJson = selectedPlaceGeoJson(selected)
        val gpsJson = gpsLocationGeoJson(if (layerSettings.showGpsAndTracks) gpsFix else null)
        val activeJson = trackGeoJson(if (layerSettings.showGpsAndTracks) activeTrackPoints else emptyList())
        val savedJson = trackGeoJson(
            if (layerSettings.showGpsAndTracks) displayedTrack?.points.orEmpty() else emptyList(),
        )
        view.getMapAsync { map ->
            val updateSources: (Style) -> Unit = { style ->
                style.getSourceAs<GeoJsonSource>(SELECTED_PLACE_SOURCE)?.setGeoJson(placeJson)
                style.getSourceAs<GeoJsonSource>(GPS_LOCATION_SOURCE)?.setGeoJson(gpsJson)
                style.getSourceAs<GeoJsonSource>(ACTIVE_TRACK_SOURCE)?.setGeoJson(activeJson)
                style.getSourceAs<GeoJsonSource>(SAVED_TRACK_SOURCE)?.setGeoJson(savedJson)
            }
            val currentStyle = map.style
            if (currentStyle != null && currentStyle.isFullyLoaded) {
                updateSources(currentStyle)
            } else {
                map.getStyle(updateSources)
            }
        }
    }

    // Camera updates for place selection, live GPS follow, saved track inspection, or overview reset.
    LaunchedEffect(view, selected, followGps, gpsFix, displayedTrack?.id, overviewTrigger) {
        view.getMapAsync { map ->
            when {
                selected != null -> {
                    map.cameraPosition = CameraPosition.Builder()
                        .target(LatLng(selected.latitude, selected.longitude))
                        .zoom(13.5)
                        .build()
                }
                followGps && gpsFix != null -> {
                    map.cameraPosition = CameraPosition.Builder()
                        .target(LatLng(gpsFix.latitude, gpsFix.longitude))
                        .zoom(13.8)
                        .build()
                }
                displayedTrack != null && displayedTrack.points.isNotEmpty() -> {
                    val mid = displayedTrack.points[displayedTrack.points.size / 2]
                    if (pack.manifest.bounds.contains(mid.longitude, mid.latitude)) {
                        map.cameraPosition = CameraPosition.Builder()
                            .target(LatLng(mid.latitude, mid.longitude))
                            .zoom(13.4)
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
    Canvas(modifier = Modifier.size(15.dp)) {
        val stroke = 1.6.dp.toPx()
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
    Canvas(modifier = Modifier.size(17.dp)) {
        val stroke = 1.6.dp.toPx()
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
    Canvas(modifier = Modifier.size(17.dp)) {
        val stroke = 1.6.dp.toPx()
        val cx = size.width / 2f
        val cy = size.height / 2f
        if (night) {
            // Crisp geometric sun icon to switch back to Daylight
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

@Composable
private fun CrosshairVectorIcon(color: Color) {
    Canvas(modifier = Modifier.size(17.dp)) {
        val stroke = 1.6.dp.toPx()
        val cx = size.width / 2f
        val cy = size.height / 2f
        val r = size.minDimension * 0.32f
        drawCircle(color = color, radius = r, center = Offset(cx, cy), style = Stroke(width = stroke))
        drawCircle(color = color, radius = 1.8.dp.toPx(), center = Offset(cx, cy))
        val outer = size.minDimension * 0.48f
        drawLine(color, Offset(cx, cy - outer), Offset(cx, cy - r), stroke, StrokeCap.Round)
        drawLine(color, Offset(cx, cy + r), Offset(cx, cy + outer), stroke, StrokeCap.Round)
        drawLine(color, Offset(cx - outer, cy), Offset(cx - r, cy), stroke, StrokeCap.Round)
        drawLine(color, Offset(cx + r, cy), Offset(cx + outer, cy), stroke, StrokeCap.Round)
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
