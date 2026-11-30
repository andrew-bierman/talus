package dev.talus.mobile

import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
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
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import org.json.JSONArray
import org.json.JSONObject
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
private const val SELECTED_PLACE_SOURCE = "selected-place"

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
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
        super.onCreate(savedInstanceState)
        MapLibre.getInstance(applicationContext)
        val address = intent.getStringExtra("manifest_url").orEmpty()
        setContent {
            MaterialTheme(
                colorScheme = lightColorScheme(
                    primary = Color(0xFF264E3B),
                    onPrimary = Color(0xFFFFFDF8),
                    secondary = Color(0xFF7B5238),
                    surface = Color(0xFFFFFDF8),
                    background = Color(0xFFF4F0E6),
                    onBackground = Color(0xFF17281F),
                    onSurface = Color(0xFF17281F),
                    surfaceVariant = Color(0xFFE7E1D3),
                    onSurfaceVariant = Color(0xFF425249),
                    error = Color(0xFF9E2A2B),
                ),
            ) {
                TalusScreen(address)
            }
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
    val preview: RemotePackPreview? = null,
    val inspecting: Boolean = false,
    val loading: Boolean = false,
    val progress: TransferProgress? = null,
    val results: List<Place> = emptyList(),
    val searched: Boolean = false,
    val filterInBounds: Boolean = true,
    val selected: Place? = null,
    val error: String? = null,
)

internal class TalusViewModel(application: Application) : AndroidViewModel(application) {
    private val packs = PackStore(File(application.filesDir, "packs"))
    private val current = MutableStateFlow(ScreenState())
    val state = current.asStateFlow()

