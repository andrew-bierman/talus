package dev.talus.mobile

import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.driver.bundled.SQLITE_OPEN_READONLY
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URI
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.security.MessageDigest
import java.util.Locale
import java.util.zip.GZIPInputStream
import kotlin.coroutines.coroutineContext
import kotlin.math.abs

internal const val MAP_FILE = "map.pmtiles"
internal const val SEARCH_FILE = "search.sqlite"
internal const val MANIFEST_FILE = "manifest.json"
internal const val MAX_MANIFEST_BYTES = 64 * 1024
private const val MAX_PMTILES_METADATA_BYTES = 512 * 1024

private val sha256Pattern = Regex("[0-9a-f]{64}")
private val searchWord = Regex("[\\p{L}\\p{N}\\p{M}]+")

internal data class GeoBounds(
    val west: Double,
    val south: Double,
    val east: Double,
    val north: Double,
) {
    init {
        require(
            west.isFinite() && south.isFinite() && east.isFinite() && north.isFinite() &&
                west >= -180.0 && east <= 180.0 && west <= east &&
                south >= -90.0 && north <= 90.0 && south <= north,
        ) { "Invalid WGS84 map coverage bounds." }
    }

    val centerLatitude: Double get() = (south + north) / 2.0
    val centerLongitude: Double get() = (west + east) / 2.0

    fun contains(longitude: Double, latitude: Double): Boolean =
        longitude in west..east && latitude in south..north

    fun formatSummary(): String =
        "${formatAxis(south, "N", "S")}–${formatAxis(north, "N", "S")} · " +
            "${formatAxis(west, "E", "W")}–${formatAxis(east, "E", "W")}"

    companion object {
        fun fromJson(array: JSONArray): GeoBounds {
            require(array.length() == 4) { "Invalid map coverage." }
            return GeoBounds(
                west = array.getDouble(0),
                south = array.getDouble(1),
                east = array.getDouble(2),
                north = array.getDouble(3),
            )
        }

        private fun formatAxis(value: Double, positive: String, negative: String): String {
            val hemi = if (value >= 0.0) positive else negative
            return String.format(Locale.US, "%.2f°%s", abs(value), hemi)
        }
    }
}

internal data class Asset(val name: String, val bytes: Long, val sha256: String) {
    val etag: String get() = "\"$sha256\""
}

internal data class TripManifest(
    val title: String,
    val bounds: GeoBounds,
    val attribution: String,
    val license: String,
    val mapSource: String,
    val placeCount: Int,
    val placesSource: String,
    val placesLicense: String,
    val placesAttribution: String,
    val assets: List<Asset>,
) {
    val totalBytes: Long get() = assets.sumOf { it.bytes }
    val mapAsset: Asset get() = assets[0]
    val searchAsset: Asset get() = assets[1]

    val displayAttribution: String
        get() = listOf(attribution, placesAttribution)
            .flatMap { it.split("·") }
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()
            .joinToString(" · ")

    val displayLicense: String
        get() = listOf(license.trim(), placesLicense.trim())
            .filter { it.isNotEmpty() }
            .distinct()
            .joinToString(" / ")

    companion object {
        fun decode(bytes: ByteArray): TripManifest {
            require(bytes.size <= MAX_MANIFEST_BYTES) { "Trip pack manifest exceeds 64 KiB." }
            val document = JSONObject(bytes.decodeToString())
            require(document.getInt("version") == 1) { "Unsupported trip pack version." }
            val files = document.getJSONArray("files")
            require(files.length() == 2) { "Unexpected trip pack files." }
            val assets = List(files.length()) { index ->
                val item = files.getJSONObject(index)
                Asset(item.getString("name"), item.getLong("bytes"), item.getString("sha256"))
            }
            require(assets.map { it.name } == listOf(MAP_FILE, SEARCH_FILE)) { "Unexpected trip pack filenames." }
            require(assets.all { it.bytes > 0 && sha256Pattern.matches(it.sha256) }) { "Invalid trip pack file metadata." }

            val map = document.getJSONObject("map")
            require(map.optString("format", "").isEmpty()) { "Trip pack basemap must be PMTiles." }
            require(map.getLong("bytes") == assets[0].bytes && map.getString("sha256") == assets[0].sha256) {
                "Map metadata does not match the pack files."
            }
            val title = map.getString("title").trim()
            require(title.isNotEmpty()) { "Trip pack title is required." }
            val bounds = GeoBounds.fromJson(map.getJSONArray("bounds"))

            val placesObj = document.getJSONObject("places")
            val placeCount = placesObj.getInt("count")
            val placesSource = placesObj.optString("source", "").trim()
            require(placeCount > 0) { "Trip pack has no indexed places." }
            require(placesSource.isNotEmpty() && isWebUrl(placesSource)) { "Invalid place data source URL." }

            return TripManifest(
                title = title,
                bounds = bounds,
                attribution = map.optString("attribution", ""),
                license = map.optString("license", ""),
                mapSource = map.optString("source", ""),
                placeCount = placeCount,
                placesSource = placesSource,
                placesLicense = placesObj.optString("license", ""),
                placesAttribution = placesObj.optString("attribution", ""),
                assets = assets,
            )
        }

        private fun isWebUrl(value: String): Boolean = runCatching {
            val uri = URI(value)
            uri.scheme in listOf("http", "https") && !uri.host.isNullOrBlank()
        }.getOrDefault(false)
    }
}

