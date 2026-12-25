package dev.talus.mobile

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test
import java.net.InetSocketAddress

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
}
