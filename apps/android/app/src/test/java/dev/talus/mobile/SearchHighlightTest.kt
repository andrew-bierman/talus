package dev.talus.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SearchHighlightTest {
    @Test
    fun normalizeSearchQueryTrimsAndCollapsesWhitespace() {
        assertEquals("", normalizeSearchQuery("   \t\n "))
        assertEquals("Turquoise Lake", normalizeSearchQuery("  Turquoise   \t Lake  "))
        val clean = "Turquoise Lake"
        assertEquals(clean, normalizeSearchQuery(clean))
    }

    @Test
    fun findPrefixMatchRangesAsciiFastPathHandlesOverlapsPunctuationAndCap() {
        assertEquals(
            listOf(0..3, 5..5, 10..11, 13..15),
            findPrefixMatchRanges("Camp-Hale_12 Elbert", "camp CAM h 12 elb"),
        )
        // Duplicate query tokens do not consume the 12-unique-token cap, while a 13th unique token is ignored.
        assertEquals(
            listOf(0..1),
            findPrefixMatchRanges("zz pass", "a a b c d e f g h i j k zz"),
        )
        assertTrue(findPrefixMatchRanges("zz pass", "a b c d e f g h i j k l zz").isEmpty())
        assertEquals(
            listOf("a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"),
            extractSearchTokens("A a B c d e f g h i j k l m"),
        )
    }

    @Test
    fun findPrefixMatchRangesHighlightsWordPrefixesAndDiacritics() {
        assertEquals(
            listOf(0..3, 10..12),
            findPrefixMatchRanges("Turquoise Lake", "turq lak"),
        )
        assertEquals(
            listOf(0..4),
            findPrefixMatchRanges("Cañon City", "canon"),
        )
        // Combining acute accent (NFD) stays attached to its base letter in the highlighted span.
        val nfd = "Cafe\u0301 Pass"
        assertEquals(
            listOf(0..4),
            findPrefixMatchRanges(nfd, "cafe"),
        )
        // Mid-word substrings are not highlighted (matches FTS5 word-prefix semantics).
        assertTrue(findPrefixMatchRanges("Turquoise Lake", "rqu").isEmpty())
        assertTrue(findPrefixMatchRanges("Leadville", "   ").isEmpty())
    }

    @Test
    fun formatPlaceDistanceBearingShowsDistanceAndCompassDirection() {
        val origin = GpsFix(latitude = 39.2500, longitude = -106.2900, timeEpochMs = 1_000L)
        val north = Place(name = "North Camp", category = "camp", longitude = -106.2900, latitude = 39.2600)
        val readout = formatPlaceDistanceBearing(origin, north)
        assertTrue("expected km and N in '$readout'", readout.contains("km") && readout.endsWith(" N"))

        val nearbyEast = Place(name = "Trailhead", category = "trailhead", longitude = -106.2860, latitude = 39.2500)
        val shortReadout = formatPlaceDistanceBearing(origin, nearbyEast)
        assertTrue("expected m and E in '$shortReadout'", shortReadout.contains("m") && shortReadout.endsWith(" E"))
    }

    @Test
    fun searchResultCacheEnforcesLruBoundsAndScopeIsolation() {
        val cache = SearchResultCache(maxEntries = 2)
        val p1 = listOf(Place("Leadville", "town", -106.29, 39.25))
        val p2 = listOf(Place("Turquoise Lake", "lake", -106.38, 39.27))
        val p3 = listOf(Place("Mosquito Pass", "pass", -106.18, 39.28))

        cache.put("pack-a", "  Leadville ", filterInBounds = false, results = p1)
        assertEquals(p1, cache.get("pack-a", "leadville", filterInBounds = false))
        assertNull(cache.get("pack-a", "leadville", filterInBounds = true))
        assertNull(cache.get("pack-b", "leadville", filterInBounds = false))

        cache.put("pack-a", "Turquoise", filterInBounds = false, results = p2)
        // Touch "leadville" so "turquoise" becomes the least recently used entry.
        assertEquals(p1, cache.get("pack-a", "Leadville", filterInBounds = false))

        cache.put("pack-a", "Mosquito", filterInBounds = false, results = p3)
        assertEquals(p1, cache.get("pack-a", "leadville", filterInBounds = false))
        assertEquals(p3, cache.get("pack-a", "mosquito", filterInBounds = false))
        assertNull(cache.get("pack-a", "turquoise", filterInBounds = false))

        cache.clear()
        assertNull(cache.get("pack-a", "leadville", filterInBounds = false))
    }
}
