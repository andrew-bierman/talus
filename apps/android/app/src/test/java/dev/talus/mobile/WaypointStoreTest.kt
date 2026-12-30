package dev.talus.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

class WaypointStoreTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun unreadableFileIsNeitherMovedNorOverwritten() {
        val directory = temporary.newFolder("unreadable")
        WaypointStore(directory).add("Camp", 39.25, -106.29)
        val file = File(directory, "waypoints.json")
        file.setReadable(false)
        assumeFalse("Permissions do not bind this user", file.canRead())

        val store = WaypointStore(directory)
        assertTrue(store.list().isEmpty())
        assertNotNull(store.loadIssue)
        assertThrows(IOException::class.java) { store.add("Overwrites?", 39.0, -106.0) }

        file.setReadable(true)
        assertEquals(listOf("Camp"), WaypointStore(directory).list().map { it.name })
    }

    @Test
    fun damagedFileIsSetAsideAndReported() {
        val directory = temporary.newFolder("damaged")
        val store = WaypointStore(directory)
        store.add("Camp", 39.25, -106.29)
        assertNull(store.loadIssue)
        File(directory, "waypoints.json").writeText("{torn")

        assertTrue(store.list().isEmpty())
        val aside = directory.listFiles().orEmpty().single { ".corrupt-" in it.name }
        assertEquals("{torn", aside.readText())
        assertTrue(aside.name in store.loadIssue.orEmpty())
    }

    @Test
    fun fullStoreOfLongNonLatinNotesStillLoads() {
        val directory = temporary.newFolder("full")
        val items = JSONArray()
        repeat(MAX_WAYPOINTS) { index ->
            items.put(
                JSONObject().put("id", "wp-$index").put("name", "山".repeat(MAX_WAYPOINT_NAME))
                    .put("lat", 39.25).put("lon", -106.29).put("note", "水".repeat(MAX_WAYPOINT_NOTE)),
            )
        }
        val file = File(directory, "waypoints.json")
        file.writeText(JSONObject().put("version", 1).put("waypoints", items).toString())
        assertTrue(file.length() > 8 * 1024 * 1024)
        assertEquals(MAX_WAYPOINTS, WaypointStore(directory).list().size)
    }

    @Test
    fun bulkUnnamedImportAndFastSerializersPreserveExactOutput() {
        val directory = temporary.newFolder("bulk")
        val store = WaypointStore(directory)
        store.add("Base Camp", 39.25, -106.29, WaypointCategory.CAMP)

        val imported = listOf(
            GpxWaypoint("High Camp", "", "Camp", TrackPoint(39.26, -106.30, 3420.25)),
            GpxWaypoint("   ", "Near creek", "Camp", TrackPoint(39.27, -106.31, null)),
            GpxWaypoint("", "Quote \"&\n\\tab\tok", "Water", TrackPoint(39.28, -106.32, 3100.0)),
        )
        store.addAll(imported)
        val listed = store.list()
        assertEquals(4, listed.size)
        assertTrue(listed.any { it.name == "Camp 3" && it.category == WaypointCategory.CAMP })
        assertTrue(listed.any { it.name == "Water 1" && it.category == WaypointCategory.WATER })

        // Cache hit returns identical ordered list.
        assertEquals(listed, store.list())

        // Fast GeoJSON serializer produces valid RFC 8259 JSON with exact fields.
        val activeId = listed.first().id
        val parsed = JSONObject(waypointsGeoJson(listed, activeId))
        assertEquals("FeatureCollection", parsed.getString("type"))
        val features = parsed.getJSONArray("features")
        assertEquals(4, features.length())
        assertTrue(features.getJSONObject(0).getJSONObject("properties").getBoolean("active"))
        assertEquals(
            "Quote \"&\n\\tab\tok",
            listed.first { it.name == "Water 1" }.note,
        )

        // Fast GPX serializer formats coordinates and elevations cleanly.
        val xml = waypointsToGpx11Xml(listed, "2026-06-01T00:00:00Z")
        assertTrue(xml.contains("""lat="39.260000" lon="-106.300000""""))
        assertTrue(xml.contains("<ele>3420.2</ele>") || xml.contains("<ele>3420.3</ele>"))
        assertTrue(xml.contains("<desc>Quote &quot;&amp;"))
    }
}
