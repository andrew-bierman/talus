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

    @Test
    fun multiPackManagerInstallsListsSwitchesPersistsAndDeletesCleanly() = runBlocking {
        val searchBytes = createSearchDatabase(temporary.newFile("multipack.sqlite"))
        val leadvilleMap = "pmtiles-leadville-pack".encodeToByteArray()
        val sanJuansMap = "pmtiles-san-juans-alpine-loop-pack".encodeToByteArray()
        val moabMap = "pmtiles-moab-slickrock-pack".encodeToByteArray()

        val leadvilleManifest = manifestJson("Leadville, Colorado", leadvilleMap, searchBytes).encodeToByteArray()
        val sanJuansManifest = manifestJson("San Juan Mountains, CO", sanJuansMap, searchBytes).encodeToByteArray()
        val moabManifest = manifestJson("Moab, Utah", moabMap, searchBytes).encodeToByteArray()

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        fun mountPack(prefix: String, manifest: ByteArray, map: ByteArray) {
            server.createContext("$prefix/manifest.json") { ex ->
                ex.sendResponseHeaders(200, manifest.size.toLong())
                ex.responseBody.use { it.write(manifest) }
            }
            server.createContext("$prefix/map.pmtiles") { ex ->
                ex.responseHeaders.add("ETag", "\"${digest(map)}\"")
                ex.sendResponseHeaders(200, map.size.toLong())
                ex.responseBody.use { it.write(map) }
            }
            server.createContext("$prefix/search.sqlite") { ex ->
                ex.responseHeaders.add("ETag", "\"${digest(searchBytes)}\"")
                ex.sendResponseHeaders(200, searchBytes.size.toLong())
                ex.responseBody.use { it.write(searchBytes) }
            }
        }
        mountPack("/packs/leadville", leadvilleManifest, leadvilleMap)
        mountPack("/packs/san-juans", sanJuansManifest, sanJuansMap)
        mountPack("/packs/moab", moabManifest, moabMap)
        server.createContext("/health") { ex ->
            val body = """{"status":"ready"}""".encodeToByteArray()
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.createContext("/api/packs") { ex ->
            val body = """
                {
                  "packs": [
                    {"id":"leadville","name":"Leadville, Colorado","bounds":[-106.55,39.13,-106.14,39.40],"bytes":${leadvilleMap.size + searchBytes.size},"placeCount":4,"manifestUrl":"/packs/leadville/manifest.json","signed":true},
                    {"id":"san-juans","name":"San Juan Mountains, CO","bounds":[-107.90,37.75,-107.35,38.10],"bytes":${sanJuansMap.size + searchBytes.size},"placeCount":4,"manifestUrl":"/packs/san-juans/manifest.json","signed":false},
                    {"id":"moab","name":"Moab, Utah","bounds":[-109.75,38.45,-109.35,38.75],"bytes":${moabMap.size + searchBytes.size},"placeCount":4,"manifestUrl":"/packs/moab/manifest.json","signed":false}
                  ]
                }
            """.trimIndent().encodeToByteArray()
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val port = server.address.port
            val root = temporary.newFolder("multi-packs")
            val store = PackStore(root)

            val preview = store.inspect("http://127.0.0.1:$port/packs/leadville/manifest.json")
            assertEquals(3, preview.availableRigPacks.size)
            assertEquals("San Juan Mountains, CO", preview.availableRigPacks[1].name)

            val pLeadville = store.fetch("http://127.0.0.1:$port/packs/leadville/manifest.json") {}
            val pSanJuans = store.fetch("http://127.0.0.1:$port/packs/san-juans/manifest.json") {}
            val pMoab = store.fetch("http://127.0.0.1:$port/packs/moab/manifest.json") {}

            val installed = store.listInstalled()
            assertEquals(3, installed.size)
            assertEquals(pMoab.id, installed.first().id)
            assertTrue(installed.first().isActive)
            assertTrue(installed.all { it.verified && it.diskBytes > searchBytes.size })

            // Switch active pack back to Leadville and confirm cold-start PackStore retains selection
            val switched = store.activate(pLeadville.id)
            assertEquals("Leadville, Colorado", switched.manifest.title)
            assertTrue(switched.isActive)
            assertEquals("Leadville, Colorado", PackStore(root).installed()?.manifest?.title)

            // Reject unsafe pack IDs
            assertThrows(IllegalArgumentException::class.java) { store.activate("../escape") }
            assertThrows(IllegalArgumentException::class.java) { store.delete("../escape") }
            assertThrows(IllegalArgumentException::class.java) { store.activate("active") }

            // Tampering with an inactive pack blocks activation via SHA-256 check
            val moabMapFile = File(pMoab.directory, MAP_FILE)
            val validMoabBytes = moabMapFile.readBytes()
            moabMapFile.writeBytes("TAMPERED-MOAB-PACK-BYTES!!".encodeToByteArray())
            assertThrows(IllegalArgumentException::class.java) { store.activate(pMoab.id) }
            moabMapFile.writeBytes(validMoabBytes)

            // Deleting active pack promotes next verified pack automatically
            val fallbackAfterDelete = store.delete(pLeadville.id)
            assertNotNull(fallbackAfterDelete)
            assertFalse(pLeadville.directory.exists())
            assertEquals(2, store.listInstalled().size)
            assertTrue(fallbackAfterDelete!!.id in setOf(pSanJuans.id, pMoab.id))
            assertEquals(fallbackAfterDelete.id, PackStore(root).installed()?.id)

            // Deleting remaining packs clears active pointer cleanly
            store.delete(pSanJuans.id)
            val afterLast = store.delete(pMoab.id)
            assertNull(afterLast)
            assertNull(store.installed())
            assertTrue(store.listInstalled().isEmpty())
            assertFalse(File(root, "active").exists())
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun trackRecorderSerializesValidGpx11ComputesHaversineAndReloadsOffline() {
        val tracksDir = temporary.newFolder("gpx-tracks")
        val recorder = TrackRecorder(tracksDir)
        assertFalse(recorder.isRecording)

        recorder.start("Leadville & Mosquito Pass")
        assertTrue(recorder.isRecording)

        val fixes = listOf(
            GpsFix(39.2508, -106.2925, elevationMeters = 3094.0, timeEpochMs = 1_764_500_000_000L),
            GpsFix(39.2508, -106.2925, elevationMeters = 3094.0, timeEpochMs = 1_764_500_002_000L), // duplicate coord ignored
            GpsFix(39.2540, -106.2990, elevationMeters = 3105.5, timeEpochMs = 1_764_500_030_000L),
            GpsFix(39.2575, -106.3065, elevationMeters = 3118.0, timeEpochMs = 1_764_500_060_000L),
            GpsFix(39.2610, -106.3140, elevationMeters = 3132.2, timeEpochMs = 1_764_500_090_000L),
        )
        for (fix in fixes) {
            recorder.recordFix(fix)
        }

        assertEquals(4, recorder.pointCount)
        val distance = recorder.distanceMeters
        // 39.2508,-106.2925 -> 39.2610,-106.3140 is ~2.18 km
        assertTrue("Expected ~2.18 km trail distance, got $distance m", distance in 2_100.0..2_260.0)
        assertTrue(formatDistance(distance).contains("km"))
        assertTrue(formatDistance(distance).contains("mi"))

        val saved = recorder.stopAndSave(now = java.time.Instant.parse("2026-12-09T21:00:00Z"))
        assertFalse(recorder.isRecording)
        assertTrue(saved.file.isFile)
        assertEquals(4, saved.pointCount)

        val xml = saved.file.readText()
        assertTrue(xml.startsWith("<?xml version=\"1.0\" encoding=\"UTF-8\"?>"))
        assertTrue(xml.contains("xmlns=\"http://www.topografix.com/GPX/1/1\""))
        assertTrue(xml.contains("version=\"1.1\""))
        assertTrue(xml.contains("<name>Leadville &amp; Mosquito Pass</name>"))
        assertTrue(xml.contains("<ele>3094.0</ele>"))
        assertTrue(xml.contains("<trkpt lat=\"39.261000\" lon=\"-106.314000\">"))

        // Cold-restart reload from disk
        val reloaded = TrackRecorder(tracksDir).listSavedTracks()
        assertEquals(1, reloaded.size)
        val restored = reloaded.single()
        assertEquals("Leadville & Mosquito Pass", restored.name)
        assertEquals(4, restored.pointCount)
        val points = TrackRecorder(tracksDir).loadTrack(restored).segments.single()
        assertEquals(39.2508, points.first().latitude, 1e-6)
        assertEquals(-106.3140, points.last().longitude, 1e-6)
        assertEquals(3132.2, points.last().elevationMeters ?: 0.0, 0.1)
        assertEquals(distance, restored.distanceMeters, 0.5)

        assertThrows(IllegalArgumentException::class.java) {
            recorder.deleteTrack("../escape")
        }

        assertTrue(recorder.deleteTrack(restored.id))
        assertTrue(TrackRecorder(tracksDir).listSavedTracks().isEmpty())
    }

    @Test
    fun localOverlayDiscoveryAndNightCabinMapStyleWireSourcesAndVisibility() {
        val packDir = temporary.newFolder("overlay-pack")
        val sharedOverlays = temporary.newFolder("shared-overlays")
        val basemap = File(packDir, MAP_FILE).apply { writeBytes(syntheticPmtilesHeader(tileType = 1)) }

        // Create raster PMTiles v3 header for hillshade (tileType = 2 = PNG) + GeoJSON overlays
        File(packDir, "hillshade.pmtiles").writeBytes(syntheticPmtilesHeader(tileType = 2))
        File(packDir, "mvum.geojson").writeText("""{"type":"FeatureCollection","features":[]}""")
        File(sharedOverlays, "blm.geojson").writeText("""{"type":"FeatureCollection","features":[]}""")
        File(sharedOverlays, "contours.geojson").writeText("""{"type":"FeatureCollection","features":[]}""")

        val overlays = discoverLocalOverlays(packDir, sharedOverlays)
        assertEquals(
            setOf(OverlayRole.HILLSHADE, OverlayRole.PUBLIC_LANDS, OverlayRole.MVUM_ROADS, OverlayRole.CONTOURS),
            overlays.map { it.role }.toSet(),
        )
        assertTrue(overlays.first { it.role == OverlayRole.HILLSHADE }.isRasterPmtiles)
        assertTrue(overlays.first { it.role == OverlayRole.MVUM_ROADS }.isGeoJson)

        val fix = GpsFix(39.2508, -106.2925, elevationMeters = 3094.0)
        val nightSettings = MapLayerSettings(
            theme = MapTheme.NIGHT_CABIN,
            showBasemap = false,
            showGpsAndTracks = true,
            enabledOverlays = setOf(OverlayRole.HILLSHADE, OverlayRole.MVUM_ROADS),
        )
        val savedPin = Waypoint(
            id = "wp-1",
            name = "Turquoise Camp",
            latitude = 39.2660,
            longitude = -106.3720,
            category = WaypointCategory.CAMP,
        )
        val styleDoc = JSONObject(
            mapStyle(
                file = basemap,
                settings = nightSettings,
                overlays = overlays,
                selectedPlace = Place("Leadville", "town", -106.2925, 39.2508),
                gpsFix = fix,
                waypoints = listOf(savedPin),
                activeWaypointId = savedPin.id,
            ),
        )
        assertEquals(8, styleDoc.getInt("version"))
        val sources = styleDoc.getJSONObject("sources")
        assertTrue(sources.has("overlay-hillshade"))
        assertTrue(sources.has("overlay-public-lands"))
        assertTrue(sources.has("overlay-mvum"))
        assertTrue(sources.has(GPS_LOCATION_SOURCE))
        assertTrue(sources.has(ACTIVE_TRACK_SOURCE))
        assertTrue(sources.has(SAVED_TRACK_SOURCE))
        assertTrue(sources.has(WAYPOINTS_SOURCE))

        val layers = styleDoc.getJSONArray("layers")
        val layerById = (0 until layers.length())
            .map { layers.getJSONObject(it) }
            .associateBy { it.getString("id") }

        assertEquals("#0B0E13", layerById.getValue("ground").getJSONObject("paint").getString("background-color"))
        val daylightDoc = JSONObject(mapStyle(file = basemap, settings = MapLayerSettings(theme = MapTheme.DAYLIGHT)))
        assertEquals(
            "#F5F5F2",
            daylightDoc.getJSONArray("layers").getJSONObject(0).getJSONObject("paint").getString("background-color"),
        )
        assertEquals("none", layerById.getValue("roads-line").getJSONObject("layout").getString("visibility"))
        assertEquals("visible", layerById.getValue("overlay-hillshade-raster").getJSONObject("layout").getString("visibility"))
        assertEquals("none", layerById.getValue("overlay-public-lands-fill").getJSONObject("layout").getString("visibility"))
        assertEquals("visible", layerById.getValue("overlay-mvum-line").getJSONObject("layout").getString("visibility"))
        assertEquals("visible", layerById.getValue("gps-blue-dot").getJSONObject("layout").getString("visibility"))
        assertEquals("visible", layerById.getValue("saved-track-line").getJSONObject("layout").getString("visibility"))
        assertEquals("visible", layerById.getValue("waypoints-circle").getJSONObject("layout").getString("visibility"))
        assertEquals("visible", layerById.getValue("waypoints-halo").getJSONObject("layout").getString("visibility"))
    }

    @Test
    fun waypointStorePersistsCategoriesExportsValidGpx11AndQuarantinesCorruptFile() {
        val waypointsDir = temporary.newFolder("waypoints-store")
        val exportsDir = temporary.newFolder("waypoints-exports")
        val store = WaypointStore(waypointsDir)
        assertTrue(store.list().isEmpty())

        assertThrows(IllegalArgumentException::class.java) {
            store.exportGpx(exportsDir)
        }

        val t1 = java.time.Instant.parse("2026-12-15T18:00:00Z")
        val t2 = java.time.Instant.parse("2026-12-15T18:05:00Z")
        val t3 = java.time.Instant.parse("2026-12-15T18:10:00Z")

        val camp = store.add(
            name = "Camp & <Creek> \"Ridge\"",
            latitude = 39.2612,
            longitude = -106.3145,
            category = WaypointCategory.CAMP,
            note = "Flat tent pad & clean 'spring'",
            elevationMeters = 3132.4,
            now = t1,
        )
        val autoNamedWater = store.add(
            name = "   ",
            latitude = 39.2540,
            longitude = -106.2990,
            category = WaypointCategory.WATER,
            note = "Filter before drinking",
            now = t2,
        )
        val hazard = store.add(
            name = "Washout Rockfall",
            latitude = 39.2575,
            longitude = -106.3065,
            category = WaypointCategory.HAZARD,
            now = t3,
        )
        assertEquals("Water 1", autoNamedWater.name)

        // Reload via fresh WaypointStore instance (cold restart) — sorted newest first
        val reloaded = WaypointStore(waypointsDir).list()
        assertEquals(listOf(hazard.id, autoNamedWater.id, camp.id), reloaded.map { it.id })
        assertEquals(WaypointCategory.CAMP, reloaded.last().category)
        assertEquals("Flat tent pad & clean 'spring'", reloaded.last().note)
        assertEquals(3132.4, reloaded.last().elevationMeters ?: 0.0, 0.01)

        // GeoJSON carries category color hex and active target boolean
        val geoJson = JSONObject(waypointsGeoJson(reloaded, activeId = camp.id))
        assertEquals("FeatureCollection", geoJson.getString("type"))
        val features = geoJson.getJSONArray("features")
        assertEquals(3, features.length())
        val campProps = (0 until features.length())
            .map { features.getJSONObject(it).getJSONObject("properties") }
            .first { it.getString("id") == camp.id }
        assertTrue(campProps.getBoolean("active"))
        assertEquals("#34C759", campProps.getString("color"))

        // Export valid GPX 1.1 XML and parse via DOM parser (with XXE disabled)
        val exported = store.exportGpx(exportsDir, now = java.time.Instant.parse("2026-12-15T19:00:00Z"))
        assertTrue(exported.isFile)
        assertEquals("talus-waypoints-20261215-190000.gpx", exported.name)
        val xml = exported.readText()
        assertTrue(xml.contains("xmlns=\"http://www.topografix.com/GPX/1/1\""))
        assertTrue(xml.contains("<name>Camp &amp; &lt;Creek&gt; &quot;Ridge&quot;</name>"))
        assertTrue(xml.contains("<desc>Flat tent pad &amp; clean &apos;spring&apos;</desc>"))
        assertTrue(xml.contains("<type>Camp</type>"))
        assertTrue(xml.contains("<type>Water</type>"))
        assertTrue(xml.contains("<type>Hazard</type>"))
        assertTrue(xml.contains("<ele>3132.4</ele>"))

        val dbf = javax.xml.parsers.DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = true
            setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
        }
        val doc = dbf.newDocumentBuilder().parse(exported)
        val wpts = doc.getElementsByTagNameNS("http://www.topografix.com/GPX/1/1", "wpt")
        assertEquals(3, wpts.length)

        // Delete & verify persistence
        assertTrue(store.delete(autoNamedWater.id))
        assertFalse(store.delete("non-existent"))
        assertEquals(2, WaypointStore(waypointsDir).list().size)

        // Bounds validation
        assertThrows(IllegalArgumentException::class.java) {
            store.add("Invalid Lat", latitude = 95.0, longitude = -106.0)
        }

        // Corrupt JSON recovery preserves unreadable file aside rather than crashing or losing it silently
        File(waypointsDir, "waypoints.json").writeText("{corrupt-json")
        assertTrue(WaypointStore(waypointsDir).list().isEmpty())
        assertTrue(waypointsDir.listFiles().orEmpty().any { it.name.startsWith("waypoints.json.corrupt-") })
    }

    @Test
    fun navigationBearingAndDistanceComputeTrueCompassHeadings() {
        // Cardinal true bearings from Leadville (39.2508, -106.2925)
        assertEquals(0.0, initialBearingDegrees(39.2508, -106.2925, 40.2508, -106.2925), 1e-3)
        assertEquals("000° N", formatBearing(initialBearingDegrees(39.2508, -106.2925, 40.2508, -106.2925)))

        assertEquals(180.0, initialBearingDegrees(39.2508, -106.2925, 38.2508, -106.2925), 1e-3)
        assertEquals("180° S", formatBearing(initialBearingDegrees(39.2508, -106.2925, 38.2508, -106.2925)))

        // Along the equator, due East and due West are exact 090° and 270°
        assertEquals(90.0, initialBearingDegrees(0.0, -106.0, 0.0, -105.0), 1e-3)
        assertEquals("090° E", formatBearing(90.0))
        assertEquals(270.0, initialBearingDegrees(0.0, -106.0, 0.0, -107.0), 1e-3)
        assertEquals("270° W", formatBearing(270.0))

        // Antimeridian crossing eastward (179.9° E -> -179.9° W)
        assertEquals(90.0, initialBearingDegrees(0.0, 179.9, 0.0, -179.9), 1e-3)

        // Wrap-around near 360° rounds cleanly to 000° N, never "360° N"
        assertEquals("000° N", formatBearing(359.7))
        assertEquals("NW", compassPoint(315.0))
        assertEquals("NNE", compassPoint(22.5))

        // Live GPS fix -> Leadville northwest trail camp readout
        val fix = GpsFix(latitude = 39.2508, longitude = -106.2925, elevationMeters = 3094.0)
        val target = Waypoint(
            id = "wp-camp",
            name = "Turquoise Ridge",
            latitude = 39.2610,
            longitude = -106.3140,
            category = WaypointCategory.CAMP,
        )
        val readout = navigationReadout(fix, target)
        assertTrue("Expected ~2.16 km, got ${readout.distanceMeters}", readout.distanceMeters in 2_100.0..2_220.0)
        assertTrue("Expected ~301.5° WNW bearing, got ${readout.bearingDegrees}", readout.bearingDegrees in 300.0..303.0)
        assertTrue(readout.summary.contains("km"))
        assertTrue(readout.summary.contains("mi"))
        assertTrue(readout.summary.endsWith("WNW"))
    }

    @Test
    fun rigLinkParserNormalizesQrPayloadsCustomSchemesBareHostsAndRejectsUnsafeUris() {
        // Direct HTTP/HTTPS URLs from Talus web QR modal
        assertEquals(
            "http://192.168.4.1:8090/trip-pack/manifest.json",
            parseRigLink("  http://192.168.4.1:8090/trip-pack/manifest.json  "),
        )
        assertEquals(
            "https://rig.example.com/packs/leadville/manifest.json",
            parseRigLink("https://rig.example.com/packs/leadville/manifest.json"),
        )

        // Custom talus:// and talus+https:// deep links
        assertEquals(
            "http://192.168.4.1:8090/trip-pack/manifest.json",
            parseRigLink("talus://192.168.4.1:8090/trip-pack/manifest.json"),
        )
        assertEquals(
            "https://talus.example.org:8443/api/library",
            parseRigLink("TALUS+HTTPS://talus.example.org:8443/api/library"),
        )

        // Bare LAN host:port and mDNS .local addresses
        assertEquals(
            "http://talus.local:8090",
            parseRigLink("talus.local:8090"),
        )
        assertEquals(
            "http://10.0.2.2:8090/trip-pack/manifest.json",
            parseRigLink("10.0.2.2:8090/trip-pack/manifest.json"),
        )

        // Structured QR JSON payloads
        assertEquals(
            "http://192.168.4.1:8090/packs/leadville/manifest.json",
            parseRigLink("""{"manifestUrl":"http://192.168.4.1:8090/packs/leadville/manifest.json","version":1}"""),
        )
        assertEquals(
            "http://talus.local:8090",
            parseRigLink("""{"rig":"talus://talus.local:8090"}"""),
        )

        // Free-text message containing a rig link with trailing punctuation
        assertEquals(
            "http://192.168.4.1:8090/trip-pack/manifest.json",
            parseRigLink("Connect to camp rig: talus://192.168.4.1:8090/trip-pack/manifest.json."),
        )

        // Reject unsafe schemes, credentials, fragments, malformed JSON, and invalid ports
        val invalidInputs = listOf(
            "",
            "   ",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "ftp://192.168.4.1/manifest.json",
            "http://admin:secret@192.168.4.1:8090/trip-pack/manifest.json",
            "http://192.168.4.1:8090/trip-pack/manifest.json#frag",
            "http://192.168.4.1:99999/manifest.json",
            "{not-json",
            """{"other":"http://192.168.4.1:8090"}""",
        )
        for (bad in invalidInputs) {
            assertThrows("Expected rejection for: $bad", IllegalArgumentException::class.java) {
                parseRigLink(bad)
            }
        }
    }

    private fun syntheticPmtilesHeader(tileType: Int): ByteArray {
        val header = ByteArray(127)
        "PMTiles".encodeToByteArray().copyInto(header, 0)
        header[7] = 3 // PMTiles v3
        header[99] = tileType.toByte()
        return header
    }

    private fun createSearchDatabase(
        target: File,
        rows: List<Triple<String, String, Pair<Double, Double>>> = listOf(
            Triple("Leadville", "town", -106.2925 to 39.2508),
            Triple("Leadville Ranger District", "information", -106.2861 to 39.2422),
            Triple("Leadville Distant Outpost", "camp site", -106.5200 to 39.3800),
            Triple("Twin Lakes", "water", -106.3817 to 39.0825),
        ),
    ): ByteArray {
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

    @Test
    fun searchCacheInvalidatesOnFileReplacementAndStaysBounded() = runBlocking {
        val store = PackStore(temporary.newFolder("search-cache-store"))
        val packDir = temporary.newFolder("search-cache-pack")
        val searchFile = File(packDir, SEARCH_FILE)
        val initialBytes = createSearchDatabase(
            searchFile,
            listOf(Triple("Alpha Pass", "saddle", -106.30 to 39.20)),
        )
        val manifest = TripManifest.decode(manifestJson("Cache Test", mapPayload, initialBytes).encodeToByteArray())
        val pack = InstalledPack(packDir, manifest, "cache-test", initialBytes.size.toLong(), verified = true, isActive = true)

        assertEquals(listOf("Alpha Pass"), store.search(pack, "Alpha").map { it.name })
        // Repeat query exercises cached connection + prepared statement.
        assertEquals(listOf("Alpha Pass"), store.search(pack, "Alpha").map { it.name })

        // Replace search.sqlite atomically with new contents: cache must detect file identity change.
        val staged = File(packDir, "search-next.sqlite")
        createSearchDatabase(
            staged,
            listOf(
                Triple("Bravo Summit", "peak", -106.31 to 39.21),
                Triple("Bravo Far", "peak", -106.52 to 39.38),
            ),
        )
        java.nio.file.Files.move(
            staged.toPath(),
            searchFile.toPath(),
            java.nio.file.StandardCopyOption.ATOMIC_MOVE,
            java.nio.file.StandardCopyOption.REPLACE_EXISTING,
        )

        assertTrue(store.search(pack, "Alpha").isEmpty())
        assertEquals(listOf("Bravo Far", "Bravo Summit"), store.search(pack, "Bravo").map { it.name }.sorted())
        val tightBounds = GeoBounds(-106.35, 39.18, -106.25, 39.25)
        assertEquals(listOf("Bravo Summit"), store.search(pack, "Bravo", tightBounds).map { it.name })

        // Opening more distinct packs than MAX_ENTRIES keeps cache bounded and evicted packs still query cleanly.
        val templateBytes = createSearchDatabase(temporary.newFile("lru-template.sqlite"))
        val templateManifest = TripManifest.decode(manifestJson("LRU", mapPayload, templateBytes).encodeToByteArray())
        val packs = (0 until SearchIndexCache.MAX_ENTRIES + 3).map { idx ->
            val dir = temporary.newFolder("lru-pack-$idx")
            File(dir, SEARCH_FILE).writeBytes(templateBytes)
            InstalledPack(dir, templateManifest, "lru-$idx", templateBytes.size.toLong(), verified = true, isActive = false)
        }
        for (p in packs) {
            assertEquals(3, store.search(p, "Leadville").size)
            assertTrue(SearchIndexCache.cachedCount() <= SearchIndexCache.MAX_ENTRIES)
        }
        assertEquals(3, store.search(packs.first(), "Leadville").size)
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
