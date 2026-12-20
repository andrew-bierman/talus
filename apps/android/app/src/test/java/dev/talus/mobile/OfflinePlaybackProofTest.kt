package dev.talus.mobile

import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.driver.bundled.SQLITE_OPEN_READONLY
import androidx.sqlite.execSQL
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.InetSocketAddress
import java.net.URI
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.GZIPOutputStream

class OfflinePlaybackProofTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun fullOfflinePlaybackLifecycleAcrossInterruptedTransferDisconnectAndColdRestart() = runBlocking {
        val mapBytes = makeLeadvillePmtilesArchive()
        val searchBytes = createLeadvilleSearchDatabase(temporary.newFile("leadville-seed.sqlite"))
        val manifestBytes = manifestJson("Leadville, Colorado", mapBytes, searchBytes).encodeToByteArray()
        val expectedPackId = sha256Hex(manifestBytes)
        val expectedBounds = GeoBounds(west = -106.55, south = 39.13, east = -106.14, north = 39.40)

        val interruptFirstMapAttempt = AtomicBoolean(true)
        val recordedMapRanges = CopyOnWriteArrayList<String>()
        val interruptAtByte = 64

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/health") { exchange ->
            val body = """{"status":"ready"}""".encodeToByteArray()
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.createContext("/api/library") { exchange ->
            val mapSha = sha256Hex(mapBytes)
            val body = """
                {
                  "entries": [{
                    "id": "$mapSha",
                    "title": "Leadville, Colorado",
                    "bytes": ${mapBytes.size},
                    "sha256": "$mapSha",
                    "license": "ODbL-1.0",
                    "attribution": "© OpenStreetMap contributors · Protomaps",
                    "bounds": [-106.55, 39.13, -106.14, 39.40]
                  }],
                  "unavailable": [],
                  "services": {"PACK": "/trip-pack/manifest.json"}
                }
            """.trimIndent().encodeToByteArray()
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.createContext("/trip-pack/manifest.json") { exchange ->
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, manifestBytes.size.toLong())
            exchange.responseBody.use { it.write(manifestBytes) }
        }
        server.createContext("/trip-pack/map.pmtiles") { exchange ->
            val range = exchange.requestHeaders.getFirst("Range")
            recordedMapRanges.add(range ?: "<none>")
            exchange.responseHeaders.add("ETag", "\"${sha256Hex(mapBytes)}\"")

            if (interruptFirstMapAttempt.getAndSet(false)) {
                // Use chunked transfer (responseLength = 0 -> contentLengthLong == -1L) and end stream early
                // after interruptAtByte bytes so PackStore persists partial bytes and rejects incomplete transfer.
                exchange.sendResponseHeaders(200, 0L)
                exchange.responseBody.use { out ->
                    out.write(mapBytes, 0, interruptAtByte)
                    out.flush()
                }
                return@createContext
            }

            val start = range?.removePrefix("bytes=")?.removeSuffix("-")?.toInt() ?: 0
            val remaining = mapBytes.size - start
            if (start > 0) {
                exchange.responseHeaders.add("Content-Range", "bytes $start-${mapBytes.size - 1}/${mapBytes.size}")
                exchange.sendResponseHeaders(206, remaining.toLong())
            } else {
                exchange.sendResponseHeaders(200, remaining.toLong())
            }
            exchange.responseBody.use { it.write(mapBytes, start, remaining) }
        }
        server.createContext("/trip-pack/search.sqlite") { exchange ->
            exchange.responseHeaders.add("ETag", "\"${sha256Hex(searchBytes)}\"")
            exchange.sendResponseHeaders(200, searchBytes.size.toLong())
            exchange.responseBody.use { it.write(searchBytes) }
        }
        server.start()

        val packsRoot = temporary.newFolder("offline-proof-packs")
        val rigBaseUrl = "http://127.0.0.1:${server.address.port}"
        val installed: InstalledPack