internal data class InstalledPack(val directory: File, val manifest: TripManifest)
internal data class Place(val name: String, val category: String, val longitude: Double, val latitude: Double)
internal data class TransferProgress(val bytes: Long, val total: Long, val currentAsset: String = "")

internal class PackStore(
    private val directory: File,
    private val apiClient: TalusApiClient = TalusApiClient(),
    private val connectTimeoutMs: Int = 15_000,
    private val readTimeoutMs: Int = 30_000,
) {
    private val transfers = Mutex()

    fun installed(): InstalledPack? {
        val active = File(directory, "active")
        if (!active.isFile) return null
        val version = active.readText().trim()
        require(sha256Pattern.matches(version)) { "Invalid active trip pack." }
        val location = File(directory, version)
        val manifestFile = File(location, MANIFEST_FILE)
        require(manifestFile.isFile) { "Active trip pack manifest is missing." }
        val manifest = manifestFile.inputStream().use {
            TripManifest.decode(it.readLimited(MAX_MANIFEST_BYTES))
        }
        require(
            manifest.assets.all { asset ->
                val file = File(location, asset.name)
                file.isFile && file.length() == asset.bytes
            },
        ) { "Active trip pack is incomplete." }
        return InstalledPack(location, manifest)
    }

    fun verify(pack: InstalledPack): Boolean =
        pack.manifest.assets.all { asset -> File(pack.directory, asset.name).matches(asset) }

    suspend fun inspect(address: String): RemotePackPreview = apiClient.inspectPack(address)

    suspend fun fetch(manifestAddress: String, progress: (TransferProgress) -> Unit): InstalledPack =
        withContext(Dispatchers.IO) {
            transfers.withLock {
                val source = apiClient.resolveManifestUri(manifestAddress)
                val manifestBytes = request(source) { response ->
                    require(response.responseCode == 200) { "Manifest request failed (HTTP ${response.responseCode})." }
                    response.inputStream.use { it.readLimited(MAX_MANIFEST_BYTES) }
                }
                val manifest = TripManifest.decode(manifestBytes)
                val version = MessageDigest.getInstance("SHA-256").digest(manifestBytes).toHex()
                val destination = File(directory, version)
                if (!destination.isDirectory) {
                    val partial = File(directory, "$version.partial")
                    check(partial.mkdirs() || partial.isDirectory) { "Could not create the transfer directory." }
                    val storedManifest = File(partial, MANIFEST_FILE)
                    if (storedManifest.exists()) {
                        check(storedManifest.readBytes().contentEquals(manifestBytes)) {
                            "Partial pack manifest changed; retry from a clean staging state."
                        }
                    } else {
                        storedManifest.writeSynced(manifestBytes)
                    }

                    var completed = 0L
                    val total = manifest.totalBytes
                    for (asset in manifest.assets) {
                        download(source.resolve(asset.name), File(partial, asset.name), asset) { bytes ->
                            progress(TransferProgress(completed + bytes, total, asset.name))
                        }
                        completed += asset.bytes
                    }
                    for (asset in manifest.assets) {
                        require(File(partial, asset.name).matches(asset)) {
                            "Staged trip pack failed SHA-256 verification (${asset.name})."
                        }
                    }
                    Files.move(partial.toPath(), destination.toPath(), ATOMIC_MOVE)
                } else {
                    for (asset in manifest.assets) {
                        require(File(destination, asset.name).matches(asset)) {
                            "Installed pack failed SHA-256 verification (${asset.name})."
                        }
                    }
                }
                val activeStage = File(directory, "active.staging")
                activeStage.writeSynced(version.encodeToByteArray())
                Files.move(activeStage.toPath(), File(directory, "active").toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
                InstalledPack(destination, manifest)
            }
        }

    private suspend fun download(uri: URI, path: File, asset: Asset, report: (Long) -> Unit) {
        val existing = if (path.isFile) path.length() else 0L
        if (existing == asset.bytes && path.matches(asset)) {
            report(existing)
            return
        }
        if (existing >= asset.bytes) {
            path.delete()
        }
        val start = if (path.isFile) path.length().takeIf { it in 1 until asset.bytes } ?: 0L else 0L
        var received = start
        report(received)
        request(uri, {
            setRequestProperty("If-Match", asset.etag)
            setRequestProperty("Accept-Encoding", "identity")
            if (start > 0) setRequestProperty("Range", "bytes=$start-")
        }) { response ->
            require(response.getHeaderField("ETag") == asset.etag) { "Trip pack changed during transfer." }
            val encoding = response.contentEncoding
            require(encoding == null || encoding.equals("identity", ignoreCase = true)) {
                "Encoded trip pack response is unsupported."
            }
            require(
                if (start == 0L) {
                    response.responseCode == 200
                } else {
                    response.responseCode == 206 &&
                        response.getHeaderField("Content-Range") == "bytes $start-${asset.bytes - 1}/${asset.bytes}"
                },
            ) { "Talus did not return the expected byte range." }
            require(response.contentLengthLong in listOf(-1L, asset.bytes - start)) { "Unexpected file size." }
            response.inputStream.use { input ->
                FileOutputStream(path, start > 0).use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (received < asset.bytes) {
                        coroutineContext.ensureActive()
                        val size = input.read(buffer, 0, minOf(asset.bytes - received, buffer.size.toLong()).toInt())
                        if (size < 0) break
                        output.write(buffer, 0, size)
                        received += size
                        report(received)
                    }
                    val endedCleanly = received == asset.bytes && input.read() == -1
                    output.fd.sync()
                    if (!endedCleanly) {
                        if (received > asset.bytes) path.delete()
                        throw IllegalArgumentException("Trip pack transfer ended at the wrong size.")
                    }
                }
            }
        }
        if (!path.matches(asset)) {
            path.delete()
            throw IllegalArgumentException("Trip pack file failed SHA-256 verification (${asset.name}).")
        }
    }

    suspend fun search(
        pack: InstalledPack,
        query: String,
        bounds: GeoBounds? = null,
    ): List<Place> = withContext(Dispatchers.IO) {
        if (query.isBlank()) return@withContext emptyList()
        require(query.encodeToByteArray().size <= 256) { "Search query exceeds 256 bytes." }
        val words = searchWord.findAll(query).map { it.value }.toList()
        if (words.isEmpty()) return@withContext emptyList()
        require(words.size <= 12) { "Search supports up to 12 words." }
        val terms = words.joinToString(" ") { "\"$it\"*" }

        val path = File(pack.directory, SEARCH_FILE)
        val sql = buildString {
            append(
                """
                SELECT p.name, p.category, p.longitude, p.latitude
                FROM place_search JOIN places AS p ON p.id = place_search.rowid
                WHERE place_search MATCH ?
                """.trimIndent(),
            )
            if (bounds != null) {
                append(
                    """
                     AND p.id IN (SELECT id FROM place_bounds WHERE west <= ? AND east >= ? AND south <= ? AND north >= ?)
                     AND p.longitude BETWEEN ? AND ? AND p.latitude BETWEEN ? AND ?
                    """.trimIndent(),
                )
            }
            append(" ORDER BY bm25(place_search), p.name, p.id LIMIT 20")
        }

        BundledSQLiteDriver().open(path.absolutePath, SQLITE_OPEN_READONLY).use { connection ->
            connection.prepare(sql).use { statement ->
                statement.bindText(1, terms)
                if (bounds != null) {
                    statement.bindDouble(2, bounds.east)
                    statement.bindDouble(3, bounds.west)
                    statement.bindDouble(4, bounds.north)
                    statement.bindDouble(5, bounds.south)
                    statement.bindDouble(6, bounds.west)
                    statement.bindDouble(7, bounds.east)
                    statement.bindDouble(8, bounds.south)
                    statement.bindDouble(9, bounds.north)
                }
                buildList {
                    while (statement.step()) {
                        add(
                            Place(
                                name = statement.getText(0),
                                category = statement.getText(1),
                                longitude = statement.getDouble(2),
                                latitude = statement.getDouble(3),
                            ),
                        )
                    }
                }
            }
        }
    }

    private inline fun <T> request(
        uri: URI,
        configure: HttpURLConnection.() -> Unit = {},
        use: (HttpURLConnection) -> T,
    ): T {
        val connection = uri.toURL().openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = connectTimeoutMs
            connection.readTimeout = readTimeoutMs
            connection.configure()
            return use(connection)
        } finally {
            connection.disconnect()
        }
    }
}

