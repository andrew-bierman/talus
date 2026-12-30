package dev.talus.mobile

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder

class MapStyleBuilderTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun undrawableOverlayArchivesAreSkippedInFavorOfUsableSiblings() {
        val pack = temporary.newFolder("pack")
        File(pack, "blm.pmtiles").writeText("not a PMTiles archive")
        File(pack, "blm.geojson").writeText("""{"type":"FeatureCollection","features":[]}""")
        File(pack, "mvum.pmtiles").writeBytes(archive(tileType = 1, metadata = "{}")) // no vector_layers
        File(pack, "hillshade.pmtiles").writeBytes(archive(tileType = 1, metadata = "{}")) // not raster
        File(pack, "contours.pmtiles").writeBytes(archive(1, """{"vector_layers":[{"id":"contour"}]}"""))

        val overlays = discoverLocalOverlays(pack)
        assertEquals(
            mapOf(OverlayRole.PUBLIC_LANDS to "blm.geojson", OverlayRole.CONTOURS to "contours.pmtiles"),
            overlays.associate { it.role to it.file.name },
        )
        val contours = layers(mapStyle(File(pack, MAP_FILE), overlays = overlays)).getValue("overlay-contours-line")
        assertEquals("contour", contours.getString("source-layer"))
    }

    @Test
    fun styleNeverReadsAPmtilesArchiveAsGeoJson() {
        val file = temporary.newFile("land.pmtiles")
        val raster = LocalOverlayLayer(OverlayRole.PUBLIC_LANDS, file, isVectorPmtiles = false, isRasterPmtiles = true)
        val unknown = raster.copy(isRasterPmtiles = false)
        val unnamedLayer = raster.copy(isVectorPmtiles = true, isRasterPmtiles = false)
        for (overlay in listOf(raster, unknown, unnamedLayer)) {
            val style = JSONObject(mapStyle(temporary.root.resolve(MAP_FILE), overlays = listOf(overlay)))
            assertFalse(style.getJSONObject("sources").has("overlay-public-lands"))
        }
    }

    @Test
    fun rasterBasemapPackDrawsARasterLayer() {
        val map = temporary.newFile(MAP_FILE).apply { writeBytes(archive(tileType = 4, metadata = "{}")) }
        val style = JSONObject(mapStyle(map, MapLayerSettings(showBasemap = false)))
        assertEquals("raster", style.getJSONObject("sources").getJSONObject("pack").getString("type"))
        val packLayers = layers(style.toString()).values.filter { it.optString("source") == "pack" }
        assertEquals(listOf("raster"), packLayers.map { it.getString("type") })
        assertEquals("none", packLayers.single().getJSONObject("layout").getString("visibility"))
    }

    @Test
    fun hostilePmtilesHeadersYieldNoLayers() {
        val file = temporary.newFile("hostile.pmtiles")
        for ((offset, length) in listOf(Long.MAX_VALUE to 10L, 127L to Long.MAX_VALUE, -1L to 5L, 127L to 500_000L)) {
            file.writeBytes(archive(1, "{}").also { header ->
                ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN).putLong(24, offset).putLong(32, length)
            })
            assertTrue("$offset+$length", pmtilesVectorLayers(file).isEmpty())
        }
    }

    @Test
    fun pmtilesInfoCachesValidArchivesAndInvalidatesOnChange() {
        val file = temporary.newFile("cached.pmtiles")
        file.writeBytes(archive(tileType = 1, metadata = """{"vector_layers":[{"id":"roads"},{"id":"water"}]}"""))
        val first = pmtilesInfo(file)
        assertEquals(1, first.tileType)
        assertEquals(setOf("roads", "water"), first.vectorLayers)
        // Warm cache hit returns identical values.
        assertEquals(first, pmtilesInfo(file))

        // Replacing archive with different length/contents invalidates cache cleanly.
        file.writeBytes(archive(tileType = 4, metadata = "{}"))
        val updated = pmtilesInfo(file)
        assertEquals(4, updated.tileType)
        assertTrue(updated.vectorLayers.isEmpty())
    }

    @Test
    fun formatBytesAndBearingProduceExactAsciiOutput() {
        assertEquals("0 B", formatBytes(0L))
        assertEquals("999 B", formatBytes(999L))
        assertEquals("1 KB", formatBytes(1_000L))
        assertEquals("3 KB", formatBytes(2_500L))
        assertEquals("1.00 MB", formatBytes(1_000_000L))
        assertEquals("1.01 MB", formatBytes(1_005_000L))
        assertEquals("12.35 MB", formatBytes(12_345_678L))

        assertEquals("000° N", formatBearing(0.0))
        assertEquals("048° NE", formatBearing(48.2))
        assertEquals("000° N", formatBearing(359.6))
        assertEquals("270° W", formatBearing(-90.0))
        assertEquals("000° N", formatBearing(Double.NaN))
    }

    private fun layers(style: String): Map<String, JSONObject> {
        val array = JSONObject(style).getJSONArray("layers")
        return (0 until array.length()).map(array::getJSONObject).associateBy { it.getString("id") }
    }

    private fun archive(tileType: Int, metadata: String): ByteArray {
        val header = ByteArray(127)
        "PMTiles".encodeToByteArray().copyInto(header)
        header[7] = 3
        header[97] = 1 // uncompressed metadata
        header[99] = tileType.toByte()
        ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN).putLong(24, 127L).putLong(32, metadata.length.toLong())
        return header + metadata.encodeToByteArray()
    }
}
