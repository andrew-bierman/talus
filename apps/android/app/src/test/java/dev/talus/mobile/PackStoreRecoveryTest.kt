package dev.talus.mobile

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Failure and recovery paths of [PackStore] against a rig that honors If-Match and Range like `transfer.go`. */
class PackStoreRecoveryTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val map = ByteArray(200_000) { (it % 251).toByte() }
    private val search = ByteArray(5_000) { (it % 13).toByte() }
    private val manifest = manifestJson("Leadville", map, search)
    private val packId = digest(manifest)

    private val requests = CopyOnWriteArrayList<String>()
    private val executor = Executors.newCachedThreadPool()
    private lateinit var server: HttpServer
    private lateinit var root: File

    @Before
    fun startRig() {
        root = temporary.newFolder("packs")
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = executor
        server.start()
    }

    @After
    fun stopRig() {
        server.stop(0)
        executor.shutdownNow()
    }

    @Test
    fun tornStagedManifestDoesNotBlockThePackForever() = runBlocking {
        mount("/rig", manifest, map, search)
        val partial = File(root, "$packId.partial").apply { mkdirs() }
        File(partial, MANIFEST_FILE).writeBytes(manifest.copyOf(20))
        File(partial, MAP_FILE).writeBytes(map.copyOf(1_000))

        val installed = PackStore(root).fetch(url("/rig")) {}

        assertTrue(PackStore(root).verify(installed))
        assertArrayEquals(manifest, File(installed.directory, MANIFEST_FILE).readBytes())
        assertTrue("map.pmtiles bytes=1000-" in requests)
    }

    @Test
    fun damagedInstalledPackIsListedAndRepairedWithoutLosingOverlays() = runBlocking {
        mount("/rig", manifest, map, search)
        val store = PackStore(root)
        val installed = store.fetch(url("/rig")) {}
        val overlay = File(installed.directory, "mvum.geojson").apply { writeText("{}") }
        File(installed.directory, MAP_FILE).writeBytes(map.copyOf(map.size / 2))

        val listed = store.listInstalled().single()
        assertEquals(packId, listed.id)
        assertFalse(listed.verified)

        requests.clear()
        val repaired = store.fetch(url("/rig")) {}
        assertTrue(store.verify(repaired))
        assertTrue(overlay.isFile)
        assertEquals(listOf("map.pmtiles null"), requests.toList())
        assertFalse(File(root, "$packId.partial").exists())
        assertEquals(packId, store.installed()?.id)
    }

    @Test
    fun wholeFileResponseToARangeRequestRestartsTheAsset() = runBlocking {
        mount("/rig", manifest, map, search, honorRange = false)
        File(root, "$packId.partial").mkdirs()
        File(root, "$packId.partial/$MAP_FILE").writeBytes(ByteArray(777) { 9 })

        val installed = PackStore(root).fetch(url("/rig")) {}

        assertTrue("map.pmtiles bytes=777-" in requests)
        assertArrayEquals(map, File(installed.directory, MAP_FILE).readBytes())
    }

    @Test
    fun packReplacedOnTheRigKeepsStagedBytesAndReportsTheChange() = runBlocking {
        mount("/rig", manifest, map, search, servedMap = ByteArray(map.size))
        File(root, "$packId.partial").mkdirs()
        File(root, "$packId.partial/$MAP_FILE").writeBytes(map.copyOf(500))

        val error = runCatching { PackStore(root).fetch(url("/rig")) {} }.exceptionOrNull()

        assertEquals("Trip pack changed during transfer.", error?.message)
        assertEquals(500L, File(root, "$packId.partial/$MAP_FILE").length())
        assertNull(PackStore(root).installed())
    }

    @Test
    fun missingAssetReportsTheHttpStatus() = runBlocking {
        server.createContext("/rig/manifest.json") { it.reply(200, manifest) }
        val error = runCatching { PackStore(root).fetch(url("/rig")) {} }.exceptionOrNull()
        assertEquals("Trip pack download failed (HTTP 404).", error?.message)
    }

    @Test
    fun installRemovesStagingOfOlderBuildsButKeepsOtherRegions() = runBlocking {
        mount("/rig", manifest, map, search)
        val older = stage(manifestJson("Leadville", map + 1, search))
        val otherRegion = stage(manifestJson("Moab", map + 2, search))

        PackStore(root).fetch(url("/rig")) {}

        assertFalse(older.exists())
        assertTrue(otherRegion.isDirectory)
    }

    @Test
    fun fullDeviceFailsBeforeDownloadingAndNamesTheShortfall() = runBlocking {
        mount("/rig", manifest, map, search)
        val error = runCatching { PackStore(root, usableBytes = { 1_000L }).fetch(url("/rig")) {} }.exceptionOrNull()
        assertEquals("Not enough storage for this trip pack: 205 KB needed, 1 KB free.", error?.message)
        assertTrue(requests.isEmpty())
    }

    @Test
    fun pausedTransferOfAnotherRegionIsReclaimedOnlyWhenThatMakesRoom() = runBlocking {
        mount("/rig", manifest, map, search)
        val paused = stage(manifestJson("Moab", map + 2, search))
        File(paused, MAP_FILE).writeBytes(ByteArray(150_000))
        fun storeWithFree(bytes: Long) = PackStore(root, usableBytes = { if (paused.exists()) bytes else bytes + 150_000 })

        assertTrue(runCatching { storeWithFree(10_000).fetch(url("/rig")) {} }.isFailure)
        assertTrue(paused.exists())

        storeWithFree(100_000).fetch(url("/rig")) {}
        assertFalse(paused.exists())
    }

    @Test
    fun cancellingAStalledTransferReleasesTheLockForANewStore() = runBlocking {
        val stalled = CountDownLatch(1)
        // Every request is answered with the manifest or a stalled map. The body has no declared length because
        // the JDK client, unlike Android's, cannot close a sized or chunked body while another thread reads it.
        ServerSocket(0).use { listener ->
            executor.execute {
                val open = mutableListOf<Socket>()
                runCatching {
                    while (true) {
                        val socket = listener.accept().also(open::add)
                        val request = socket.getInputStream().bufferedReader()
                        val path = request.readLine().split(" ")[1]
                        while (request.readLine().isNotEmpty()) continue
                        val isMap = path.endsWith(MAP_FILE)
                        val etag = if (isMap) "ETag: \"${digest(map)}\"\r\n" else ""
                        val out = socket.getOutputStream()
                        out.write("HTTP/1.1 200 OK\r\n${etag}Connection: close\r\n\r\n".encodeToByteArray())
                        out.write(if (isMap) map.copyOf(4_096) else manifest)
                        out.flush()
                        if (!isMap) socket.close()
                    }
                }
                open.forEach { it.close() }
            }
            mount("/rig", manifest, map, search)

            val first = launch(Dispatchers.IO) {
                PackStore(root).fetch("http://127.0.0.1:${listener.localPort}/manifest.json") {
                    if (it.bytes == 4_096L) stalled.countDown()
                }
            }
            assertTrue(stalled.await(10, TimeUnit.SECONDS))
            Thread.sleep(300) // let the transfer block in its next socket read
            val cancelled = System.nanoTime()
            first.cancelAndJoin()
            assertTrue(first.isCancelled)
            // A new ViewModel builds a new store on the same directory.
            val installed = PackStore(root).fetch(url("/rig")) {}
            assertTrue(TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - cancelled) < 10)
            assertTrue("map.pmtiles bytes=4096-" in requests)
            assertArrayEquals(map, File(installed.directory, MAP_FILE).readBytes())
        }
    }

    @Test
    fun storesOnTheSameDirectoryDoNotTransferConcurrently() = runBlocking {
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        server.createContext("/first/manifest.json") {
            entered.countDown()
            release.await(20, TimeUnit.SECONDS)
            it.reply(200, manifest)
        }
        mount("/first", manifest, map, search, withManifest = false)
        mount("/second", manifest, map, search)
        val first = launch(Dispatchers.IO) { PackStore(root).fetch(url("/first")) {} }
        assertTrue(entered.await(10, TimeUnit.SECONDS))
        val second = launch(Dispatchers.IO) { PackStore(root).fetch(url("/second")) {} }
        Thread.sleep(300)
        assertTrue("The second transfer ran while the first held the directory", second.isActive)
        release.countDown()
        first.join()
        second.join()
        assertEquals(1, requests.count { it.startsWith(MAP_FILE) })
    }

    @Test
    fun deletingAnotherPackDoesNotVouchForOrFailOnADamagedActivePack() = runBlocking {
        val otherMap = map + 3
        mount("/other", manifestJson("Moab", otherMap, search), otherMap, search)
        mount("/rig", manifest, map, search)
        val store = PackStore(root)
        val other = store.fetch(url("/other")) {}
        val active = store.fetch(url("/rig")) {}

        // Same size, flipped byte: only a digest check can tell.
        File(active.directory, MAP_FILE).writeBytes(map.copyOf().also { it[10] = 99 })
        val remaining = store.delete(other.id)
        assertEquals(active.id, remaining?.id)
        assertEquals(false, remaining?.verified)

        val again = store.fetch(url("/other")) {}
        store.fetch(url("/rig")) {}
        File(active.directory, MANIFEST_FILE).delete()
        assertNull(store.delete(again.id))
        assertFalse(again.directory.exists())
    }

    @Test
    fun manifestAcceptsPlacelessSlicesAndRejectsOverflowAndNonJson() {
        fun edited(change: JSONObject.() -> Unit) =
            JSONObject(manifest.decodeToString()).apply(change).toString().encodeToByteArray()
        fun failure(bytes: ByteArray) = runCatching { TripManifest.decode(bytes) }.exceptionOrNull()

        // slicer.go publishes a corridor without named points as count 0.
        assertEquals(0, TripManifest.decode(edited { getJSONObject("places").put("count", 0) }).placeCount)
        assertTrue(failure(edited { getJSONObject("places").put("count", -1) }) is IllegalArgumentException)

        val overflow = edited {
            getJSONObject("map").put("bytes", Long.MAX_VALUE)
            getJSONArray("files").getJSONObject(0).put("bytes", Long.MAX_VALUE)
        }
        assertEquals("Invalid trip pack file metadata.", failure(overflow)?.message)

        val invalid = "This is not a valid Talus trip pack manifest."
        assertEquals(invalid, failure("<html>Sign in to Wi-Fi</html>".encodeToByteArray())?.message)
        assertEquals(invalid, failure("""{"version":1}""".encodeToByteArray())?.message)
        assertEquals(invalid, failure(ByteArray(60_000) { '['.code.toByte() })?.message)
    }

    @Test
    fun networkErrorsNameTheRigInsteadOfPlatformInternals() = runBlocking {
        val closedPort = ServerSocket(0).use { it.localPort }
        val refused = runCatching {
            PackStore(root).fetch("http://127.0.0.1:$closedPort/trip-pack/manifest.json") {}
        }.exceptionOrNull()
        assertEquals(
            "Could not connect to 127.0.0.1:$closedPort. Check that the rig is on and shares this network.",
            refused?.message,
        )

        val release = CountDownLatch(1)
        server.createContext("/silent/manifest.json") {
            release.await(20, TimeUnit.SECONDS)
            it.close()
        }
        val silent = runCatching {
            PackStore(root, readTimeoutMs = 200).fetch(url("/silent")) {}
        }.exceptionOrNull()
        release.countDown()
        assertEquals("127.0.0.1:${server.address.port} did not respond in time.", silent?.message)
    }

    private fun url(prefix: String) = "http://127.0.0.1:${server.address.port}$prefix/manifest.json"

    private fun stage(manifest: ByteArray): File = File(root, "${digest(manifest)}.partial").apply {
        mkdirs()
        File(this, MANIFEST_FILE).writeBytes(manifest)
    }

    private fun mount(
        prefix: String,
        manifest: ByteArray,
        map: ByteArray,
        search: ByteArray,
        servedMap: ByteArray = map,
        honorRange: Boolean = true,
        withManifest: Boolean = true,
    ) {
        if (withManifest) server.createContext("$prefix/manifest.json") { it.reply(200, manifest) }
        for ((name, body) in listOf(MAP_FILE to servedMap, SEARCH_FILE to search)) {
            server.createContext("$prefix/$name") { exchange ->
                val etag = "\"${digest(body)}\""
                val range = exchange.requestHeaders.getFirst("Range")
                requests.add("$name $range")
                exchange.responseHeaders.add("ETag", etag)
                val start = range?.takeIf { honorRange }?.removePrefix("bytes=")?.removeSuffix("-")?.toInt() ?: 0
                when {
                    exchange.requestHeaders.getFirst("If-Match") != etag -> exchange.reply(412, ByteArray(0))
                    start > 0 -> {
                        exchange.responseHeaders.add("Content-Range", "bytes $start-${body.size - 1}/${body.size}")
                        exchange.reply(206, body.copyOfRange(start, body.size))
                    }
                    else -> exchange.reply(200, body)
                }
            }
        }
    }

    private fun HttpExchange.reply(status: Int, body: ByteArray) {
        sendResponseHeaders(status, if (body.isEmpty()) -1L else body.size.toLong())
        if (body.isNotEmpty()) responseBody.write(body)
        close()
    }

    private fun manifestJson(title: String, map: ByteArray, search: ByteArray): ByteArray = """
        {"version":1,
         "map":{"title":"$title","bytes":${map.size},"sha256":"${digest(map)}","bounds":[-106.55,39.13,-106.14,39.40]},
         "places":{"count":4,"source":"https://example.org/places"},
         "files":[{"name":"map.pmtiles","bytes":${map.size},"sha256":"${digest(map)}"},
                  {"name":"search.sqlite","bytes":${search.size},"sha256":"${digest(search)}"}]}
    """.trimIndent().encodeToByteArray()

    private fun digest(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
