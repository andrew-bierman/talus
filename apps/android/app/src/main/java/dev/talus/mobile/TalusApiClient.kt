package dev.talus.mobile

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.URI
import java.net.UnknownHostException
import javax.net.ssl.SSLException

private const val MAX_API_RESPONSE_BYTES = 256 * 1024
private const val DEFAULT_PACK_PATH = "/trip-pack/manifest.json"

internal data class HealthStatus(val status: String) {
    val isReady: Boolean get() = status == "ready"
}

internal data class LibraryEntry(
    val id: String,
    val title: String,
    val format: String,
    val bytes: Long,
    val sha256: String,
    val license: String,
    val attribution: String,
    val bounds: GeoBounds,
)

internal data class LibraryInventory(
    val entries: List<LibraryEntry>,
    val unavailable: List<String>,
    val services: Map<String, String>,
)

internal data class RemoteRigPack(
    val id: String,
    val name: String,
    val bounds: GeoBounds,
    val bytes: Long,
    val placeCount: Int,
    val manifestUri: URI,
    val signed: Boolean,
)

internal data class RemotePackPreview(
    val manifestUri: URI,
    val manifest: TripManifest,
    val rigReady: Boolean? = null,
    val availableRigPacks: List<RemoteRigPack> = emptyList(),
)

/**
 * Typed client matching Talus's OpenAPI 3.1 contract (`/health`, `/api/library`, `/api/packs`)
 * plus trip-pack manifest resolution (`/trip-pack/manifest.json` or `/packs/{id}/manifest.json`).
 */
