package dev.talus.mobile

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class GpxReaderTest {
    private fun gpx(body: String, prolog: String = "") =
        """<?xml version="1.0"?>$prolog<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1">$body</gpx>"""

    private fun read(xml: String) = readGpx(xml.byteInputStream())

    private val twoSegments = gpx(
        """
        <metadata><name>Trip</name><author><name>Someone</name></author><time>2026-12-01T00:00:00Z</time></metadata>
        <wpt lat="39.1" lon="-106.1"><ele>3000</ele><name>Spring</name><desc>Cold &amp; clear</desc><type>Water</type></wpt>
        <rte><name>Detour</name><rtept lat="38" lon="-105"><name>Turn left</name></rtept><rtept lat="38.1" lon="-105"/></rte>
        <trk><name>Pass</name>
          <trkseg><trkpt lat="39.00" lon="-106"><ele>3100.5</ele><time>2026-12-01T01:00:00Z</time>
            <extensions><x:hr xmlns:x="urn:x"><x:ele>9</x:ele></x:hr></extensions></trkpt>
            <trkpt lat="39.01" lon="-106"/></trkseg>
          <trkseg><trkpt lat="39.50" lon="-106"/><trkpt lat="39.51" lon="-106"/></trkseg>
        </trk>
        """,
    )

    @Test
    fun tracksRoutesAndWaypointsStaySeparate() {
        val document = read(twoSegments)
        assertEquals("Trip", document.name)
        val track = document.tracks.single()
        assertEquals("Pass", track.name)
        assertEquals(listOf(2, 2), track.segments.map { it.size })
        assertEquals(TrackPoint(39.0, -106.0, 3100.5, "2026-12-01T01:00:00Z"), track.segments[0][0])
        assertEquals(TrackPoint(39.01, -106.0), track.segments[0][1])
        assertEquals("Detour", document.routes.single().name)
        assertEquals(2, document.routes.single().segments.single().size)
        assertEquals(
            GpxWaypoint("Spring", "Cold & clear", "Water", TrackPoint(39.1, -106.1, 3000.0)),
            document.waypoints.single(),
        )
        assertEquals(track.segments, document.drawnSegments)
    }

    @Test
    fun aGapBetweenSegmentsIsNeitherMeasuredNorDrawn() {
        val summary = summarizeGpx(twoSegments.byteInputStream())
        assertEquals("Pass", summary.name)
        assertEquals("2026-12-01T00:00:00Z", summary.createdAtIso)
        assertEquals(4, summary.pointCount)
        assertEquals(2 * haversineMeters(39.0, -106.0, 39.01, -106.0), summary.distanceMeters, 0.5)
        assertNull(summary.problem)

        val features = JSONObject(trackGeoJson(read(twoSegments).drawnSegments)).getJSONArray("features")
        val shapes = (0 until features.length()).map { features.getJSONObject(it) }
        assertEquals(
            listOf("LineString", "LineString", "Point", "Point"),
            shapes.map { it.getJSONObject("geometry").getString("type") },
        )
        assertEquals("[[-106,39.5],[-106,39.51]]", shapes[1].getJSONObject("geometry").getJSONArray("coordinates").toString())
        assertEquals("[-106,39]", shapes[2].getJSONObject("geometry").getJSONArray("coordinates").toString())
        assertEquals("[-106,39.51]", shapes[3].getJSONObject("geometry").getJSONArray("coordinates").toString())
    }

    @Test
    fun aFileWithoutTracksUsesItsRoutes() {
        val route = gpx("""<rte><name>R</name><rtept lat="1" lon="2"/><rtept lat="1" lon="2.01"/></rte>""")
        assertEquals(2, summarizeGpx(route.byteInputStream()).pointCount)
        assertEquals(1, read(route).drawnSegments.size)
        assertEquals("{\"type\":\"FeatureCollection\",\"features\":[]}", trackGeoJson(emptyList()))
    }

    @Test
    fun aDoctypeIsRefusedBeforeItsEntitiesAreRead() {
        val point = """<trk><trkseg><trkpt lat="1" lon="2"/></trkseg></trk>"""
        for (doctype in listOf("<!DOCTYPE gpx>", """<!DOCTYPE gpx [<!ENTITY x SYSTEM "file:///etc/passwd">]>""")) {
            assertThrows(IllegalArgumentException::class.java) { read(gpx(point, doctype)) }
            assertTrue(summarizeGpx(gpx(point, doctype).byteInputStream()).problem!!.contains("damaged"))
        }
    }

    @Test
    fun filesThatAreNotGpxAreRefused() {
        val broken = listOf(
            "",
            "not xml",
            "<kml/>",
            """<gpx xmlns="urn:other"/>""",
            twoSegments.dropLast(40),
            gpx("""<trk><trkseg><trkpt lon="2"/></trkseg></trk>"""),
            gpx("""<trk><trkseg><trkpt lat="91" lon="2"/></trkseg></trk>"""),
        )
        for (xml in broken) assertThrows(xml, IllegalArgumentException::class.java) { read(xml) }
        val notUtf8 = gpx("<name>caf#</name>").encodeToByteArray().also { it[it.indexOf('#'.code.toByte())] = 0xE9.toByte() }
        assertThrows(IllegalArgumentException::class.java) { readGpx(notUtf8.inputStream()) }
    }

    @Test
    fun aFileOverThePointLimitIsRefused() {
        assertEquals(4, readGpx(twoSegments.replace("rte", "skip").byteInputStream(), maxPoints = 4).drawnSegments.sumOf { it.size })
        assertThrows(IllegalArgumentException::class.java) { readGpx(twoSegments.byteInputStream(), maxPoints = 4) }
    }

    @Test
    fun whitespacePaddedValuesAndDrawingProblemBoundary() {
        val padded = gpx(
            """
            <trk>
              <name>  Mesa Trail  </name>
              <trkseg>
                <trkpt lat=" 38.5733 " lon=" -109.5498 ">
                  <ele>  1226.5  </ele>
                  <time>  2026-12-01T01:02:03Z  </time>
                </trkpt>
              </trkseg>
            </trk>
            """,
        )
        val doc = read(padded)
        assertEquals("Mesa Trail", doc.tracks.single().name)
        assertEquals(TrackPoint(38.5733, -109.5498, 1226.5, "2026-12-01T01:02:03Z"), doc.tracks.single().segments.single().single())
        assertNull(drawingProblem(MAX_DRAWN_POINTS))
        assertTrue(drawingProblem(MAX_DRAWN_POINTS + 1)!!.contains("250,000"))
    }
}
