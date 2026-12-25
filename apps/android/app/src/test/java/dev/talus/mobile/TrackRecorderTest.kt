package dev.talus.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.time.Instant
import java.util.Locale

class TrackRecorderTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val first = GpsFix(39.2508, -106.2925, elevationMeters = 3094.0, timeEpochMs = 1_764_500_000_000L)
    private val second = GpsFix(39.2540, -106.2990, timeEpochMs = 1_764_500_030_000L)

    @Test
    fun recordingKilledMidTrackIsRecoveredOnTheNextLaunch() {
        val tracks = File(temporary.root, "tracks")
        TrackRecorder(tracks).apply {
            start("Mosquito Pass")
            recordFix(first)
            recordFix(second)
            // Process dies here: neither stopAndSave nor discard runs.
        }
        journals(tracks).single().appendText("""{"lat":39.26,"lo""") // the write the kill tore

        val relaunched = TrackRecorder(tracks)
        val recovered = relaunched.listSavedTracks().single()
        assertEquals("Mosquito Pass (recovered)", recovered.name)
        assertEquals(listOf(first.toTrackPoint(), second.toTrackPoint()), recovered.points)
        assertTrue(journals(tracks).isEmpty())
        assertEquals(1, relaunched.listSavedTracks().size)
    }

    @Test
    fun listingWhileRecordingLeavesTheLiveRecordingAlone() {
        val tracks = temporary.newFolder("live")
        val recorder = TrackRecorder(tracks)
        recorder.start("Live")
        recorder.recordFix(first)
        assertTrue(recorder.listSavedTracks().isEmpty())
        recorder.recordFix(second)
        recorder.stopAndSave()
        assertEquals(listOf(2), recorder.listSavedTracks().map { it.pointCount })
        assertTrue(journals(tracks).isEmpty())

        recorder.start("Dropped")
        recorder.recordFix(first)
        recorder.discard()
        assertEquals(1, TrackRecorder(tracks).listSavedTracks().size)
    }

    @Test
    fun failedSaveKeepsTheRecordingForARetry() {
        val tracks = File(temporary.root, "blocked").apply { writeText("a file where the directory belongs") }
        val recorder = TrackRecorder(tracks)
        recorder.start("Keep me")
        recorder.recordFix(first)
        recorder.recordFix(second)
        assertThrows(IllegalStateException::class.java) { recorder.stopAndSave() }
        assertTrue(recorder.isRecording)

        assertTrue(tracks.delete())
        assertEquals(2, recorder.stopAndSave().pointCount)
        assertFalse(recorder.isRecording)
    }

    @Test
    fun namesWithCharactersXmlForbidsStillReload() {
        val tracks = temporary.newFolder("xml")
        val name = "Camp\u0001 \uD83C\uDFD5 \uD83C& <Pass>\uFFFF"
        TrackRecorder(tracks).saveTrack(name, listOf(first.toTrackPoint()))
        assertEquals("Camp \uD83C\uDFD5 & <Pass>", TrackRecorder(tracks).listSavedTracks().single().name)
    }

    @Test
    fun gpxNumbersIgnoreTheDeviceLocale() {
        val original = Locale.getDefault()
        try {
            for (tag in listOf("de-DE", "ar-EG-u-nu-arab", "fa-IR-u-nu-arabext")) {
                Locale.setDefault(Locale.forLanguageTag(tag))
                val track = toGpx11Xml("t", listOf(first.toTrackPoint()), Instant.EPOCH.toString())
                assertTrue(tag, """<trkpt lat="39.250800" lon="-106.292500">""" in track && "<ele>3094.0</ele>" in track)
                val pin = Waypoint("id", "Pin", 39.2508, -106.2925, elevationMeters = 3094.0)
                assertTrue(tag, """<wpt lat="39.250800" lon="-106.292500">""" in waypointsToGpx11Xml(listOf(pin)))
                assertEquals(tag, "090° E", formatBearing(90.0))
            }
        } finally {
            Locale.setDefault(original)
        }
    }

    private fun journals(directory: File) = directory.listFiles().orEmpty().filter { it.name.startsWith(".recording-") }
}