        try {
            // 1. Connect to the local rig API (/health, /api/library, /trip-pack/manifest.json).
            val apiClient = TalusApiClient()
            assertTrue(apiClient.getHealth(URI(rigBaseUrl)).isReady)
            val library = apiClient.getLibrary(URI(rigBaseUrl))
            assertEquals(1, library.entries.size)
            assertEquals("Leadville, Colorado", library.entries.single().title)
            assertEquals("/trip-pack/manifest.json", library.services["PACK"])

            val onlineStore = PackStore(packsRoot, apiClient = apiClient)
            val preview = onlineStore.inspect(rigBaseUrl)
            assertEquals("Leadville, Colorado", preview.manifest.title)
            assertEquals(true, preview.rigReady)

            // 2. Attempt transfer; first attempt drops mid-stream and must not activate or publish destination.
            val firstAttempt = runCatching { onlineStore.fetch(rigBaseUrl) {} }
            assertTrue("Expected interrupted transfer to fail", firstAttempt.isFailure)
            assertNull(onlineStore.installed())
            assertFalse(File(packsRoot, expectedPackId).exists())
            assertTrue(File(packsRoot, "$expectedPackId.partial").isDirectory)
            assertEquals(interruptAtByte.toLong(), File(packsRoot, "$expectedPackId.partial/$MAP_FILE").length())

            // 3. Resume via HTTP Range, verify SHA-256 digests, and activate atomically.
            val progressReports = mutableListOf<TransferProgress>()
            installed = onlineStore.fetch(rigBaseUrl) { progressReports.add(it) }
            assertEquals(expectedPackId, installed.id)
            assertEquals("Leadville, Colorado", installed.manifest.title)
            assertEquals(listOf("<none>", "bytes=$interruptAtByte-"), recordedMapRanges.toList())
            assertTrue(progressReports.isNotEmpty())
            assertFalse(File(packsRoot, "$expectedPackId.partial").exists())
            assertTrue(onlineStore.verify(installed))
        } finally {
            // 4. Stop HttpServer completely to simulate disconnecting from the rig and WAN.
            server.stop(0)
        }

        // 5. Cold-restart with a brand-new PackStore on the same directory and verify offline playback.
        val offlineStore = PackStore(packsRoot)
        val restored = offlineStore.installed()
        assertNotNull(restored)
        assertEquals(installed.id, restored!!.id)
        assertEquals("Leadville, Colorado", restored.manifest.title)
        assertTrue(restored.isActive)
        assertTrue(offlineStore.verify(restored))

        val mapFile = File(restored.directory, MAP_FILE)
        val searchFile = File(restored.directory, SEARCH_FILE)
        assertArrayEquals(mapBytes, mapFile.readBytes())
        assertArrayEquals(searchBytes, searchFile.readBytes())

        // 6. Parse on-disk PMTiles v3 binary header (magic, version, tileType, zoom range, Leadville bounds, vector layers).
        val rawHeader = mapFile.inputStream().use { input ->
            ByteArray(127).also { buf -> assertEquals(127, input.read(buf)) }
        }
        assertEquals("PMTiles", rawHeader.copyOfRange(0, 7).decodeToString())
        assertEquals(3, rawHeader[7].toInt())
        assertEquals(1, pmtilesTileType(mapFile))
        assertEquals(0, rawHeader[100].toInt() and 0xff)
        assertEquals(14, rawHeader[101].toInt() and 0xff)

        val headerBuf = ByteBuffer.wrap(rawHeader).order(ByteOrder.LITTLE_ENDIAN)
        val headerBounds = GeoBounds(
            west = headerBuf.getInt(102) / 1e7,
            south = headerBuf.getInt(106) / 1e7,
            east = headerBuf.getInt(110) / 1e7,
            north = headerBuf.getInt(114) / 1e7,
        )
        assertEquals(expectedBounds, headerBounds)
        assertEquals(setOf("earth", "water", "roads"), pmtilesVectorLayers(mapFile))

        val styleJson = mapStyle(mapFile)
        val styleDoc = JSONObject(styleJson)
        assertEquals(8, styleDoc.getInt("version"))
        assertTrue(styleDoc.getJSONObject("sources").getJSONObject("pack").getString("url").startsWith("pmtiles://file:///"))
        assertFalse(styleJson.contains("http://"))
        assertFalse(styleJson.contains("https://"))

        val styleLayers = styleDoc.getJSONArray("layers")
        val packSourceLayers = (0 until styleLayers.length())
            .map { styleLayers.getJSONObject(it) }
            .filter { it.optString("source") == "pack" }
            .mapNotNull { it.optString("source-layer").takeIf(String::isNotBlank) }
            .toSet()
        assertEquals(setOf("earth", "water", "roads"), packSourceLayers)

