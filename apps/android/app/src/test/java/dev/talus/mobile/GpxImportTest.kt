package dev.talus.mobile

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.io.InputStream

class GpxImportTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val tracks by lazy { TrackRecorder(File(temporary.root, "tracks")) }
    private val waypoints by lazy { WaypointStore(File(temporary.root, "waypoints")) }
    private val copy by lazy { File(temporary.root, "cache/import.gpx") }

    private fun read(
        xml: String,
        fileName: String = "Trip.gpx",
        taken: Set<String> = emptySet(),
        room: Int = MAX_WAYPOINTS,
    ) = readImport(fileName, copy, taken, room) { xml.byteInputStream() }

    private fun refusal(open: () -> InputStream?): String {
        val error = assertThrows(Exception::class.java) { readImport("Trip.gpx", copy, emptySet(), 2, open) }
        assertFalse(copy.exists())
        return friendlyError(error, "fallback")
    }

    private fun gpx(body: String) = """<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1">$body</gpx>"""

    @Test
    fun tracksRoutesAndWaypointsAreSavedSeparatelyWithoutLinesAcrossGaps() {
        val import = read(
            gpx(
                """
                <wpt lat="39.1" lon="-106.1"><ele>3000</ele><name>Spring</name><desc>Runs in May</desc><type>water</type></wpt>
                <wpt lat="39.2" lon="-106.2"><type>Camp</type></wpt>
                <wpt lat="39.3" lon="-106.3"><name>Gate</name><type>Locked gate</type></wpt>
                <trk><name>Loop</name>
                  <trkseg><trkpt lat="39.00" lon="-106"/><trkpt lat="39.01" lon="-106"/></trkseg>
                  <trkseg><trkpt lat="39.50" lon="-106"/><trkpt lat="39.51" lon="-106"/></trkseg>
                </trk>
                <rte><name>Way in</name><rtept lat="39.0" lon="-106"/><rtept lat="39.1" lon="-106"/></rte>
                """,
            ),
        )
        assertFalse(copy.exists())
        assertTrue(tracks.listSavedTracks().isEmpty() && waypoints.list().isEmpty())

        saveImport(import, tracks, waypoints)
        val saved = tracks.listSavedTracks().associateBy { it.name }
        assertEquals(setOf("Loop", "Way in"), saved.keys)
        val loop = saved.getValue("Loop")
        assertEquals(2 * haversineMeters(39.0, -106.0, 39.01, -106.0), loop.distanceMeters, 1.0)
        assertEquals(loop.distanceMeters, import.lines.first().distanceMeters, 1.0)
        assertEquals(listOf(2, 2), tracks.loadTrack(loop).segments.map { it.size })
        val pins = waypoints.list().associateBy { it.name }
        assertEquals(setOf("Spring", "Camp 1", "Gate"), pins.keys)
        val spring = pins.getValue("Spring")
        assertEquals(WaypointCategory.WATER to "Runs in May", spring.category to spring.note)
        assertEquals(3000.0, spring.elevationMeters!!, 0.0)
        assertEquals(WaypointCategory.OTHER, pins.getValue("Gate").category)
    }

    @Test
    fun aRouteFromTheWebPlannerKeepsItsNameAndEnds() {
        val import = read(
            """
            <?xml version="1.0" encoding="UTF-8"?>
            <gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus">
              <wpt lat="39.250000" lon="-106.290000"><name>Start</name></wpt>
              <wpt lat="39.260000" lon="-106.290000"><name>Destination</name></wpt>
              <trk>
                <name>Talus auto route</name>
                <desc>1.1 km · auto</desc>
                <trkseg>
                  <trkpt lat="39.250000" lon="-106.290000"><ele>3094.0</ele></trkpt>
                  <trkpt lat="39.260000" lon="-106.290000"></trkpt>
                </trkseg>
              </trk>
            </gpx>
            """.trimIndent(),
        )
        assertEquals(listOf("Talus auto route"), import.lines.map { it.name })
        assertEquals(listOf("Start", "Destination"), import.waypoints.map { it.name })
    }

    @Test
    fun aTrackFromTheWebAppKeepsItsTimesAndHeights() {
        val import = read(
            """
            <?xml version="1.0" encoding="UTF-8"?>
            <gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus">
              <trk>
                <name>Morning drive</name>
                <trkseg>
                  <trkpt lat="39.250000" lon="-106.290000"><ele>3094.0</ele><time>2026-12-20T15:00:00Z</time></trkpt>
                </trkseg>
              </trk>
            </gpx>
            """.trimIndent(),
        )
        val saved = saveImport(import, tracks, waypoints).single()
        val point = tracks.loadTrack(saved).segments.single().single()
        assertEquals(TrackPoint(39.25, -106.29, 3094.0, "2026-12-20T15:00:00Z"), point)
        assertTrue(waypoints.list().isEmpty())
    }

    @Test
    fun unnamedAndRepeatedLinesGetNamesOfTheirOwn() {
        val line = """<trkseg><trkpt lat="1" lon="2"/></trkseg>"""
        val import = read(gpx("<trk>$line</trk><trk>$line</trk><trk><name> Old \n pass </name>$line</trk>"), taken = setOf("Old pass"))
        assertEquals(listOf("Trip", "Trip (2)", "Old pass (2)"), import.lines.map { it.name })
    }

    @Test
    fun longNamesAndNotesAreCutAndCounted() {
        val import = read(gpx("""<wpt lat="1" lon="2"><name>${"n".repeat(81)}</name><desc>${"d".repeat(501)}</desc></wpt><wpt lat="1" lon="2"/>"""))
        assertEquals(1, import.shortenedWaypoints)
        saveImport(import, tracks, waypoints)
        assertTrue(waypoints.list().any { it.name.length == MAX_WAYPOINT_NAME && it.note.length == MAX_WAYPOINT_NOTE })
    }

    @Test
    fun everyRefusalSaysWhyAndLeavesNothing() {
        val point = """<wpt lat="1" lon="2"/>"""
        assertEquals("That file is empty.", refusal { "".byteInputStream() })
        assertEquals("This file is damaged or is not a GPX file.", refusal { "<gpx><trk>".byteInputStream() })
        assertEquals("This file is damaged or is not a GPX file.", refusal { "%PDF-1.7".byteInputStream() })
        assertEquals("This GPX file has no tracks, routes or waypoints.", refusal { gpx("").byteInputStream() })
        assertEquals(
            "This GPX file has 3 waypoints, and Talus has room for 2 more.",
            refusal { gpx(point.repeat(3)).byteInputStream() },
        )
        assertEquals("This file is larger than 64 MB.", refusal { Spaces(MAX_IMPORT_BYTES + 1) })
        assertEquals("fallback", refusal { null })
        assertEquals("fallback", refusal { throw SecurityException("Permission Denial: reading com.example") })
        assertEquals("fallback", refusal { throw IllegalStateException("provider internals") })
        assertTrue(tracks.listSavedTracks().isEmpty() && waypoints.list().isEmpty())
    }

    @Test
    fun aFileOfExactlyTheLimitIsNotTooLarge() {
        assertEquals("This file is damaged or is not a GPX file.", refusal { Spaces(MAX_IMPORT_BYTES) })
    }

    @Test
    fun aFailureWhileSavingWaypointsRemovesTheImportedTracks() {
        tracks.saveTrack("Kept", listOf(listOf(TrackPoint(1.0, 2.0))))
        val import = read(gpx("""<wpt lat="1" lon="2"/><trk><trkseg><trkpt lat="1" lon="2"/></trkseg></trk>"""))
        // The staging name is taken by a folder, so the waypoint file cannot be written.
        assertTrue(File(temporary.root, "waypoints/waypoints.json.staging/x").mkdirs())
        assertThrows(IOException::class.java) { saveImport(import, tracks, waypoints) }
        assertEquals(listOf("Kept"), tracks.listSavedTracks().map { it.name })
        assertTrue(waypoints.list().isEmpty())
    }

    @Test
    fun aWaypointImportThatNoLongerFitsAddsNone() {
        waypoints.addAll(List(MAX_WAYPOINTS - 1) { GpxWaypoint("p", "", "", TrackPoint(1.0, 2.0)) })
        val two = List(2) { GpxWaypoint("q", "", "", TrackPoint(1.0, 2.0)) }
        assertThrows(IllegalStateException::class.java) { waypoints.addAll(two) }
        assertEquals(MAX_WAYPOINTS - 1, waypoints.list().size)
    }

    private class Spaces(private var left: Long) : InputStream() {
        override fun read(): Int = if (left-- > 0) ' '.code else -1

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (left <= 0) return -1
            val count = minOf(length.toLong(), left).toInt()
            buffer.fill(' '.code.toByte(), offset, offset + count)
            left -= count
            return count
        }
    }

    @Test
    fun aFileMadeToFillTheMemoryIsRefusedOrRead() {
        val point = """<trkpt lat="1" lon="2"/>"""
        val empties = "<trk><trkseg/></trk>".repeat(200_000) + "<trk>" + "<trkseg/>".repeat(200_000) + "<trkseg>$point</trkseg></trk>"
        assertEquals(1, read(gpx(empties)).lines.single().segments.size)
        assertEquals(
            "This GPX file has 501 tracks and routes. Talus imports 500 at most.",
            refusal { gpx("<trk><trkseg>$point</trkseg></trk>".repeat(501)).byteInputStream() },
        )
        assertEquals(
            "This GPX file has more than 5,000 waypoints.",
            refusal { gpx("""<wpt lat="1" lon="2"/>""".repeat(MAX_WAYPOINTS + 1)).byteInputStream() },
        )
    }

    @Test
    fun everyTrackOnTheMapHasItsOwnEnds() {
        fun line(from: Double) = listOf(listOf(TrackPoint(from, 2.0), TrackPoint(from + 1, 2.0)))
        val features = JSONObject(tracksGeoJson(listOf(line(10.0), line(20.0)))).getJSONArray("features")
        val ends = List(features.length()) { features.getJSONObject(it) }
            .filter { it.getJSONObject("geometry").getString("type") == "Point" }
            .map { it.getJSONObject("properties").getString("role") to it.getJSONObject("geometry").getJSONArray("coordinates").getDouble(1) }
        assertEquals(listOf("start" to 10.0, "end" to 11.0, "start" to 20.0, "end" to 21.0), ends)
    }

    @Test
    fun importSummaryHandlesSingularPluralAndThousands() {
        val line = ImportedLine("Loop", listOf(listOf(TrackPoint(1.0, 2.0))))
        val wpt = GpxWaypoint("Camp", "", "Camp", TrackPoint(1.0, 2.0))
        assertEquals("1 track", importSummary(GpxImport(listOf(line), emptyList())))
        assertEquals("1 waypoint", importSummary(GpxImport(emptyList(), listOf(wpt))))
        assertEquals("2 tracks and 1 waypoint", importSummary(GpxImport(listOf(line, line), listOf(wpt))))
        assertEquals("1 track and 1,234 waypoints", importSummary(GpxImport(listOf(line), List(1_234) { wpt })))
        assertEquals("", importSummary(GpxImport(emptyList(), emptyList())))
    }
}
