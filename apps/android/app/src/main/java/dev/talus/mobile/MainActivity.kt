package dev.talus.mobile

import android.Manifest
import android.content.BroadcastReceiver
import android.content.ClipboardManager
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.IntentCompat
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import org.maplibre.android.MapLibre

private const val PENDING_MANIFEST_URL = "pending_manifest_url"
private const val PENDING_AUTO_DOWNLOAD = "pending_auto_download"
private const val PENDING_INITIAL_SEARCH = "pending_initial_search"
private const val PENDING_GPX = "pending_gpx"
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
    var liveSearchRevision by remember { mutableIntStateOf(0) }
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

    LaunchedEffect(liveSearchRevision, state.pack?.id) {
        if (liveSearchRevision == 0 || state.pack == null) return@LaunchedEffect
        val trimmed = normalizeSearchQuery(search)
        if (trimmed.isEmpty()) {
            showSearchOverlay = false
            model.clearSearch()
            return@LaunchedEffect
        }
        if (trimmed.length < LIVE_SEARCH_MIN_CHARS) return@LaunchedEffect
        delay(LIVE_SEARCH_DEBOUNCE_MS)
        showSearchOverlay = true
        model.search(trimmed, autoSelectFirst = false)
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
                    liveSearchRevision++
                    if (it.isBlank()) {
                        showSearchOverlay = false
                        model.clearSearch()
                    }
                },
                onSearch = {
                    if (search.isNotBlank()) {
                        focusManager.clearFocus()
                        model.search(search, autoSelectFirst = true)
                        showSearchOverlay = true
                    }
                },
                onClearSearch = {
                    search = ""
                    liveSearchRevision = 0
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
                    query = search,
                    gpsFix = state.gpsFix,
                    onRetry = { model.search(search, autoSelectFirst = true, bypassCache = true) },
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
