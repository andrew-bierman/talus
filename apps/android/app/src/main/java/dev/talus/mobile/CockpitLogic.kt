package dev.talus.mobile

import org.json.JSONException
import java.io.IOException

/** Turns a failure into something a driver can act on; Talus's own messages pass through. */
internal fun friendlyError(error: Throwable, fallback: String): String {
    val message = error.message.orEmpty()
    return when {
        message.isBlank() -> fallback
        error is IllegalArgumentException || error is IllegalStateException -> message
        // networkFailure() already worded these for people.
        error is IOException && error.cause is IOException -> message
        "ENOSPC" in message || "No space left" in message ->
            "This device is out of storage. Free up some space, then try again."
        error is JSONException -> "That address didn't return a Talus trip pack. Check the rig address."
        else -> fallback
    }
}

/** Where the camera should go. It moves only when [key] changes, so GPS fixes don't undo a pan. */
internal data class CameraFocus(
    val key: String,
    val latitude: Double,
    val longitude: Double,
    val zoom: Double,
)

internal fun cameraFocus(
    bounds: GeoBounds,
    selected: Place?,
    followGps: Boolean,
    gpsFix: GpsFix?,
    activeWaypoint: Waypoint?,
    displayedTrack: LoadedTrack?,
): CameraFocus? = when {
    selected != null -> CameraFocus(
        key = "place:${selected.name}:${selected.latitude}:${selected.longitude}",
        latitude = selected.latitude,
        longitude = selected.longitude,
        zoom = 13.6,
    )
    followGps && gpsFix != null -> CameraFocus(
        key = "gps:${gpsFix.latitude}:${gpsFix.longitude}",
        latitude = gpsFix.latitude,
        longitude = gpsFix.longitude,
        zoom = 13.8,
    )
    activeWaypoint != null -> CameraFocus(
        key = "waypoint:${activeWaypoint.id}",
        latitude = activeWaypoint.latitude,
        longitude = activeWaypoint.longitude,
        zoom = 13.6,
    )
    displayedTrack != null && displayedTrack.segments.isNotEmpty() -> {
        val longest = displayedTrack.segments.maxBy { it.size }
        val middle = longest[longest.size / 2]
        if (bounds.contains(middle.longitude, middle.latitude)) {
            CameraFocus("track:${displayedTrack.track.id}", middle.latitude, middle.longitude, 13.5)
        } else {
            null
        }
    }
    else -> null
}
