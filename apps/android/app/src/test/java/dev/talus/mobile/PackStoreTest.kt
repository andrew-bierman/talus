package dev.talus.mobile

import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.execSQL
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

class PackStoreTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val mapPayload = "pmtiles-regional-payload-bytes".encodeToByteArray()

    @Test
    fun manifestValidationRejectsUnsafeAndMalformedInputs() {
        val searchBytes = createSearchDatabase(temporary.newFile("valid.sqlite"))
        val valid = manifestJson(title = "Leadville", mapBytes = mapPayload, searchBytes = searchBytes)
        val decoded = TripManifest.decode(valid.encodeToByteArray())
        assertEquals("Leadville", decoded.title)
        assertEquals(2, decoded.assets.size)
        assertEquals(mapPayload.size.toLong() + searchBytes.size.toLong(), decoded.totalBytes)
        assertEquals("ODbL-1.0", decoded.displayLicense)

        // Path traversal in filename
        assertThrows(IllegalArgumentException::class.java) {
            TripManifest.decode(valid.replace("search.sqlite", "../escape").encodeToByteArray())
        }
        // Non-PMTiles basemap format
        assertThrows(IllegalArgumentException::class.java) {
            val doc = JSONObject(valid)
            doc.getJSONObject("map").put("format", "geojson")
            TripManifest.decode(doc.toString().encodeToByteArray())
        }
        // Mismatched map digest vs files[0]
        assertThrows(IllegalArgumentException::class.java) {
            val doc = JSONObject(valid)
            doc.getJSONObject("map").put("sha256", "0".repeat(64))
            TripManifest.decode(doc.toString().encodeToByteArray())
        }
        // Invalid WGS84 bounds (west > east)
        assertThrows(IllegalArgumentException::class.java) {
            val doc = JSONObject(valid)
            doc.getJSONObject("map").put("bounds", org.json.JSONArray(listOf(-105.0, 39.0, -106.0, 40.0)))
            TripManifest.decode(doc.toString().encodeToByteArray())
        }
        // Missing/non-HTTP places source URL
        assertThrows(IllegalArgumentException::class.java) {
            val doc = JSONObject(valid)
            doc.getJSONObject("places").put("source", "file:///etc/passwd")
            TripManifest.decode(doc.toString().encodeToByteArray())
        }
        // Oversized manifest > 64 KiB
        assertThrows(IllegalArgumentException::class.java) {
            TripManifest.decode(ByteArray(MAX_MANIFEST_BYTES + 1) { ' '.code.toByte() })
        }
    }

    @Test
    fun rigDiscoveryResolvesPackServiceAndPreviewsMetadataWithoutDownloadingAssets() = runBlocking {
        val searchBytes = createSearchDatabase(temporary.newFile("preview.sqlite"))
        val manifestBody = manifestJson("Leadville Preview", mapPayload, searchBytes).encodeToByteArray()
        val assetRequested = AtomicBoolean(false)

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/health") { exchange ->
            val body = """{"status":"ready"}""".encodeToByteArray()
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.createContext("/api/library") { exchange ->
            val body = """
                {
                  "entries": [{
                    "id": "${digest(mapPayload)}",
                    "title": "Leadville Preview",
                    "bytes": ${mapPayload.size},
                    "sha256": "${digest(mapPayload)}",
                    "license": "ODbL-1.0",
                    "attribution": "© OpenStreetMap contributors",
                    "bounds": [-106.55, 39.13, -106.14, 39.40]
                  }],
                  "unavailable": [],
                  "services": {"PACK": "/custom-pack/manifest.json"}
                }
            """.trimIndent().encodeToByteArray()
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.createContext("/custom-pack/manifest.json") { exchange ->
            exchange.sendResponseHeaders(200, manifestBody.size.toLong())
            exchange.responseBody.use { it.write(manifestBody) }
        }
        server.createContext("/custom-pack/map.pmtiles") { exchange ->
            assetRequested.set(true)
            exchange.sendResponseHeaders(500, -1)
            exchange.close()
        }
        server.start()
        try {
            val packs = PackStore(temporary.newFolder("packs"))
            val preview = packs.inspect("http://127.0.0.1:${server.address.port}")
            assertEquals("Leadville Preview", preview.manifest.title)
            assertEquals(true, preview.rigReady)
            assertEquals("/custom-pack/manifest.json", preview.manifestUri.path)
            assertFalse(assetRequested.get())
            assertNull(packs.installed())
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun resumingInterruptedTransferPublishesOnlyVerifiedFiles() = runBlocking {
        val searchBytes = createSearchDatabase(temporary.newFile("resume.sqlite"))
        val manifestBody = manifestJson("Leadville", mapPayload, searchBytes).encodeToByteArray()
        val dropFirstMapAttempt = AtomicBoolean(true)
        val resumedRange = AtomicReference<String>()

        ServerSocket(0, 16, InetAddress.getByName("127.0.0.1")).use { listener ->
            val running = AtomicBoolean(true)
            val worker = thread(start = true) {
                while (running.get()) {
                    val socket = runCatching { listener.accept() }.getOrNull() ?: break
                    socket.use { client ->
                        val reader = BufferedReader(InputStreamReader(client.getInputStream(), Charsets.ISO_8859_1))
                        val requestLine = reader.readLine() ?: return@use
                        val path = requestLine.split(" ").getOrNull(1).orEmpty()
                        val headers = mutableMapOf<String, String>()
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                            val colon = line.indexOf(':')
                            if (colon > 0) {
                                headers[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
                            }
                        }
                        val out = client.getOutputStream()
                        when (path) {
                            "/trip-pack/manifest.json" -> {
                                out.write(
                                    ("HTTP/1.1 200 OK\r\nContent-Length: ${manifestBody.size}\r\nConnection: close\r\n\r\n")
                                        .encodeToByteArray(),
                                )
                                out.write(manifestBody)
                                out.flush()
                            }
                            "/trip-pack/map.pmtiles" -> {
                                val range = headers["range"]
                                val start = range?.removePrefix("bytes=")?.removeSuffix("-")?.toInt() ?: 0
                                if (start > 0) resumedRange.set(range)
                                val remaining = mapPayload.size - start
                                val status = if (start > 0) "206 Partial Content" else "200 OK"
                                val contentRange = if (start > 0) {
                                    "Content-Range: bytes $start-${mapPayload.size - 1}/${mapPayload.size}\r\n"
                                } else {
                                    ""
                                }
                                out.write(
                                    ("HTTP/1.1 $status\r\nETag: \"${digest(mapPayload)}\"\r\n$contentRange" +
                                        "Content-Length: $remaining\r\nConnection: close\r\n\r\n").encodeToByteArray(),
                                )
                                if (dropFirstMapAttempt.getAndSet(false)) {
                                    out.write(mapPayload, 0, 7)
                                    out.flush()
                                    // Close socket mid-body to simulate dropped Wi-Fi transfer immediately.
                                } else {
                                    out.write(mapPayload, start, remaining)
                                    out.flush()
                                }
                            }
                            "/trip-pack/search.sqlite" -> {
                                out.write(
                                    ("HTTP/1.1 200 OK\r\nETag: \"${digest(searchBytes)}\"\r\n" +
                                        "Content-Length: ${searchBytes.size}\r\nConnection: close\r\n\r\n").encodeToByteArray(),
                                )
                                out.write(searchBytes)
                                out.flush()
                            }
                        }
                    }
                }
            }
            try {
                val packs = PackStore(temporary.newFolder("resume-store"))
                val address = "http://127.0.0.1:${listener.localPort}/trip-pack/manifest.json"
                assertTrue(runCatching { packs.fetch(address) {} }.isFailure)
                assertNull(packs.installed())

                val installed = packs.fetch(address) {}
                assertEquals("bytes=7-", resumedRange.get())
                assertEquals("Leadville", packs.installed()?.manifest?.title)
                assertTrue(packs.verify(installed))
                assertArrayEquals(mapPayload, File(installed.directory, MAP_FILE).readBytes())
                assertArrayEquals(searchBytes, File(installed.directory, SEARCH_FILE).readBytes())
                assertFalse(File(installed.directory.parentFile, "${installed.directory.name}.partial").exists())
            } finally {
                running.set(false)
                listener.close()
                worker.join(2_000)
            }
        }
    }

    @Test
    fun corruptedTransferIsRejectedAndRetainsPriorVerifiedPack() = runBlocking {
        val searchBytes = createSearchDatabase(temporary.newFile("retain.sqlite"))
        val mapV1 = "verified-v1-basemap".encodeToByteArray()
        val mapV2 = "verified-v2-basemap-updated".encodeToByteArray()
        val corruptedMapV2 = "CORRUPT!-v2-basemap-updated".encodeToByteArray()
        assertEquals(mapV2.size, corruptedMapV2.size)

        val serveCorruptedV2 = AtomicBoolean(true)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/v1/manifest.json") { exchange ->
            val body = manifestJson("Leadville V1", mapV1, searchBytes).encodeToByteArray()
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.createContext("/v1/map.pmtiles") { exchange ->
            exchange.responseHeaders.add("ETag", "\"${digest(mapV1)}\"")
            exchange.sendResponseHeaders(200, mapV1.size.toLong())
            exchange.responseBody.use { it.write(mapV1) }
        }
        server.createContext("/v1/search.sqlite") { exchange ->
            exchange.responseHeaders.add("ETag", "\"${digest(searchBytes)}\"")
            exchange.sendResponseHeaders(200, searchBytes.size.toLong())
            exchange.responseBody.use { it.write(searchBytes) }
        }

        val v2ManifestBytes = manifestJson("Leadville V2", mapV2, searchBytes).encodeToByteArray()
        server.createContext("/v2/manifest.json") { exchange ->
            exchange.sendResponseHeaders(200, v2ManifestBytes.size.toLong())
            exchange.responseBody.use { it.write(v2ManifestBytes) }
        }
        server.createContext("/v2/map.pmtiles") { exchange ->
            exchange.responseHeaders.add("ETag", "\"${digest(mapV2)}\"")
            val payload = if (serveCorruptedV2.get()) corruptedMapV2 else mapV2
            exchange.sendResponseHeaders(200, payload.size.toLong())
            exchange.responseBody.use { it.write(payload) }
        }
        server.createContext("/v2/search.sqlite") { exchange ->
            exchange.responseHeaders.add("ETag", "\"${digest(searchBytes)}\"")
            exchange.sendResponseHeaders(200, searchBytes.size.toLong())
            exchange.responseBody.use { it.write(searchBytes) }
        }
        server.start()
        try {
            val root = temporary.newFolder("retain-store")
            val packs = PackStore(root)
            val port = server.address.port

            val v1 = packs.fetch("http://127.0.0.1:$port/v1/manifest.json") {}
            assertEquals("Leadville V1", packs.installed()?.manifest?.title)
            assertTrue(packs.verify(v1))

            // Attempt update to V2 while map.pmtiles has same-size SHA-256 corruption.
            val failed = runCatching { packs.fetch("http://127.0.0.1:$port/v2/manifest.json") {} }
            assertTrue(failed.isFailure)
            assertTrue(failed.exceptionOrNull()?.message.orEmpty().contains("SHA-256"))

            // Prior verified V1 pack must remain active and intact!
            val activeAfterFailure = packs.installed()
            assertNotNull(activeAfterFailure)
            assertEquals("Leadville V1", activeAfterFailure!!.manifest.title)
            assertArrayEquals(mapV1, File(activeAfterFailure.directory, MAP_FILE).readBytes())
            assertTrue(packs.verify(activeAfterFailure))

            // Retry V2 once server serves valid bytes; V2 activates cleanly.
            serveCorruptedV2.set(false)
            val v2 = packs.fetch("http://127.0.0.1:$port/v2/manifest.json") {}
            assertEquals("Leadville V2", packs.installed()?.manifest?.title)
            assertArrayEquals(mapV2, File(v2.directory, MAP_FILE).readBytes())
            assertTrue(packs.verify(v2))
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun sqliteSearchSupportsFtsPrefixAndRTreeBoundingBoxQueries() = runBlocking {
        val packRoot = temporary.newFolder("sqlite-pack")
        val packVersion = "a".repeat(64)
        val packDir = File(packRoot, packVersion).apply { mkdirs() }
        val searchFile = File(packDir, SEARCH_FILE)
        val searchBytes = createSearchDatabase(searchFile)
        val mapFile = File(packDir, MAP_FILE).apply { writeBytes(mapPayload) }
        val manifestBody = manifestJson("Leadville", mapPayload, searchBytes).encodeToByteArray()
        File(packDir, MANIFEST_FILE).writeBytes(manifestBody)
        File(packRoot, "active").writeText(packVersion)

        val store = PackStore(packRoot)
        val installed = store.installed()
        assertNotNull(installed)
        assertTrue(mapStyle(mapFile).contains("pmtiles://file:///"))

        // Unbounded FTS5 prefix search matches all 3 Leadville places (including distant outpost)
        val allLeadville = store.search(installed!!, "Lead")
        assertEquals(
            listOf("Leadville", "Leadville Ranger District", "Leadville Distant Outpost"),
            allLeadville.map { it.name },
        )

        // R-Tree spatial bounds filter excludes the distant outpost outside Lake County
        val coreBounds = GeoBounds(west = -106.40, south = 39.20, east = -106.20, north = 39.30)
        val boundedLeadville = store.search(installed, "Lead", coreBounds)
        assertEquals(
            listOf("Leadville", "Leadville Ranger District"),
            boundedLeadville.map { it.name },
        )

        // Multi-word prefix FTS5 match across name + category
        val ranger = store.search(installed, "lead rang", coreBounds)
        assertEquals(1, ranger.size)
        assertEquals("Leadville Ranger District", ranger.single().name)
    }

    @Test
    fun realLeadvillePilotPackVerifiesAndSearchesWhenPresent() = runBlocking {
        val configured = System.getenv("TALUS_PILOT_PACK_DIR")?.takeIf { it.isNotBlank() }?.let(::File)
        val pilotDir = (configured ?: File("../../../reference-data/pilot/leadville-trip")).canonicalFile
        if (!pilotDir.isDirectory) return@runBlocking

        val manifestBytes = File(pilotDir, MANIFEST_FILE).readBytes()
        val manifest = TripManifest.decode(manifestBytes)
        assertEquals("Leadville, Colorado", manifest.title)
        assertEquals(133, manifest.placeCount)

        val pack = InstalledPack(pilotDir, manifest)
        val store = PackStore(temporary.newFolder("pilot-verify"))
        assertTrue(store.verify(pack))

        val layers = pmtilesVectorLayers(File(pilotDir, MAP_FILE))
        assertTrue(layers.containsAll(listOf("earth", "water", "roads", "buildings")))

        val hits = store.search(pack, "Leadville", manifest.bounds)
        assertTrue(hits.isNotEmpty())
        assertTrue(hits.any { it.name.contains("Leadville", ignoreCase = true) })
        assertTrue(hits.all { manifest.bounds.contains(it.longitude, it.latitude) })
    }

    private fun createSearchDatabase(target: File): ByteArray {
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
                Triple("Leadville Distant Outpost", "camp site", -106.5200 to 39.3800),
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

    private fun manifestJson(title: String, mapBytes: ByteArray, searchBytes: ByteArray) = """
        {
          "version": 1,
          "map": {
            "id": "${digest(mapBytes)}",
            "title": "$title",
            "source": "https://build.protomaps.com/20261129.pmtiles",
            "attribution": "© OpenStreetMap contributors · Protomaps",
            "license": "ODbL-1.0",
            "bytes": ${mapBytes.size},
            "sha256": "${digest(mapBytes)}",
            "bounds": [-106.55, 39.13, -106.14, 39.40]
          },
          "places": {
            "count": 4,
            "source": "https://download.geofabrik.de/north-america/us/colorado.html",
            "license": "ODbL-1.0",
            "attribution": "© OpenStreetMap contributors"
          },
          "files": [
            {"name": "map.pmtiles", "bytes": ${mapBytes.size}, "sha256": "${digest(mapBytes)}"},
            {"name": "search.sqlite", "bytes": ${searchBytes.size}, "sha256": "${digest(searchBytes)}"}
          ]
        }
    """.trimIndent()

    private fun digest(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
