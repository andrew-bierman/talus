package dev.talus.mobile

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class RigAddressTest {
    @Test
    fun uppercaseSchemesFromQrCodesAndKeyboardsAreAccepted() {
        assertEquals("http://192.168.4.1:8090/A", parseRigLink("HTTP://192.168.4.1:8090/A"))
        assertEquals("https://talus.local", parseRigLink("Https://talus.local"))
        assertEquals("/x", TalusApiClient.parseUserAddress("HTTP://192.168.4.1/x").path)
    }

    @Test
    fun bareIpv6HostKeepsItsBracket() {
        assertEquals("http://[fd00::1]", parseRigLink("http://[fd00::1]"))
        assertEquals("http://[fd00::1]:8090/", parseRigLink("(http://[fd00::1]:8090/)"))
    }

    @Test
    fun advertisedPackAddressIsResolvedAgainstTheRigRootAndMustBeHttp() = runBlocking {
        var advertised = ""
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/library") { exchange ->
            val body = """{"entries":[],"services":{"PACK":"$advertised"}}""".encodeToByteArray()
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val rig = "http://127.0.0.1:${server.address.port}"
            val expected = mapOf(
                "packs/moab/manifest.json" to "$rig/packs/moab/manifest.json",
                "file:///data/manifest.json" to "$rig/trip-pack/manifest.json",
                "" to "$rig/trip-pack/manifest.json",
            )
            for ((href, resolved) in expected) {
                advertised = href
                assertEquals(resolved, TalusApiClient().resolveManifestUri(rig).toString())
            }
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun inspectPackFetchesHealthAndRigPacksConcurrently() = runBlocking {
        val shaMap = "a".repeat(64)
        val shaSearch = "b".repeat(64)
        val manifestJson = """
            {
              "version": 1,
              "files": [
                {"name":"map.pmtiles","bytes":128,"sha256":"$shaMap"},
                {"name":"search.sqlite","bytes":64,"sha256":"$shaSearch"}
              ],
              "map": {
                "title": "Moab Rim",
                "bytes": 128,
                "sha256": "$shaMap",
                "bounds": [-109.95, 38.3, -109.15, 38.9]
              },
              "places": {
                "count": 12,
                "source": "https://www.openstreetmap.org/copyright"
              }
            }
        """.trimIndent().encodeToByteArray()

        val bothInFlight = CountDownLatch(2)
        val executor = Executors.newFixedThreadPool(2)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = executor
        server.createContext("/trip-pack/manifest.json") { exchange ->
            exchange.sendResponseHeaders(200, manifestJson.size.toLong())
            exchange.responseBody.use { it.write(manifestJson) }
        }
        server.createContext("/health") { exchange ->
            bothInFlight.countDown()
            if (!bothInFlight.await(3, TimeUnit.SECONDS)) {
                exchange.sendResponseHeaders(500, -1)
                exchange.close()
                return@createContext
            }
            val body = """{"status":"ready"}""".encodeToByteArray()
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.createContext("/api/packs") { exchange ->
            bothInFlight.countDown()
            if (!bothInFlight.await(3, TimeUnit.SECONDS)) {
                exchange.sendResponseHeaders(500, -1)
                exchange.close()
                return@createContext
            }
            val body = """{"packs":[{"id":"moab","name":"Moab Rim","bounds":[-109.95,38.3,-109.15,38.9],"bytes":192,"placeCount":12,"manifestUrl":"/packs/moab/manifest.json","signed":true}]}""".encodeToByteArray()
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val preview = TalusApiClient().inspectPack("http://127.0.0.1:${server.address.port}/trip-pack/manifest.json")
            assertEquals("Moab Rim", preview.manifest.title)
            assertEquals(true, preview.rigReady)
            assertEquals(1, preview.availableRigPacks.size)
            assertEquals("moab", preview.availableRigPacks.single().id)
        } finally {
            server.stop(0)
            executor.shutdownNow()
        }
    }
}