    init {
        viewModelScope.launch {
            attempt {
                val (installed, verified) = withContext(Dispatchers.IO) {
                    val active = packs.installed()
                    val ok = active?.let { packs.verify(it) } ?: false
                    active to ok
                }
                current.update { it.copy(pack = installed, packVerified = verified) }
            }
        }
    }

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
            attempt {
                installed = packs.fetch(address) { progress ->
                    current.update { it.copy(progress = progress) }
                }
            }
            val activated = installed
            if (activated != null) {
                current.update {
                    ScreenState(
                        pack = activated,
                        packVerified = true,
                        filterInBounds = it.filterInBounds,
                    )
                }
            } else {
                current.update { it.copy(loading = false, progress = null) }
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
                    if (state.pack == pack) {
                        state.copy(
                            results = results,
                            searched = true,
                            selected = results.firstOrNull() ?: state.selected,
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

    fun select(place: Place?) = current.update { it.copy(selected = place) }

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
private fun TalusScreen(initialAddress: String, model: TalusViewModel = viewModel()) {
    val state by model.state.collectAsStateWithLifecycle()
    val connectivity by rememberConnectivityState()
    val focusManager = LocalFocusManager.current
    var address by rememberSaveable {
        mutableStateOf(initialAddress.ifBlank { DEFAULT_EMULATOR_MANIFEST_URL })
    }
    var search by rememberSaveable { mutableStateOf("") }
    var showTransfer by rememberSaveable { mutableStateOf(false) }
    var overviewTrigger by remember { mutableIntStateOf(0) }

    LaunchedEffect(state.pack) {
        if (state.pack != null) showTransfer = false
    }

    Scaffold(containerColor = MaterialTheme.colorScheme.background) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 16.dp),
            contentPadding = PaddingValues(vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item {
                HeaderRow(
                    packTitle = state.pack?.manifest?.title,
                    connectivity = connectivity,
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
                        onDismiss = { showTransfer = false },
                    )
                }
            }

            state.error?.let { message ->
                item {
                    Surface(
                        color = Color(0xFFFBE9E7),
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.35f)),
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

            state.pack?.let { pack ->
                item {
                    PackSummaryCard(
                        pack = pack,
                        verified = state.packVerified,
                        isOffline = connectivity.isOffline,
                        showTransfer = showTransfer,
                        onToggleTransfer = { showTransfer = !showTransfer },
                    )
                }

                item {
                    OfflineMap(
                        pack = pack,
                        selected = state.selected,
                        overviewTrigger = overviewTrigger,
                        onResetOverview = {
                            model.select(null)
                            overviewTrigger++
                        },
                    )
                }

                item {
                    SearchControls(
                        query = search,
                        onQueryChange = { search = it },
                        filterInBounds = state.filterInBounds,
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
private fun HeaderRow(packTitle: String?, connectivity: ConnectivityState) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = "Talus",
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = packTitle ?: "Offline overlanding trip packs",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        val pillBg = if (connectivity.isOffline) Color(0xFFF3DEC0) else Color(0xFFD9E7DD)
        val pillFg = if (connectivity.isOffline) Color(0xFF5C3904) else Color(0xFF1C4331)
        Surface(
            color = pillBg,
            shape = RoundedCornerShape(999.dp),
            border = BorderStroke(1.dp, pillFg.copy(alpha = 0.25f)),
            modifier = Modifier.semantics { contentDescription = connectivity.badgeLabel },
        ) {
            Text(
                text = connectivity.badgeLabel,
                color = pillFg,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
            )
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
    verified: Boolean,
    isOffline: Boolean,
    showTransfer: Boolean,
    onToggleTransfer: () -> Unit,
) {
    val manifest = pack.manifest
    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.surfaceVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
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
                        append(" · ${formatBytes(manifest.totalBytes)} · ${manifest.placeCount} places")
                        if (isOffline) append(" · Ready offline")
                    },
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.weight(1f),
                )
                TextButton(
                    onClick = onToggleTransfer,
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                    modifier = Modifier.height(28.dp),
                ) {
                    Text(
                        text = if (showTransfer) "Close rig" else "Rig transfer",
                        style = MaterialTheme.typography.labelMedium,
                    )
                }
            }
            Text(
                text = "Bounds ${manifest.bounds.formatSummary()}" +
                    if (manifest.displayLicense.isNotBlank()) " · ${manifest.displayLicense}" else "",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (manifest.displayAttribution.isNotBlank()) {
                Text(
                    text = manifest.displayAttribution,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun SearchControls(
    query: String,
    onQueryChange: (String) -> Unit,
    filterInBounds: Boolean,
    onToggleBounds: () -> Unit,
    onSearch: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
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
                label = { Text("R-Tree pack bounds") },
                colors = FilterChipDefaults.filterChipColors(
                    selectedContainerColor = Color(0xFFD9E7DD),
                    selectedLabelColor = Color(0xFF1C4331),
                ),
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
    onClick: () -> Unit,
) {
    val container = if (isSelected) Color(0xFFE1ECE4) else MaterialTheme.colorScheme.surface
    val borderColor = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant
    Surface(
        onClick = onClick,
        color = container,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, borderColor),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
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
    selected: Place?,
    overviewTrigger: Int,
    onResetOverview: () -> Unit,
) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val mapFile = remember(pack.directory) { File(pack.directory, MAP_FILE) }
    val styleJson = remember(mapFile) { mapStyle(mapFile) }
    val view = remember(pack.directory) {
        MapView(context).apply {
            onCreate(null)
            getMapAsync { map ->
                map.uiSettings.isAttributionEnabled = false
                map.uiSettings.isLogoEnabled = false
                map.setStyle(Style.Builder().fromJson(styleJson))
                val bounds = pack.manifest.bounds
                map.cameraPosition = CameraPosition.Builder()
                    .target(LatLng(bounds.centerLatitude, bounds.centerLongitude))
                    .zoom(10.6)
                    .build()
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
    LaunchedEffect(view, selected, overviewTrigger) {
        view.getMapAsync { map ->
            val target = selected
            if (target != null) {
                map.cameraPosition = CameraPosition.Builder()
                    .target(LatLng(target.latitude, target.longitude))
                    .zoom(13.2)
                    .build()
            } else if (overviewTrigger > 0) {
                val bounds = pack.manifest.bounds
                map.cameraPosition = CameraPosition.Builder()
                    .target(LatLng(bounds.centerLatitude, bounds.centerLongitude))
                    .zoom(10.6)
                    .build()
            }
            val updateSource: (Style) -> Unit = { style ->
                style.getSourceAs<GeoJsonSource>(SELECTED_PLACE_SOURCE)
                    ?.setGeoJson(selectedPlaceGeoJson(target))
            }
            val currentStyle = map.style
            if (currentStyle != null && currentStyle.isFullyLoaded) {
                updateSource(currentStyle)
            } else {
                map.getStyle(updateSource)
            }
        }
    }
    Surface(
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.surfaceVariant),
        modifier = Modifier
            .fillMaxWidth()
            .height(240.dp)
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
                color = Color(0xEBFFFDF8),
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
                    Text(
                        text = if (selected != null) {
                            "Centered: ${selected.name} (${formatCoordinate(selected.latitude, selected.longitude)})"
                        } else {
                            "Local PMTiles · ${mapFile.name}"
                        },
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                    )
                    if (selected != null) {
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

internal fun mapStyle(file: File): String {
    val archiveUrl = "pmtiles://${file.toPath().toUri()}"
    val available = pmtilesVectorLayers(file).ifEmpty {
        setOf("earth", "landcover", "landuse", "water", "buildings", "boundaries", "roads", "pois")
    }
    val layers = JSONArray()
    layers.put(
        JSONObject()
            .put("id", "ground")
            .put("type", "background")
            .put("paint", JSONObject().put("background-color", "#EDE7D6")),
    )

    fun addFill(id: String, sourceLayer: String, color: String, opacity: Double = 1.0) {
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
                .put("paint", paint),
        )
    }

    fun addLine(id: String, sourceLayer: String, color: String, width: Double) {
        if (sourceLayer !in available) return
        layers.put(
            JSONObject()
                .put("id", id)
                .put("type", "line")
                .put("source", "pack")
                .put("source-layer", sourceLayer)
                .put("filter", JSONArray("""["==",["geometry-type"],"LineString"]"""))
                .put("paint", JSONObject().put("line-color", color).put("line-width", width)),
        )
    }

    addFill("earth-fill", "earth", "#EFEAD9")
    addFill("landcover-fill", "landcover", "#C9D7B6", 0.75)
    addFill("landuse-fill", "landuse", "#DCE4CB", 0.65)
    addFill("water-fill", "water", "#86B5C8")
    addLine("water-line", "water", "#6FA3B8", 1.4)
    addFill("buildings-fill", "buildings", "#CBBBA3", 0.85)
    addLine("boundaries-line", "boundaries", "#7C8274", 1.1)
    addLine("roads-casing", "roads", "#FAF6EC", 3.2)
    addLine("roads-line", "roads", "#84563C", 1.8)
    addLine("transport-line", "transportation", "#84563C", 1.8)

    if ("pois" in available) {
        layers.put(
            JSONObject()
                .put("id", "pois-circle")
                .put("type", "circle")
                .put("source", "pack")
                .put("source-layer", "pois")
                .put("filter", JSONArray("""["==",["geometry-type"],"Point"]"""))
                .put(
                    "paint",
                    JSONObject()
                        .put("circle-radius", 2.5)
                        .put("circle-color", "#3E624E")
                        .put("circle-opacity", 0.65),
                ),
        )
    }

    layers.put(
        JSONObject()
            .put("id", "selected-place-halo")
            .put("type", "circle")
            .put("source", SELECTED_PLACE_SOURCE)
            .put(
                "paint",
                JSONObject()
                    .put("circle-radius", 11.0)
                    .put("circle-color", "#B44931")
                    .put("circle-opacity", 0.24),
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
                    .put("circle-radius", 6.5)
                    .put("circle-color", "#B44931")
                    .put("circle-stroke-width", 2.5)
                    .put("circle-stroke-color", "#FFFDF8"),
            ),
    )

    val sources = JSONObject()
        .put("pack", JSONObject().put("type", "vector").put("url", archiveUrl))
        .put(
            SELECTED_PLACE_SOURCE,
            JSONObject()
                .put("type", "geojson")
                .put("data", JSONObject(selectedPlaceGeoJson(null))),
        )

    return JSONObject()
        .put("version", 8)
        .put("sources", sources)
        .put("layers", layers)
        .toString()
}
