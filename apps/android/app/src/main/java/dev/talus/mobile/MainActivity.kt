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
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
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

private val DaylightColorScheme = lightColorScheme(
    primary = Color(0xFF264E3B),
    onPrimary = Color(0xFFFFFDF8),
    secondary = Color(0xFF7B5238),
    onSecondary = Color(0xFFFFFDF8),
    surface = Color(0xFFFFFDF8),
    background = Color(0xFFF4F0E6),
    onBackground = Color(0xFF17281F),
    onSurface = Color(0xFF17281F),
    surfaceVariant = Color(0xFFE7E1D3),
    onSurfaceVariant = Color(0xFF425249),
    error = Color(0xFF9E2A2B),
)

private val NightCabinColorScheme = darkColorScheme(
    primary = Color(0xFF7CC9A3),
    onPrimary = Color(0xFF0A1B13),
    secondary = Color(0xFFD8A47F),
    onSecondary = Color(0xFF1F1209),
    surface = Color(0xFF16211C),
    background = Color(0xFF0E1512),
    onBackground = Color(0xFFE5ECE8),
    onSurface = Color(0xFFE5ECE8),
    surfaceVariant = Color(0xFF24342C),
    onSurfaceVariant = Color(0xFFA7B8AF),
    error = Color(0xFFF28B82),
)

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
                TalusScreen(manifestOverride = manifestOverride, model = model)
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
                val (active, verified, allPacks, tracks, initialTrack) = withContext(Dispatchers.IO) {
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
                        pack = active,
                        packVerified = verified,
                        installedPacks = allPacks,
                        savedTracks = tracks,
                        displayedTrack = initialTrack,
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
private fun TalusScreen(manifestOverride: String, model: TalusViewModel = viewModel()) {
    val context = LocalContext.current
    val state by model.state.collectAsStateWithLifecycle()
    val connectivity by rememberConnectivityState()
    val focusManager = LocalFocusManager.current
    val night = state.layerSettings.theme == MapTheme.NIGHT_CABIN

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
    var showTransfer by rememberSaveable { mutableStateOf(false) }
    var showPacksManager by rememberSaveable { mutableStateOf(false) }
    var showLayersSheet by rememberSaveable { mutableStateOf(false) }
    var overviewTrigger by remember { mutableIntStateOf(0) }

    var wasLoading by remember { mutableStateOf(false) }

    LaunchedEffect(manifestOverride) {
        if (manifestOverride.isNotBlank()) {
            address = manifestOverride
            showTransfer = true
        }
    }

    LaunchedEffect(state.loading, state.pack?.id) {
        if (wasLoading && !state.loading && state.pack != null) {
            showTransfer = false
        }
        wasLoading = state.loading
    }

    if (showLayersSheet) {
        LayersBottomSheet(
            settings = state.layerSettings,
            availableOverlays = state.pack?.overlays.orEmpty(),
            onDismiss = { showLayersSheet = false },
            onSelectTheme = model::setTheme,
            onToggleBasemap = model::toggleBasemap,
            onToggleGpsAndTracks = model::toggleGpsAndTracksLayer,
            onToggleOverlay = model::toggleOverlay,
        )
    }

    Scaffold(containerColor = MaterialTheme.colorScheme.background) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 14.dp),
            contentPadding = PaddingValues(vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            item {
                HeaderRow(
                    packTitle = state.pack?.manifest?.title,
                    connectivity = connectivity,
                    night = night,
                )
            }

            item {
                CockpitActionBar(
                    packCount = state.installedPacks.size,
                    showPacks = showPacksManager,
                    showTransfer = showTransfer,
                    theme = state.layerSettings.theme,
                    night = night,
                    onTogglePacks = { showPacksManager = !showPacksManager },
                    onOpenLayers = { showLayersSheet = true },
                    onToggleTheme = model::toggleTheme,
                    onToggleTransfer = { showTransfer = !showTransfer },
                )
            }

            if (state.pack == null || showTransfer) {
                item {
                    TransferCard(
                        address = address,
                        onAddressChange = { address = it },
                        loading = state.loading,
                        inspecting = state.inspecting,
                        progress = state.progress,
                        preview = state.preview,
                        hasInstalledPack = state.pack != null,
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
                        onDismiss = { showTransfer = false },
                    )
                }
            }

            state.error?.let { message ->
                item {
                    val errorBg = if (night) Color(0xFF3A1818) else Color(0xFFFBE9E7)
                    Surface(
                        color = errorBg,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.4f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = message,
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        )
                    }
                }
            }

            if (showPacksManager && state.installedPacks.isNotEmpty()) {
                item {
                    MultiPackManagerCard(
                        packs = state.installedPacks,
                        activePackId = state.pack?.id,
                        night = night,
                        onActivate = model::activatePack,
                        onDelete = model::deletePack,
                        onOpenTransfer = { showTransfer = true },
                    )
                }
            }

            state.pack?.let { pack ->
                if (!showPacksManager) {
                    item {
                        PackSummaryCard(
                            pack = pack,
                            totalInstalledCount = state.installedPacks.size,
                            verified = state.packVerified,
                            isOffline = connectivity.isOffline,
                            onOpenPacks = { showPacksManager = true },
                        )
                    }
                }

                item {
                    OfflineMap(
                        pack = pack,
                        layerSettings = state.layerSettings,
                        selected = state.selected,
                        gpsFix = state.gpsFix,
                        followGps = state.followGps,
                        activeTrackPoints = state.activeTrackPoints,
                        displayedTrack = state.displayedTrack,
                        overviewTrigger = overviewTrigger,
                        onResetOverview = {
                            model.select(null)
                            model.setFollowGps(false)
                            overviewTrigger++
                        },
                    )
                }

                item {
                    GpsTrackCard(
                        hasLocationPermission = hasLocPerm,
                        gpsFix = state.gpsFix,
                        followGps = state.followGps,
                        isRecording = state.isRecordingTrack,
                        activePointCount = state.activeTrackPoints.size,
                        activeDistanceMeters = state.activeTrackDistanceMeters,
                        savedTracks = state.savedTracks,
                        displayedTrackId = state.displayedTrack?.id,
                        night = night,
                        onRequestPermission = {
                            permissionLauncher.launch(
                                arrayOf(
                                    Manifest.permission.ACCESS_FINE_LOCATION,
                                    Manifest.permission.ACCESS_COARSE_LOCATION,
                                ),
                            )
                        },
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
                        onToggleTrackDisplay = model::toggleSavedTrackDisplay,
                        onDeleteTrack = model::deleteSavedTrack,
                    )
                }

                item {
                    SearchControls(
                        query = search,
                        onQueryChange = { search = it },
                        filterInBounds = state.filterInBounds,
                        night = night,
                        onToggleBounds = { model.toggleBoundsFilter(search) },
                        onSearch = {
                            focusManager.clearFocus()
                            model.search(search)
                        },
                    )
                }

                if (state.searched && state.results.isEmpty()) {
                    item {
                        Text(
                            text = "No matching offline places in this pack.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                items(
                    items = state.results,
                    key = { "${it.name}:${it.longitude}:${it.latitude}" },
                ) { place ->
                    PlaceResultRow(
                        place = place,
                        isSelected = state.selected == place,
                        night = night,
                        onClick = {
                            focusManager.clearFocus()
                            model.select(place)
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun HeaderRow(packTitle: String?, connectivity: ConnectivityState, night: Boolean) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = "Talus",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = packTitle ?: "Offline overlanding trip packs",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        val pillBg = when {
            connectivity.isOffline && night -> Color(0xFF422C08)
            connectivity.isOffline -> Color(0xFFF3DEC0)
            night -> Color(0xFF173627)
            else -> Color(0xFFD9E7DD)
        }
        val pillFg = when {
            connectivity.isOffline && night -> Color(0xFFF7CE8B)
            connectivity.isOffline -> Color(0xFF5C3904)
            night -> Color(0xFF9BE0BE)
            else -> Color(0xFF1C4331)
        }
        Surface(
            color = pillBg,
            shape = RoundedCornerShape(999.dp),
            border = BorderStroke(1.dp, pillFg.copy(alpha = 0.3f)),
            modifier = Modifier.semantics { contentDescription = connectivity.badgeLabel },
        ) {
            Text(
                text = connectivity.badgeLabel,
                color = pillFg,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            )
        }
    }
}

@Composable
private fun CockpitActionBar(
    packCount: Int,
    showPacks: Boolean,
    showTransfer: Boolean,
    theme: MapTheme,
    night: Boolean,
    onTogglePacks: () -> Unit,
    onOpenLayers: () -> Unit,
    onToggleTheme: () -> Unit,
    onToggleTransfer: () -> Unit,
) {
    val selectedColors = FilterChipDefaults.filterChipColors(
        selectedContainerColor = if (night) Color(0xFF1F3B2E) else Color(0xFFD9E7DD),
        selectedLabelColor = if (night) Color(0xFF9BE0BE) else Color(0xFF1C4331),
    )
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        FilterChip(
            selected = showPacks,
            onClick = onTogglePacks,
            label = { Text("Packs ($packCount)", style = MaterialTheme.typography.labelMedium) },
            colors = selectedColors,
            modifier = Modifier.height(32.dp),
        )
        FilterChip(
            selected = false,
            onClick = onOpenLayers,
            label = { Text("Layers", style = MaterialTheme.typography.labelMedium) },
            colors = selectedColors,
            modifier = Modifier.height(32.dp),
        )
        FilterChip(
            selected = theme == MapTheme.NIGHT_CABIN,
            onClick = onToggleTheme,
            label = {
                Text(
                    text = if (theme == MapTheme.NIGHT_CABIN) "Night Cabin" else "Daylight",
                    style = MaterialTheme.typography.labelMedium,
                )
            },
            colors = selectedColors,
            modifier = Modifier.height(32.dp),
        )
        FilterChip(
            selected = showTransfer,
            onClick = onToggleTransfer,
            label = { Text("Rig sync", style = MaterialTheme.typography.labelMedium) },
            colors = selectedColors,
            modifier = Modifier.height(32.dp),
        )
    }
}

@Composable
private fun MultiPackManagerCard(
    packs: List<InstalledPack>,
    activePackId: String?,
    night: Boolean,
    onActivate: (String) -> Unit,
    onDelete: (String) -> Unit,
    onOpenTransfer: () -> Unit,
) {
    val totalDisk = packs.sumOf { it.diskBytes }
    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.surfaceVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(10.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Installed trip packs (${packs.size}) · ${formatBytes(totalDisk)}",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                )
                TextButton(
                    onClick = onOpenTransfer,
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                    modifier = Modifier.height(26.dp),
                ) {
                    Text("+ Add pack", style = MaterialTheme.typography.labelMedium)
                }
            }
            for (item in packs) {
                val isActive = item.id == activePackId
                val rowBg = when {
                    isActive && night -> Color(0xFF1D3529)
                    isActive -> Color(0xFFE5EFE8)
                    else -> MaterialTheme.colorScheme.background
                }
                val rowBorder = if (isActive) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant
                Surface(
                    color = rowBg,
                    shape = RoundedCornerShape(9.dp),
                    border = BorderStroke(1.dp, rowBorder),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = item.manifest.title + if (isActive) " · Active" else "",
                                style = MaterialTheme.typography.bodySmall,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = buildString {
                                    append(if (item.verified) "SHA-256 verified" else "Unverified")
                                    append(" · ${formatBytes(item.diskBytes)} · ${item.manifest.placeCount} places")
                                },
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Text(
                                text = item.manifest.bounds.formatSummary(),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (!isActive) {
                                OutlinedButton(
                                    onClick = { onActivate(item.id) },
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp),
                                    modifier = Modifier.height(30.dp),
                                ) {
                                    Text("Switch", style = MaterialTheme.typography.labelSmall)
                                }
                            }
                            TextButton(
                                onClick = { onDelete(item.id) },
                                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                                modifier = Modifier
                                    .height(30.dp)
                                    .semantics { contentDescription = "Delete ${item.manifest.title}" },
                            ) {
                                Text(
                                    text = "Delete",
                                    color = MaterialTheme.colorScheme.error,
                                    style = MaterialTheme.typography.labelSmall,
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
private fun TransferCard(
    address: String,
    onAddressChange: (String) -> Unit,
    loading: Boolean,
    inspecting: Boolean,
    progress: TransferProgress?,
    preview: RemotePackPreview?,
    hasInstalledPack: Boolean,
    onInspect: () -> Unit,
    onDownload: () -> Unit,
    onDownloadRigPack: (RemoteRigPack) -> Unit,
    onDismiss: () -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.surfaceVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Connect to Talus rig",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                if (hasInstalledPack) {
                    TextButton(
                        onClick = onDismiss,
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                    ) {
                        Text("Hide")
                    }
                }
            }
            OutlinedTextField(
                value = address,
                onValueChange = onAddressChange,
                label = { Text("Trip pack manifest or rig URL") },
                keyboardOptions = KeyboardOptions(
                    keyboardType = KeyboardType.Uri,
                    imeAction = ImeAction.Done,
                ),
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    onClick = onInspect,
                    enabled = address.isNotBlank() && !loading && !inspecting,
                ) {
                    Text(if (inspecting) "Inspecting…" else "Inspect pack")
                }
                Button(
                    onClick = onDownload,
                    enabled = address.isNotBlank() && !loading,
                ) {
                    Text("Download trip pack")
                }
            }
            if (loading) {
                if (progress == null || progress.total <= 0L) {
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                    Text(
                        text = "Fetching manifest and staging transfer…",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    LinearProgressIndicator(
                        progress = { (progress.bytes.toDouble() / progress.total).toFloat().coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        text = "Staging ${progress.currentAsset} · ${formatBytes(progress.bytes)} / ${formatBytes(progress.total)} (SHA-256 checked on completion)",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            preview?.let { info ->
                ManifestMetadataBlock(
                    heading = "Rig manifest preview" + when (info.rigReady) {
                        true -> " · Rig healthy"
                        false -> " · Rig degraded"
                        null -> ""
                    },
                    manifest = info.manifest,
                )
                if (info.availableRigPacks.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = "Rig multi-pack catalog (${info.availableRigPacks.size})",
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                        for (rigPack in info.availableRigPacks) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "${rigPack.name} · ${formatBytes(rigPack.bytes)} · ${rigPack.placeCount} places",
                                    style = MaterialTheme.typography.labelSmall,
                                    modifier = Modifier.weight(1f),
                                )
                                TextButton(
                                    onClick = { onDownloadRigPack(rigPack) },
                                    enabled = !loading,
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                                    modifier = Modifier.height(26.dp),
                                ) {
                                    Text("Install", style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ManifestMetadataBlock(heading: String, manifest: TripManifest) {
    Surface(
        color = MaterialTheme.colorScheme.background,
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(10.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Text(
                text = "$heading — ${manifest.title}",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = "Coverage: ${manifest.bounds.formatSummary()}",
                style = MaterialTheme.typography.bodySmall,
            )
            Text(
                text = "Size: ${formatBytes(manifest.totalBytes)} (map ${formatBytes(manifest.mapAsset.bytes)} · search ${formatBytes(manifest.searchAsset.bytes)}) · ${manifest.placeCount} places",
                style = MaterialTheme.typography.bodySmall,
            )
            val rights = listOf(manifest.displayLicense, manifest.displayAttribution)
                .filter { it.isNotBlank() }
                .joinToString(" · ")
            if (rights.isNotBlank()) {
                Text(
                    text = rights,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun PackSummaryCard(
    pack: InstalledPack,
    totalInstalledCount: Int,
    verified: Boolean,
    isOffline: Boolean,
    onOpenPacks: () -> Unit,
) {
    val manifest = pack.manifest
    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(11.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.surfaceVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = buildString {
                        append(if (verified) "SHA-256 verified" else "Local pack")
                        append(" · ${formatBytes(pack.diskBytes)} · ${manifest.placeCount} places")
                        if (isOffline) append(" · Ready offline")
                    },
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.weight(1f),
                )
                if (totalInstalledCount > 1) {
                    TextButton(
                        onClick = onOpenPacks,
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                        modifier = Modifier.height(24.dp),
                    ) {
                        Text(
                            text = "Switch ($totalInstalledCount)",
                            style = MaterialTheme.typography.labelSmall,
                        )
                    }
                }
            }
            Text(
                text = "Bounds ${manifest.bounds.formatSummary()}" +
                    if (manifest.displayLicense.isNotBlank()) " · ${manifest.displayLicense}" else "",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun GpsTrackCard(
    hasLocationPermission: Boolean,
    gpsFix: GpsFix?,
    followGps: Boolean,
    isRecording: Boolean,
    activePointCount: Int,
    activeDistanceMeters: Double,
    savedTracks: List<SavedTrack>,
    displayedTrackId: String?,
    night: Boolean,
    onRequestPermission: () -> Unit,
    onToggleFollow: () -> Unit,
    onStartRecording: () -> Unit,
    onStopAndSaveRecording: () -> Unit,
    onToggleTrackDisplay: (SavedTrack) -> Unit,
    onDeleteTrack: (String) -> Unit,
) {
    val selectedColors = FilterChipDefaults.filterChipColors(
        selectedContainerColor = if (night) Color(0xFF1E3A5F) else Color(0xFFDBEAFE),
        selectedLabelColor = if (night) Color(0xFF93C5FD) else Color(0xFF1E40AF),
    )
    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.surfaceVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val gpsLabel = when {
                    !hasLocationPermission -> "GPS permission required for live trail follow"
                    gpsFix != null -> buildString {
                        append("GPS ${formatCoordinate(gpsFix.latitude, gpsFix.longitude)}")
                        gpsFix.elevationMeters?.let { append(String.format(Locale.US, " · %.0f m", it)) }
                    }
                    else -> "GPS active · waiting for satellite fix"
                }
                Text(
                    text = gpsLabel,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = if (gpsFix != null) {
                        if (night) Color(0xFF93C5FD) else Color(0xFF1D4ED8)
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                    modifier = Modifier.weight(1f),
                )
                if (!hasLocationPermission) {
                    TextButton(
                        onClick = onRequestPermission,
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                        modifier = Modifier.height(26.dp),
                    ) {
                        Text("Enable GPS", style = MaterialTheme.typography.labelSmall)
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                FilterChip(
                    selected = followGps,
                    onClick = onToggleFollow,
                    label = {
                        Text(
                            text = if (followGps) "Following GPS" else "Follow GPS",
                            style = MaterialTheme.typography.labelMedium,
                        )
                    },
                    colors = selectedColors,
                    modifier = Modifier.height(32.dp),
                )
                if (!isRecording) {
                    Button(
                        onClick = onStartRecording,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                        modifier = Modifier.height(32.dp),
                    ) {
                        Text("Record track", style = MaterialTheme.typography.labelMedium)
                    }
                } else {
                    Button(
                        onClick = onStopAndSaveRecording,
                        enabled = activePointCount > 0,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFFC2410C),
                            contentColor = Color.White,
                        ),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                        modifier = Modifier.height(32.dp),
                    ) {
                        Text("Stop & save GPX", style = MaterialTheme.typography.labelMedium)
                    }
                }
            }

            if (isRecording) {
                Text(
                    text = "REC · $activePointCount pts · ${formatDistance(activeDistanceMeters)} (offline GPX 1.1)",
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = Color(0xFFEA580C),
                )
            }

            if (savedTracks.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    for (track in savedTracks.take(3)) {
                        val isShown = track.id == displayedTrackId
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "GPX: ${track.name} · ${track.pointCount} pts · ${formatDistance(track.distanceMeters)}",
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = if (isShown) FontWeight.SemiBold else FontWeight.Normal,
                                color = if (isShown) {
                                    if (night) Color(0xFFD8B4FE) else Color(0xFF6B21A8)
                                } else {
                                    MaterialTheme.colorScheme.onSurface
                                },
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                                TextButton(
                                    onClick = { onToggleTrackDisplay(track) },
                                    contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                                    modifier = Modifier.height(24.dp),
                                ) {
                                    Text(
                                        text = if (isShown) "Showing" else "Show",
                                        style = MaterialTheme.typography.labelSmall,
                                    )
                                }
                                TextButton(
                                    onClick = { onDeleteTrack(track.id) },
                                    contentPadding = PaddingValues(horizontal = 4.dp, vertical = 0.dp),
                                    modifier = Modifier
                                        .height(24.dp)
                                        .semantics { contentDescription = "Delete track ${track.name}" },
                                ) {
                                    Text(
                                        text = "×",
                                        color = MaterialTheme.colorScheme.error,
                                        style = MaterialTheme.typography.labelMedium,
                                    )
                                }
                            }
                        }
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
    onDismiss: () -> Unit,
    onSelectTheme: (MapTheme) -> Unit,
    onToggleBasemap: () -> Unit,
    onToggleGpsAndTracks: () -> Unit,
    onToggleOverlay: (OverlayRole) -> Unit,
) {
    val installedByRole = remember(availableOverlays) { availableOverlays.associateBy { it.role } }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 18.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = "Map layers & cockpit theme",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
            )

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (theme in MapTheme.entries) {
                    FilterChip(
                        selected = settings.theme == theme,
                        onClick = { onSelectTheme(theme) },
                        label = { Text(theme.label) },
                    )
                }
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.surfaceVariant)

            LayerToggleRow(
                title = "PMTiles offline basemap",
                subtitle = "Earth, water, landcover, roads, buildings, and POIs",
                checked = settings.showBasemap,
                enabled = true,
                onToggle = onToggleBasemap,
            )

            LayerToggleRow(
                title = "Live GPS blue dot & GPX tracks",
                subtitle = "Satellite position marker and active/saved breadcrumb trails",
                checked = settings.showGpsAndTracks,
                enabled = true,
                onToggle = onToggleGpsAndTracks,
            )

            HorizontalDivider(color = MaterialTheme.colorScheme.surfaceVariant)

            Text(
                text = "Optional regional overlays",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
            )

            for (role in OverlayRole.entries) {
                val localLayer = installedByRole[role]
                val subtitle = if (localLayer != null) {
                    "Local file ready (${localLayer.file.name} · ${formatBytes(localLayer.file.length())})"
                } else {
                    "Not bundled in active pack"
                }
                LayerToggleRow(
                    title = role.label,
                    subtitle = subtitle,
                    checked = localLayer != null && role in settings.enabledOverlays,
                    enabled = localLayer != null,
                    onToggle = { onToggleOverlay(role) },
                )
            }
        }
    }
}

@Composable
private fun LayerToggleRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    enabled: Boolean,
    onToggle: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                text = subtitle,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Switch(
            checked = checked,
            onCheckedChange = { onToggle() },
            enabled = enabled,
        )
    }
}

@Composable
private fun SearchControls(
    query: String,
    onQueryChange: (String) -> Unit,
    filterInBounds: Boolean,
    night: Boolean,
    onToggleBounds: () -> Unit,
    onSearch: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                value = query,
                onValueChange = onQueryChange,
                label = { Text("Find a place") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { onSearch() }),
                modifier = Modifier.weight(1f),
            )
            Button(
                onClick = onSearch,
                enabled = query.isNotBlank(),
            ) {
                Text("Search")
            }
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FilterChip(
                selected = filterInBounds,
                onClick = onToggleBounds,
                label = { Text("R-Tree pack bounds", style = MaterialTheme.typography.labelSmall) },
                colors = FilterChipDefaults.filterChipColors(
                    selectedContainerColor = if (night) Color(0xFF1F3B2E) else Color(0xFFD9E7DD),
                    selectedLabelColor = if (night) Color(0xFF9BE0BE) else Color(0xFF1C4331),
                ),
                modifier = Modifier.height(28.dp),
            )
            Text(
                text = "SQLite FTS5 + R-Tree local index",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun PlaceResultRow(
    place: Place,
    isSelected: Boolean,
    night: Boolean,
    onClick: () -> Unit,
) {
    val container = when {
        isSelected && night -> Color(0xFF1D3529)
        isSelected -> Color(0xFFE1ECE4)
        else -> MaterialTheme.colorScheme.surface
    }
    val borderColor = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant
    Surface(
        onClick = onClick,
        color = container,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, borderColor),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = place.name,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                )
                val category = place.category.replace('_', ' ').ifBlank { "named point" }
                Text(
                    text = category,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Text(
                text = formatCoordinate(place.latitude, place.longitude),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun OfflineMap(
    pack: InstalledPack,
    layerSettings: MapLayerSettings,
    selected: Place?,
    gpsFix: GpsFix?,
    followGps: Boolean,
    activeTrackPoints: List<TrackPoint>,
    displayedTrack: SavedTrack?,
    overviewTrigger: Int,
    onResetOverview: () -> Unit,
) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val night = layerSettings.theme == MapTheme.NIGHT_CABIN
    val mapFile = remember(pack.directory) { File(pack.directory, MAP_FILE) }

    val view = remember {
        MapView(context).apply {
            onCreate(null)
            getMapAsync { map ->
                map.uiSettings.isAttributionEnabled = false
                map.uiSettings.isLogoEnabled = false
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
                    .zoom(13.1)
                    .build()
            } else {
                map.cameraPosition = CameraPosition.Builder()
                    .target(LatLng(bounds.centerLatitude, bounds.centerLongitude))
                    .zoom(10.6)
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
                        .zoom(13.3)
                        .build()
                }
                followGps && gpsFix != null -> {
                    map.cameraPosition = CameraPosition.Builder()
                        .target(LatLng(gpsFix.latitude, gpsFix.longitude))
                        .zoom(13.6)
                        .build()
                }
                displayedTrack != null && displayedTrack.points.isNotEmpty() -> {
                    val mid = displayedTrack.points[displayedTrack.points.size / 2]
                    if (pack.manifest.bounds.contains(mid.longitude, mid.latitude)) {
                        map.cameraPosition = CameraPosition.Builder()
                            .target(LatLng(mid.latitude, mid.longitude))
                            .zoom(13.1)
                            .build()
                    }
                }
                overviewTrigger > 0 -> {
                    val bounds = pack.manifest.bounds
                    map.cameraPosition = CameraPosition.Builder()
                        .target(LatLng(bounds.centerLatitude, bounds.centerLongitude))
                        .zoom(10.6)
                        .build()
                }
            }
        }
    }

    Surface(
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.surfaceVariant),
        modifier = Modifier
            .fillMaxWidth()
            .height(220.dp)
            .semantics { contentDescription = "Offline map" },
    ) {
        Box(modifier = Modifier.fillMaxSize()) {
            AndroidView(
                factory = { view },
                modifier = Modifier
                    .fillMaxSize()
                    .clip(RoundedCornerShape(14.dp)),
            )
            Surface(
                color = if (night) Color(0xEB16211C) else Color(0xEBFFFDF8),
                shape = RoundedCornerShape(8.dp),
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(8.dp),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val statusText = when {
                        selected != null ->
                            "Centered: ${selected.name} (${formatCoordinate(selected.latitude, selected.longitude)})"
                        followGps && gpsFix != null ->
                            "Following GPS · ${formatCoordinate(gpsFix.latitude, gpsFix.longitude)}"
                        displayedTrack != null ->
                            "Local PMTiles · GPX ${displayedTrack.name} (${displayedTrack.pointCount} pts)"
                        else ->
                            "Local PMTiles · ${mapFile.name} (${layerSettings.theme.label})"
                    }
                    Text(
                        text = statusText,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (selected != null || followGps || displayedTrack != null) {
                        TextButton(
                            onClick = onResetOverview,
                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                            modifier = Modifier.height(22.dp),
                        ) {
                            Text("Overview", style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }
            }
        }
    }
}

private fun formatCoordinate(latitude: Double, longitude: Double): String {
    val latHemi = if (latitude >= 0) "N" else "S"
    val lonHemi = if (longitude >= 0) "E" else "W"
    return String.format(Locale.US, "%.4f°%s, %.4f°%s", abs(latitude), latHemi, abs(longitude), lonHemi)
}
