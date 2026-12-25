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
}
