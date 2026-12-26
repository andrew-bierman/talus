package dev.talus.mobile

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.json.JSONException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.net.ConnectException
import java.net.URI

class CockpitLogicTest {
    private val bounds = GeoBounds(west = -106.55, south = 39.13, east = -106.14, north = 39.40)
    private val fix = GpsFix(latitude = 39.25, longitude = -106.29, accuracyMeters = 5f, timeEpochMs = 100_000L)
    private val waypoint = Waypoint(id = "w1", name = "Camp 1", latitude = 39.2, longitude = -106.3)

    @Test
    fun errorsNeverShowPlatformTextButKeepTalusMessages() {
        val fallback = "Try again."
        assertEquals(
            "This device is out of storage. Free up some space, then try again.",
            friendlyError(IOException("write failed: ENOSPC (No space left on device)"), fallback),
        )
        assertEquals(
            "That address didn't return a Talus trip pack. Check the rig address.",
            friendlyError(JSONException("Value <!DOCTYPE of type java.lang.String cannot be converted"), fallback),
        )
        val refused = networkFailure(URI("http://talus.local:8090"), ConnectException("failed to connect to /10.0.0.2"))
        assertEquals(refused.message, friendlyError(refused, fallback))
        // With assertions on, coroutines rethrow a copy that has the original as its cause.
        val fromDisk = assertThrows(FileNotFoundException::class.java) {
            runBlocking { withContext(Dispatchers.IO) { throw FileNotFoundException("/data/waypoints.json (Is a directory)") } }
        }
        assertEquals(fallback, friendlyError(fromDisk, fallback))
        assertEquals("Trip pack title is required.", friendlyError(IllegalArgumentException("Trip pack title is required."), fallback))
        assertEquals(fallback, friendlyError(RuntimeException("Error code: 26, message: file is not a database"), fallback))
        assertEquals(fallback, friendlyError(IllegalStateException(), fallback))
    }

    @Test
    fun gpsFixesMoveTheCameraOnlyWhileFollowing() {
        val later = fix.copy(latitude = 39.26, timeEpochMs = 101_000L)
        fun focusOn(gps: GpsFix, follow: Boolean, target: Waypoint?) =
            cameraFocus(bounds, null, follow, gps, target, null)

        assertEquals(focusOn(fix, false, waypoint), focusOn(later, false, waypoint))
        assertNotEquals(focusOn(fix, true, waypoint)?.key, focusOn(later, true, waypoint)?.key)
        assertEquals(later.latitude, focusOn(later, true, waypoint)!!.latitude, 0.0)
        assertNull(focusOn(fix, false, null))
    }

    @Test
    fun aTrackOutsideTheActivePackDoesNotPullTheCameraOffTheMap() {
        fun track(latitude: Double) = LoadedTrack(
            SavedTrack(
                id = "t",
                name = "Trail",
                file = File("t.gpx"),
                pointCount = 1,
                distanceMeters = 0.0,
                createdAtIso = "",
            ),
            segments = listOf(listOf(TrackPoint(latitude, -106.3))),
        )
        assertEquals("track:t", cameraFocus(bounds, null, false, null, null, track(39.2))?.key)
        assertNull(cameraFocus(bounds, null, false, null, null, track(45.0)))
    }

    @Test
    fun aCoarseNetworkFixIsIgnoredOnlyWhileAPreciseOneIsFresh() {
        val coarse = fix.copy(latitude = 39.30, accuracyMeters = 1_200f, timeEpochMs = 101_000L)
        assertTrue(isUsableFix(null, coarse))
        assertFalse(isUsableFix(fix, coarse))
        assertTrue(isUsableFix(fix, coarse.copy(timeEpochMs = 120_000L)))
        assertTrue(isUsableFix(fix, fix.copy(accuracyMeters = 20f, timeEpochMs = 101_000L)))
        assertTrue(isUsableFix(coarse, coarse.copy(accuracyMeters = 1_500f, timeEpochMs = 102_000L)))
    }
}
