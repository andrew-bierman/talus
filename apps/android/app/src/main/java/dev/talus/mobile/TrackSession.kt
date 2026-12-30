package dev.talus.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.core.location.LocationManagerCompat
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlin.math.abs

private const val FIX_FRESH_MS = 15_000L
private const val START_FIX_MAX_AGE_MS = 60_000L
private const val COARSE_ACCURACY_METERS = 50f
private const val BUZZ_MS = 400L
private val LOCATION_PROVIDERS = arrayOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)

internal data class RecordingSnapshot(
    val active: Boolean = false,
    val pointCount: Int = 0,
    val distanceMeters: Double = 0.0,
    /** Grows with every change to the points. Read them with [TrackSession.recordingPoints] when it does. */
    val revision: Int = 0,
    /** Android refused the foreground service, so points stop when Talus leaves the screen. */
    val backgroundBlocked: Boolean = false,
)

/** The line a person follows. It outlives the screen, as a recording does. */
internal data class Following(
    val line: FollowLine,
    val name: String,
    /** The saved track, or `null` while the line is the start of the live recording. */
    val trackId: String?,
    /** How many of the recording's points the line holds. Later ones are the way back. */
    val pointLimit: Int? = null,
    /** `null` until the first fix shows which end is nearer. */
    val reversed: Boolean? = null,
    val readout: FollowReadout? = null,
    /** How far along the line the person was before a restart. */
    val resumeAt: Double? = null,
)

internal fun hasFineLocationPermission(context: Context): Boolean =
    context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

internal fun hasLocationPermission(context: Context): Boolean =
    hasFineLocationPermission(context) ||
        context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

/**
 * GPS and network fixes arrive interleaved. A much coarser fix is ignored while a precise one is
 * still fresh; otherwise the puck and the recorded track jump to the nearest cell tower and back.
 */
internal fun isUsableFix(previous: GpsFix?, next: GpsFix): Boolean {
    if (previous == null) return true
    if (abs(next.timeEpochMs - previous.timeEpochMs) > FIX_FRESH_MS) return true
    val before = previous.accuracyMeters ?: return true
    val after = next.accuracyMeters ?: return true
    return after <= COARSE_ACCURACY_METERS || after <= before * 3
}

/**
 * The only [TrackRecorder] owner in the process: a second one would claim the live recording's journal.
 * Owns location updates and the active recording for the whole process. Updates run while the map is
 * on screen or a track is recording, and stop otherwise.
 */