internal fun pmtilesVectorLayers(file: File): Set<String> = runCatching {
    RandomAccessFile(file, "r").use { raf ->
        if (raf.length() < 127) return@use emptySet()
        val header = ByteArray(127)
        raf.readFully(header)
        val magic = header.copyOfRange(0, 7).decodeToString()
        val version = header[7].toInt()
        if (magic != "PMTiles" || version != 3) return@use emptySet()
        val buffer = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
        val jsonOffset = buffer.getLong(24)
        val jsonLength = buffer.getLong(32)
        val internalCompression = header[97].toInt()
        if (jsonOffset < 127 || jsonLength <= 0 || jsonLength > MAX_PMTILES_METADATA_BYTES) return@use emptySet()
        if (jsonOffset + jsonLength > raf.length()) return@use emptySet()

        raf.seek(jsonOffset)
        val raw = ByteArray(jsonLength.toInt())
        raf.readFully(raw)
        val decoded = when (internalCompression) {
            1 -> raw
            2 -> GZIPInputStream(ByteArrayInputStream(raw)).use { it.readLimited(MAX_PMTILES_METADATA_BYTES) }
            else -> return@use emptySet()
        }
        val metadata = JSONObject(decoded.decodeToString())
        val vectorLayers = metadata.optJSONArray("vector_layers") ?: return@use emptySet()
        buildSet {
            for (i in 0 until vectorLayers.length()) {
                val id = vectorLayers.optJSONObject(i)?.optString("id").orEmpty()
                if (id.isNotBlank()) add(id)
            }
        }
    }
}.getOrDefault(emptySet())

internal fun formatBytes(bytes: Long): String = when {
    bytes >= 1_000_000L -> String.format(Locale.US, "%.2f MB", bytes / 1_000_000.0)
    bytes >= 1_000L -> String.format(Locale.US, "%.0f KB", bytes / 1_000.0)
    else -> "$bytes B"
}

private fun File.matches(asset: Asset): Boolean {
    if (!isFile || length() != asset.bytes) return false
    val digest = MessageDigest.getInstance("SHA-256")
    inputStream().use { input ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val length = input.read(buffer)
            if (length < 0) break
            digest.update(buffer, 0, length)
        }
    }
    return digest.digest().toHex() == asset.sha256
}

private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

private fun File.writeSynced(bytes: ByteArray) = FileOutputStream(this).use {
    it.write(bytes)
    it.fd.sync()
}
