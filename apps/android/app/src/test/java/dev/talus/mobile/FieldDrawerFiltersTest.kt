package dev.talus.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test
import java.io.File

class FieldDrawerFiltersTest {
    private val sampleWaypoints = listOf(
        Waypoint(
            id = "w1",
            name = "Café Creek Camp",
            latitude = 39.25,
            longitude = -106.29,
            category = WaypointCategory.CAMP,
            note = "Sheltered pines, filtered creek water nearby",
        ),
        Waypoint(
            id = "w2",
            name = "Halfmoon Trailhead",
            latitude = 39.18,
            longitude = -106.38,
            category = WaypointCategory.TRAILHEAD,
            note = "Pit toilet and parking lot",
        ),
        Waypoint(
            id = "w3",
            name = "Spring Seep",
            latitude = 39.21,
            longitude = -106.34,
            category = WaypointCategory.WATER,
            note = "Flows through August",
        ),
        Waypoint(
            id = "w4",
            name = "Mosquito Pass",
            latitude = 39.28,
            longitude = -106.19,
            category = WaypointCategory.PASS,
            note = "Snow cornice into July",
        ),
    )

    private val sampleTracks = listOf(
        SavedTrack("t1", "Mt. Elbert North Ridge", File("t1.gpx"), 420, 14_500.0, "2026-06-01T12:00:00Z"),
        SavedTrack("t2", "Café Loop Shortcut", File("t2.gpx"), 180, 4_200.0, "2026-06-02T12:00:00Z"),
        SavedTrack("t3", "Turquoise Lake Perimeter", File("t3.gpx"), 610, 10_300.0, "2026-06-03T12:00:00Z"),
    )

    @Test
    fun unfilteredWaypointsReturnOriginalInstance() {
        val result = filterWaypoints(sampleWaypoints, "   ", null)
        assertSame(sampleWaypoints, result)
    }

    @Test
    fun filterWaypointsMatchesNameNoteCategoryAndDiacritics() {
        // Diacritic-insensitive name match.
        assertEquals(
            listOf("w1"),
            filterWaypoints(sampleWaypoints, "cafe", null).map { it.id },
        )
        // Multi-token match spanning name + note.
        assertEquals(
            listOf("w1"),
            filterWaypoints(sampleWaypoints, "camp water", null).map { it.id },
        )
        // Category label match via text query.
        assertEquals(
            listOf("w2"),
            filterWaypoints(sampleWaypoints, "trailhead", null).map { it.id },
        )
        // Combined category chip + note token.
        assertEquals(
            listOf("w3"),
            filterWaypoints(sampleWaypoints, "august", WaypointCategory.WATER).map { it.id },
        )
        // Category mismatch excludes otherwise matching note.
        assertEquals(
            emptyList<String>(),
            filterWaypoints(sampleWaypoints, "water", WaypointCategory.PASS).map { it.id },
        )
    }

    @Test
    fun countWaypointsByCategoryAggregatesSinglePass() {
        val extraCamp = sampleWaypoints[0].copy(id = "w5", name = "Upper Camp")
        val counts = countWaypointsByCategory(sampleWaypoints + extraCamp)
        assertEquals(2, counts[WaypointCategory.CAMP])
        assertEquals(1, counts[WaypointCategory.TRAILHEAD])
        assertEquals(1, counts[WaypointCategory.WATER])
        assertEquals(1, counts[WaypointCategory.PASS])
        assertEquals(null, counts[WaypointCategory.FUEL])
    }

    @Test
    fun filterSavedTracksHandlesBlankDiacriticsAndMultiToken() {
        assertSame(sampleTracks, filterSavedTracks(sampleTracks, ""))
        assertEquals(
            listOf("t2"),
            filterSavedTracks(sampleTracks, "cafe shortcut").map { it.id },
        )
        assertEquals(
            listOf("t1"),
            filterSavedTracks(sampleTracks, "elbert ridge").map { it.id },
        )
        assertEquals(
            emptyList<String>(),
            filterSavedTracks(sampleTracks, "glacier").map { it.id },
        )
    }
}