internal class TrackSession(
    private val context: Context,
    private val recorder: TrackRecorder,
) {
    private val lock = Any()
    private val finishLock = Any()
    private val currentFix = MutableStateFlow<GpsFix?>(null)
    private val currentRecording = MutableStateFlow(RecordingSnapshot())
    private val currentFollowing = MutableStateFlow<Following?>(null)
    private var screenVisible = false

    val fix: StateFlow<GpsFix?> = currentFix.asStateFlow()
    val recording: StateFlow<RecordingSnapshot> = currentRecording.asStateFlow()
    val following: StateFlow<Following?> = currentFollowing.asStateFlow()

    private val locationManager: LocationManager?
        get() = context.getSystemService(LocationManager::class.java)

    private val listener = object : LocationListener {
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

    fun isLocationEnabled(): Boolean =
        locationManager?.let(LocationManagerCompat::isLocationEnabled) ?: false

    fun setScreenVisible(visible: Boolean) = synchronized(lock) {
        screenVisible = visible
        updateSubscription()
    }

    /** Call after a permission change; updates requested before the grant were refused. */
    fun refreshLocationUpdates() = synchronized(lock) { updateSubscription() }

    fun onFix(fix: GpsFix) = synchronized(lock) {
        if (!isUsableFix(currentFix.value, fix)) return@synchronized
        currentFix.value = fix
        if (recorder.recordFix(fix)) publish()
        moveAlongLine(fix)
    }

    fun follow(next: Following, nowEpochMs: Long = System.currentTimeMillis()) = synchronized(lock) {
        currentFollowing.value = next
        recentFix(nowEpochMs)?.let(::moveAlongLine)
    }

    fun reverseFollowing() = synchronized(lock) {
        val now = currentFollowing.value ?: return@synchronized
        val reversed = now.reversed ?: return@synchronized
        currentFollowing.value = now.copy(reversed = !reversed, readout = now.readout?.turnedRound())
        currentFix.value?.let(::moveAlongLine)
    }

    fun stopFollowing() = synchronized(lock) { currentFollowing.value = null }

    private fun moveAlongLine(fix: GpsFix) {
        val now = currentFollowing.value ?: return
        val reversed = now.reversed ?: now.line.startsNearerItsEnd(fix)
        val readout = now.line.follow(fix, reversed, now.readout, now.resumeAt)
        currentFollowing.value = now.copy(reversed = reversed, readout = readout)
        if (now.readout?.state == FollowState.ON_LINE && readout.state == FollowState.OFF_LINE) buzz()
    }

    private fun buzz() {
        runCatching {
            context.getSystemService(Vibrator::class.java)
                ?.vibrate(VibrationEffect.createOneShot(BUZZ_MS, VibrationEffect.DEFAULT_AMPLITUDE))
        }
    }

    private fun recentFix(nowEpochMs: Long): GpsFix? =
        currentFix.value?.takeIf { nowEpochMs - it.timeEpochMs <= START_FIX_MAX_AGE_MS }

    /** Does nothing when a track is already recording, so a double tap cannot erase its points. */
    fun start(name: String, nowEpochMs: Long = System.currentTimeMillis()) {
        synchronized(lock) {
            if (recorder.isRecording) return
            recorder.start(name)
            recentFix(nowEpochMs)?.let(recorder::recordFix)
            publish()
            updateSubscription()
        }
        // startService, not startForegroundService: Talus is on screen here, and a quick Stop must
        // not trip the "did not call startForeground" crash.
        runCatching { checkNotNull(context.startService(serviceIntent())) }
            .onFailure { onBackgroundBlocked() }
    }

    /**
     * Saves the active track. Returns null when it had no points and was discarded, or when another call has just
     * saved it. Writing a long track takes seconds, so it does not hold the lock that the main thread needs for
     * every fix.
     */
    fun finish(): SavedTrack? = synchronized(finishLock) {
        if (!recorder.isRecording) return null
        // A failed write throws with the recording still active, so the user can free space and retry.
        val saved = if (recorder.pointCount == 0) {
            recorder.discard()
            null
        } else {
            recorder.stopAndSave()
        }
        synchronized(lock) {
            currentRecording.value = RecordingSnapshot(revision = currentRecording.value.revision + 1)
            val followed = currentFollowing.value
            if (saved != null && followed != null && followed.trackId == null) {
                currentFollowing.value = followed.copy(trackId = saved.id)
            }
            updateSubscription()
        }
        runCatching { context.stopService(serviceIntent()) }
        saved
    }

    /** Copies every point, so call it to draw the line, not on each fix. */
    fun recordingPoints(): List<TrackPoint> = recorder.points()

    fun onBackgroundBlocked() = synchronized(lock) {
        if (currentRecording.value.active) {
            currentRecording.value = currentRecording.value.copy(backgroundBlocked = true)
        }
    }

    // These read whole files. Taking the lock would hold up every GPS fix, and the main thread with it.
    fun recoverInterrupted(): List<RecoveredTrack> = recorder.recoverInterrupted()

    val hasUnsavedRecording: Boolean get() = recorder.hasUnsavedRecording

    fun listSavedTracks(): List<SavedTrack> = recorder.listSavedTracks()

    fun loadTrack(track: SavedTrack): LoadedTrack = recorder.loadTrack(track)

    fun saveImport(import: GpxImport, waypoints: WaypointStore): List<SavedTrack> = saveImport(import, recorder, waypoints)

    fun deleteTrack(trackId: String): Boolean {
        val deleted = recorder.deleteTrack(trackId)
        synchronized(lock) { if (deleted && currentFollowing.value?.trackId == trackId) currentFollowing.value = null }
        return deleted
    }

    private fun publish() {
        currentRecording.value = currentRecording.value.copy(
            active = true,
            pointCount = recorder.pointCount,
            distanceMeters = recorder.distanceMeters,
            revision = currentRecording.value.revision + 1,
        )
    }

    private fun serviceIntent() = Intent(context, TrackRecordingService::class.java)

    @SuppressLint("MissingPermission")
    private fun updateSubscription() {
        val manager = locationManager ?: return
        if (!hasLocationPermission(context) || !(screenVisible || recorder.isRecording)) {
            runCatching { manager.removeUpdates(listener) }
            return
        }
        val availableProviders = runCatching { manager.allProviders }.getOrDefault(emptyList())
        for (provider in LOCATION_PROVIDERS) {
            if (provider !in availableProviders) continue
            runCatching {
                manager.requestLocationUpdates(provider, 400L, 0f, listener, Looper.getMainLooper())
            }
        }
    }
}
