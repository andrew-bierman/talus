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
import androidx.core.location.LocationManagerCompat
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlin.math.abs

private const val FIX_FRESH_MS = 15_000L
private const val START_FIX_MAX_AGE_MS = 60_000L
private const val COARSE_ACCURACY_METERS = 50f

internal data class RecordingSnapshot(
    val active: Boolean = false,
    val points: List<TrackPoint> = emptyList(),
    val distanceMeters: Double = 0.0,
    /** Android refused the foreground service, so points stop when Talus leaves the screen. */
    val backgroundBlocked: Boolean = false,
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
    private val currentFix = MutableStateFlow<GpsFix?>(null)
    private val currentRecording = MutableStateFlow(RecordingSnapshot())
    private var screenVisible = false

    val fix: StateFlow<GpsFix?> = currentFix.asStateFlow()
    val recording: StateFlow<RecordingSnapshot> = currentRecording.asStateFlow()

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
        if (recorder.isRecording) publish(recorder.recordFix(fix))
    }

    /** Does nothing when a track is already recording, so a double tap cannot erase its points. */
    fun start(name: String, nowEpochMs: Long = System.currentTimeMillis()) {
        synchronized(lock) {
            if (recorder.isRecording) return
            recorder.start(name)
            val recent = currentFix.value?.takeIf { nowEpochMs - it.timeEpochMs <= START_FIX_MAX_AGE_MS }
            currentRecording.value = RecordingSnapshot()
            publish(if (recent != null) recorder.recordFix(recent) else emptyList())
            updateSubscription()
        }
        // startService, not startForegroundService: Talus is on screen here, and a quick Stop must
        // not trip the "did not call startForeground" crash.
        runCatching { checkNotNull(context.startService(serviceIntent())) }
            .onFailure { onBackgroundBlocked() }
    }

    /** Saves the active track. Returns null when it had no points and was discarded. */
    fun finish(): SavedTrack? {
        val saved = synchronized(lock) {
            // A failed write throws with the recording still active, so the user can free space and retry.
            val track = if (recorder.currentPoints.isEmpty()) {
                recorder.discard()
                null
            } else {
                recorder.stopAndSave()
            }
            currentRecording.value = RecordingSnapshot()
            updateSubscription()
            track
        }
        runCatching { context.stopService(serviceIntent()) }
        return saved
    }

    fun onBackgroundBlocked() = synchronized(lock) {
        if (currentRecording.value.active) {
            currentRecording.value = currentRecording.value.copy(backgroundBlocked = true)
        }
    }

    // These read whole files. Taking the lock would hold up every GPS fix, and the main thread with it.
    fun listSavedTracks(): List<SavedTrack> = recorder.listSavedTracks()

    fun loadTrack(track: SavedTrack): LoadedTrack = recorder.loadTrack(track)

    fun deleteTrack(trackId: String): Boolean = recorder.deleteTrack(trackId)

    private fun publish(points: List<TrackPoint>) {
        currentRecording.value = currentRecording.value.copy(
            active = true,
            points = points,
            distanceMeters = recorder.currentDistanceMeters,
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
        for (provider in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
            runCatching {
                if (manager.allProviders.contains(provider)) {
                    manager.requestLocationUpdates(provider, 400L, 0f, listener, Looper.getMainLooper())
                }
            }
        }
    }
}