        // 7. Verify local search.sqlite schema/integrity and return Leadville offline with zero network access.
        BundledSQLiteDriver().open(searchFile.absolutePath, SQLITE_OPEN_READONLY).use { conn ->
            conn.prepare("PRAGMA user_version").use { stmt ->
                assertTrue(stmt.step())
                assertEquals(1L, stmt.getLong(0))
            }
            conn.prepare("PRAGMA quick_check").use { stmt ->
                assertTrue(stmt.step())
                assertEquals("ok", stmt.getText(0).lowercase())
            }
        }

        val hits = offlineStore.search(restored, "Leadville")
        assertTrue(hits.isNotEmpty())
        assertTrue(hits.any { it.name == "Leadville" && it.category == "town" })
        assertTrue(hits.any { it.name == "Leadville South Pass" })

        val boundedHits = offlineStore.search(restored, "Leadville", expectedBounds)
        assertTrue(boundedHits.any { it.name == "Leadville" })
        assertFalse(boundedHits.any { it.name == "Leadville South Pass" })
        assertTrue(boundedHits.all { expectedBounds.contains(it.longitude, it.latitude) })
        assertFalse(boundedHits.any { it.name == "Twin Lakes" })
    }

    @Test
    fun offlineSyncFailurePreservesVerifiedLeadvillePackAcrossColdRestart() = runBlocking {
        val mapBytes = makeLeadvillePmtilesArchive()
        val searchBytes = createLeadvilleSearchDatabase(temporary.newFile("offline-retain.sqlite"))
        val manifestBytes = manifestJson("Leadville, Colorado", mapBytes, searchBytes).encodeToByteArray()

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/trip-pack/manifest.json") { exchange ->
            exchange.sendResponseHeaders(200, manifestBytes.size.toLong())
            exchange.responseBody.use { it.write(manifestBytes) }
        }
        server.createContext("/trip-pack/map.pmtiles") { exchange ->
            exchange.responseHeaders.add("ETag", "\"${sha256Hex(mapBytes)}\"")
            exchange.sendResponseHeaders(200, mapBytes.size.toLong())
            exchange.responseBody.use { it.write(mapBytes) }
        }
        server.createContext("/trip-pack/search.sqlite") { exchange ->
            exchange.responseHeaders.add("ETag", "\"${sha256Hex(searchBytes)}\"")
            exchange.sendResponseHeaders(200, searchBytes.size.toLong())
            exchange.responseBody.use { it.write(searchBytes) }
        }
        server.start()

        val packsRoot = temporary.newFolder("offline-retain-packs")
        val manifestUrl = "http://127.0.0.1:${server.address.port}/trip-pack/manifest.json"
        val initialInstalled = try {
            PackStore(packsRoot).fetch(manifestUrl) {}
        } finally {
            server.stop(0)
        }

        // Attempt sync while disconnected from rig; must fail cleanly without disturbing active pack.
        val offlineStore = PackStore(packsRoot)
        val syncAttempt = runCatching { offlineStore.fetch(manifestUrl) {} }
        assertTrue("Expected offline sync attempt to fail after server stopped", syncAttempt.isFailure)

        // Fresh cold-start PackStore must still load, verify, and query Leadville offline.
        val restartedStore = PackStore(packsRoot)
        val preserved = restartedStore.installed()
        assertNotNull(preserved)
        assertEquals(initialInstalled.id, preserved!!.id)
        assertEquals("Leadville, Colorado", preserved.manifest.title)
        assertTrue(restartedStore.verify(preserved))

        val places = restartedStore.search(preserved, "Leadville")
        assertTrue(places.any { it.name == "Leadville" && it.category == "town" })
    }

    private fun makeLeadvillePmtilesArchive(): ByteArray {
        val tileData = byteArrayOf(0x1a, 0x09, 0x78, 0x02, 0x0a, 0x05, 0x65, 0x61, 0x72, 0x74, 0x68)
        val rootDir = gzip(byteArrayOf(1, 0, tileData.size.toByte(), 1, 0))
        val metadata = gzip("""{"vector_layers":[{"id":"earth"},{"id":"water"},{"id":"roads"}]}""".encodeToByteArray())

        val rootDirOffset = 127L
        val metadataOffset = rootDirOffset + rootDir.size
        val tileDataOffset = metadataOffset + metadata.size

        val header = ByteArray(127)
        "PMTiles".encodeToByteArray().copyInto(header, 0)
        header[7] = 3

        val buf = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
        buf.putLong(8, rootDirOffset)
        buf.putLong(16, rootDir.size.toLong())
        buf.putLong(24, metadataOffset)
        buf.putLong(32, metadata.size.toLong())
        buf.putLong(40, 0L)
        buf.putLong(48, 0L)
        buf.putLong(56, tileDataOffset)
        buf.putLong(64, tileData.size.toLong())
        buf.putLong(72, 1L)
        buf.putLong(80, 1L)
        buf.putLong(88, 1L)

        header[96] = 1 // clustered
        header[97] = 2 // internal compression: gzip
        header[98] = 1 // tile compression: none
        header[99] = 1 // tile type: MVT
        header[100] = 0 // minZoom
        header[101] = 14 // maxZoom

        // Leadville bounds [-106.55, 39.13, -106.14, 39.40] in E7 signed Int32.
        buf.putInt(102, -1_065_500_000)
        buf.putInt(106, 391_300_000)
        buf.putInt(110, -1_061_400_000)
        buf.putInt(114, 394_000_000)
        header[118] = 11
        buf.putInt(119, -1_062_925_000)
        buf.putInt(123, 392_508_000)

        return ByteArrayOutputStream().apply {
            write(header)
            write(rootDir)
            write(metadata)
            write(tileData)
        }.toByteArray()
    }

    private fun gzip(bytes: ByteArray): ByteArray = ByteArrayOutputStream().use { out ->
        GZIPOutputStream(out).use { it.write(bytes) }
        out.toByteArray()
    }

    private fun createLeadvilleSearchDatabase(target: File): ByteArray {
        if (target.exists()) target.delete()
        BundledSQLiteDriver().open(target.absolutePath).use { conn ->
            conn.execSQL("PRAGMA user_version = 1")
            conn.execSQL(
                """
                CREATE TABLE places (
                  id INTEGER PRIMARY KEY,
                  name TEXT NOT NULL,
                  category TEXT NOT NULL,
                  longitude REAL NOT NULL,
                  latitude REAL NOT NULL
                )
                """.trimIndent(),
            )
            conn.execSQL(
                "CREATE VIRTUAL TABLE place_search USING fts5(name, category, content='places', content_rowid='id', prefix='2 3')",
            )
            conn.execSQL("CREATE VIRTUAL TABLE place_bounds USING rtree(id, west, east, south, north)")

            val rows = listOf(
                Triple("Leadville", "town", -106.2925 to 39.2508),
                Triple("Leadville Ranger District", "information", -106.2861 to 39.2422),
                Triple("Leadville Campground", "camp site", -106.4000 to 39.2100),
                Triple("Leadville South Pass", "mountain pass", -106.7000 to 39.0200),
                Triple("Twin Lakes", "water", -106.3817 to 39.0825),
            )
            for ((name, category, coords) in rows) {
                conn.prepare("INSERT INTO places(name, category, longitude, latitude) VALUES (?, ?, ?, ?)").use { stmt ->
                    stmt.bindText(1, name)
                    stmt.bindText(2, category)
                    stmt.bindDouble(3, coords.first)
                    stmt.bindDouble(4, coords.second)
                    stmt.step()
                }
            }
            conn.execSQL("INSERT INTO place_search(place_search) VALUES ('rebuild')")
            conn.execSQL("INSERT INTO place_bounds SELECT id, longitude, longitude, latitude, latitude FROM places")
        }
        return target.readBytes()
    }

    private fun manifestJson(title: String, mapBytes: ByteArray, searchBytes: ByteArray): String = """
        {
          "version": 1,
          "map": {
            "id": "${sha256Hex(mapBytes)}",
            "title": "$title",
            "source": "https://build.protomaps.com/20261129.pmtiles",
            "attribution": "© OpenStreetMap contributors · Protomaps",
            "license": "ODbL-1.0",
            "bytes": ${mapBytes.size},
            "sha256": "${sha256Hex(mapBytes)}",
            "bounds": [-106.55, 39.13, -106.14, 39.40]
          },
          "places": {
            "count": 5,
            "source": "https://download.geofabrik.de/north-america/us/colorado.html",
            "license": "ODbL-1.0",
            "attribution": "© OpenStreetMap contributors"
          },
          "files": [
            {"name": "map.pmtiles", "bytes": ${mapBytes.size}, "sha256": "${sha256Hex(mapBytes)}"},
            {"name": "search.sqlite", "bytes": ${searchBytes.size}, "sha256": "${sha256Hex(searchBytes)}"}
          ]
        }
    """.trimIndent()

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
