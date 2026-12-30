package dev.talus.mobile

import android.app.Application
import android.content.ContentResolver
import android.content.Context
import android.location.Location
import android.net.Network
import android.net.Uri
import android.provider.OpenableColumns
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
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
import java.io.File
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
    private val searchCache = SearchResultCache(maxEntries = 32)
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
        searchCache.clear()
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
        searchCache.clear()
        current.update { it.withPack(activated, verified = true, allPacks = allPacks).copy(followGps = false) }
    }

    fun deletePack(packId: String) = changePack(packId, "Couldn't delete that trip pack. Try again.") {
        val previousActiveId = current.value.pack?.id
        val (remainingActive, allPacks) = withContext(Dispatchers.IO) {
            val next = packs.delete(packId)
            next to packs.listInstalled()
        }
        searchCache.clear()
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

    fun search(query: String, autoSelectFirst: Boolean = true, bypassCache: Boolean = false) {
        val pack = current.value.pack ?: return
        val normalized = normalizeSearchQuery(query)
        if (normalized.isEmpty()) {
            clearSearch()
            return
        }
        val filterInBounds = current.value.filterInBounds
        if (!bypassCache) {
            val cached = searchCache.get(pack.id, normalized, filterInBounds)
            if (cached != null) {
                searchJob?.cancel()
                searchProofMessage(
                    debugBuild = BuildConfig.DEBUG,
                    proofRequested = ProofSession.requested,
                    query = normalized,
                    packId = pack.id,
                    hitCount = cached.size,
                    names = cached.map { it.name },
                )?.let(::proofLogI)
                current.update { state ->
                    state.copy(
                        results = cached,
                        searched = true,
                        searching = false,
                        searchError = null,
                        selected = if (autoSelectFirst) cached.firstOrNull() ?: state.selected else state.selected,
                        followGps = if (autoSelectFirst && cached.isNotEmpty()) false else state.followGps,
                    )
                }
                return
            }
        }
        // Only the newest query may publish; a slow older one would replace its results.
        searchJob?.cancel()
        current.update { it.copy(searching = true, searchError = null) }
        searchJob = viewModelScope.launch {
            try {
                val bounds = if (filterInBounds) pack.manifest.bounds else null
                val results = placeSearch.find(pack, normalized, bounds)
                ensureActive()
                searchCache.put(pack.id, normalized, filterInBounds, results)
                searchProofMessage(
                    debugBuild = BuildConfig.DEBUG,
                    proofRequested = ProofSession.requested,
                    query = normalized,
                    packId = pack.id,
                    hitCount = results.size,
                    names = results.map { it.name },
                )?.let(::proofLogI)
                current.update { state ->
                    state.copy(
                        results = results,
                        searched = true,
                        searching = false,
                        selected = if (autoSelectFirst) results.firstOrNull() ?: state.selected else state.selected,
                        followGps = if (autoSelectFirst && results.isNotEmpty()) false else state.followGps,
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
            search(query, autoSelectFirst = false)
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