internal class TalusApiClient(
    private val connectTimeoutMs: Int = 10_000,
    private val readTimeoutMs: Int = 15_000,
) {
    suspend fun getHealth(rigRoot: URI): HealthStatus = withContext(Dispatchers.IO) {
        val base = validateHttpUri(rigRoot)
        val uri = base.resolve("/health")
        httpGet(uri) { response ->
            require(response.responseCode == 200) { "Rig health check failed (HTTP ${response.responseCode})." }
            val body = JSONObject(response.inputStream.use { it.readLimited(MAX_API_RESPONSE_BYTES) }.decodeToString())
            HealthStatus(body.getString("status"))
        }
    }

    suspend fun getLibrary(rigRoot: URI): LibraryInventory = withContext(Dispatchers.IO) {
        val base = validateHttpUri(rigRoot)
        val uri = base.resolve("/api/library")
        httpGet(uri) { response ->
            require(response.responseCode == 200) { "Library inventory failed (HTTP ${response.responseCode})." }
            decodeInventory(response.inputStream.use { it.readLimited(MAX_API_RESPONSE_BYTES) })
        }
    }

    suspend fun listRigPacks(rigRoot: URI): List<RemoteRigPack> = withContext(Dispatchers.IO) {
        val base = validateHttpUri(rigRoot)
        val uri = base.resolve("/api/packs")
        httpGet(uri) { response ->
            require(response.responseCode == 200) { "Rig pack catalog unavailable (HTTP ${response.responseCode})." }
            decodeRigPacks(base, response.inputStream.use { it.readLimited(MAX_API_RESPONSE_BYTES) })
        }
    }

    suspend fun resolveManifestUri(address: String): URI = withContext(Dispatchers.IO) {
        val raw = parseUserAddress(address)
        val path = raw.path.orEmpty()
        if (path.endsWith(".json")) return@withContext raw
        if (path.isEmpty() || path == "/") {
            // java.net.URI only resolves relative references correctly against a non-empty path.
            val root = raw.resolve("/")
            val advertised = runCatching {
                getLibrary(raw).services["PACK"]?.takeIf { it.isNotBlank() }?.let { validateHttpUri(root.resolve(it)) }
            }.getOrNull()
            return@withContext advertised ?: root.resolve(DEFAULT_PACK_PATH)
        }
        raw
    }

    suspend fun inspectPack(address: String): RemotePackPreview = withContext(Dispatchers.IO) {
        val manifestUri = resolveManifestUri(address)
        val manifestBytes = httpGet(manifestUri) { response ->
            require(response.responseCode == 200) { "Manifest request failed (HTTP ${response.responseCode})." }
            response.inputStream.use { it.readLimited(MAX_MANIFEST_BYTES) }
        }
        val manifest = TripManifest.decode(manifestBytes)
        val rigOrigin = URI(manifestUri.scheme, null, manifestUri.host, manifestUri.port, "/", null, null)
        coroutineScope {
            val readyDeferred = async { runCatching { getHealth(rigOrigin).isReady }.getOrNull() }
            val packsDeferred = async { runCatching { listRigPacks(rigOrigin) }.getOrDefault(emptyList()) }
            RemotePackPreview(
                manifestUri = manifestUri,
                manifest = manifest,
                rigReady = readyDeferred.await(),
                availableRigPacks = packsDeferred.await(),
            )
        }
    }

    private fun <T> httpGet(uri: URI, block: (HttpURLConnection) -> T): T {
        val connection = uri.toURL().openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = connectTimeoutMs
            connection.readTimeout = readTimeoutMs
            connection.setRequestProperty("Accept", "application/json")
            return block(connection)
        } catch (error: IOException) {
            throw networkFailure(uri, error)
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        fun parseUserAddress(address: String): URI {
            val trimmed = address.trim()
            require(trimmed.isNotEmpty()) { "Enter an HTTP or HTTPS Talus rig or manifest URL." }
            val uri = try {
                URI(trimmed)
            } catch (error: Exception) {
                throw IllegalArgumentException("Enter a valid HTTP or HTTPS URL.", error)
            }
            return validateHttpUri(uri)
        }

        fun validateHttpUri(uri: URI): URI {
            val scheme = uri.scheme
            require(
                (scheme.equals("http", ignoreCase = true) || scheme.equals("https", ignoreCase = true)) &&
                    !uri.host.isNullOrBlank() &&
                    uri.userInfo == null &&
                    uri.fragment == null,
            ) { "Enter an HTTP or HTTPS URL without credentials or fragments." }
            return uri
        }

        fun decodeInventory(bytes: ByteArray): LibraryInventory {
            val root = JSONObject(bytes.decodeToString())
            val entriesJson = root.optJSONArray("entries") ?: JSONArray()
            val entries = List(entriesJson.length()) { i ->
                val item = entriesJson.getJSONObject(i)
                val coords = item.getJSONArray("bounds")
                LibraryEntry(
                    id = item.getString("id"),
                    title = item.getString("title"),
                    format = item.optString("format", ""),
                    bytes = item.getLong("bytes"),
                    sha256 = item.getString("sha256"),
                    license = item.optString("license", ""),
                    attribution = item.optString("attribution", ""),
                    bounds = GeoBounds.fromJson(coords),
                )
            }
            val unavailableJson = root.optJSONArray("unavailable") ?: JSONArray()
            val unavailable = List(unavailableJson.length()) { unavailableJson.getString(it) }
            val servicesJson = root.optJSONObject("services")
            val services = buildMap {
                if (servicesJson != null) {
                    for (key in servicesJson.keys()) {
                        put(key, servicesJson.getString(key))
                    }
                }
            }
            return LibraryInventory(entries = entries, unavailable = unavailable, services = services)
        }

        fun decodeRigPacks(rigOrigin: URI, bytes: ByteArray): List<RemoteRigPack> {
            val root = JSONObject(bytes.decodeToString())
            val packsJson = root.optJSONArray("packs") ?: JSONArray()
            return List(packsJson.length()) { i ->
                val item = packsJson.getJSONObject(i)
                val manifestPath = item.getString("manifestUrl")
                RemoteRigPack(
                    id = item.getString("id"),
                    name = item.getString("name"),
                    bounds = GeoBounds.fromJson(item.getJSONArray("bounds")),
                    bytes = item.getLong("bytes"),
                    placeCount = item.getInt("placeCount"),
                    manifestUri = validateHttpUri(rigOrigin.resolve(manifestPath)),
                    signed = item.optBoolean("signed", false),
                )
            }
        }
    }
}

/** Its message is worded for the person using the app. */
internal class RigConnectionException(message: String, cause: Throwable) : IOException(message, cause)

/** Replaces platform text such as `unexpected end of stream on com.android.okhttp.Address@1f2e` for the UI. */
internal fun networkFailure(uri: URI, error: IOException): IOException {
    val rig = uri.authority
    val message = when (error) {
        is UnknownHostException -> "Could not find $rig on this network."
        is SocketTimeoutException -> "$rig did not respond in time."
        is ConnectException, is NoRouteToHostException ->
            "Could not connect to $rig. Check that the rig is on and shares this network."
        is SSLException -> "Could not make a secure connection to $rig."
        else -> "The connection to $rig was interrupted. Try again to continue."
    }
    return RigConnectionException(message, error)
}

internal fun InputStream.readLimited(maxBytes: Int): ByteArray {
    val output = ByteArrayOutputStream(minOf(maxBytes, 16 * 1024).coerceAtLeast(32))
    val buffer = ByteArray(minOf(maxBytes + 1, 32 * 1024).coerceAtLeast(1))
    while (output.size() <= maxBytes) {
        val count = read(buffer, 0, minOf(buffer.size, maxBytes + 1 - output.size()))
        if (count < 0) break
        output.write(buffer, 0, count)
    }
    require(output.size() <= maxBytes) { "Response exceeds ${maxBytes / 1024} KiB limit." }
    return output.toByteArray()
}
