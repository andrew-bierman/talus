package dev.talus.mobile

import androidx.sqlite.SQLiteConnection
import androidx.sqlite.SQLiteStatement
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.driver.bundled.SQLITE_OPEN_READONLY
import androidx.sqlite.execSQL
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URI
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.nio.file.StandardOpenOption.READ
import java.nio.file.attribute.BasicFileAttributes
import java.nio.file.attribute.FileTime
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.zip.GZIPInputStream
import kotlin.coroutines.coroutineContext
import kotlin.math.abs

internal const val MAP_FILE = "map.pmtiles"
internal const val SEARCH_FILE = "search.sqlite"
internal const val MANIFEST_FILE = "manifest.json"
internal const val MAX_MANIFEST_BYTES = 64 * 1024
private const val MAX_PMTILES_METADATA_BYTES = 512 * 1024

private val sha256Pattern = Regex("[0-9a-f]{64}")
private val packIdPattern = Regex("[a-z0-9][a-z0-9._-]{0,79}")
private val searchWord = Regex("[\\p{L}\\p{N}\\p{M}]+")

internal enum class OverlayRole(val label: String, val defaultEnabled: Boolean) {
    HILLSHADE("3DEP hillshade", true),
    IMAGERY("Aerial imagery", false),
    PUBLIC_LANDS("BLM / Public lands", true),
    MVUM_ROADS("USFS MVUM roads", true),
    CONTOURS("Topo contours", true),
}

internal data class LocalOverlayLayer(
    val role: OverlayRole,
    val file: File,
    val isVectorPmtiles: Boolean,
    val isRasterPmtiles: Boolean,
    val sourceLayer: String? = null,
) {
    val isGeoJson: Boolean
        get() = !isVectorPmtiles && !isRasterPmtiles && !file.name.endsWith(".pmtiles", ignoreCase = true)
}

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
            return try {
                parse(bytes)
            } catch (error: JSONException) {
                throw IllegalArgumentException(INVALID_MANIFEST, error)
            } catch (error: StackOverflowError) {
                // Android's JSON tokener recurses once per nesting level without a depth limit.
                throw IllegalArgumentException(INVALID_MANIFEST, error)
            }
        }

        private const val INVALID_MANIFEST = "This is not a valid Talus trip pack manifest."

        private fun parse(bytes: ByteArray): TripManifest {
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
            require(assets[0].bytes <= Long.MAX_VALUE - assets[1].bytes) { "Invalid trip pack file metadata." }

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
            // The rig slicer publishes packs with zero places for corridors that have no named points.
            require(placeCount >= 0) { "Invalid trip pack place count." }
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
            uri.scheme?.lowercase() in listOf("http", "https") && !uri.host.isNullOrBlank()
        }.getOrDefault(false)
    }
}

internal data class InstalledPack(
    val directory: File,
    val manifest: TripManifest,
    val id: String = directory.name,
    val diskBytes: Long = directoryDiskBytes(directory),
    val verified: Boolean = true,
    val isActive: Boolean = false,
    val overlays: List<LocalOverlayLayer> = emptyList(),
)

internal data class Place(val name: String, val category: String, val longitude: Double, val latitude: Double)
internal data class TransferProgress(val bytes: Long, val total: Long, val currentAsset: String = "")

internal class PackStore(
    private val directory: File,
    private val apiClient: TalusApiClient = TalusApiClient(),
    private val sharedOverlaysDirectory: File? = null,
    private val connectTimeoutMs: Int = 15_000,
    private val readTimeoutMs: Int = 30_000,
    private val usableBytes: (File) -> Long = File::getUsableSpace,
) {
    // Shared by every store on this directory: a replaced ViewModel's transfer can still be winding down.
    private val transfers = transferLocks.computeIfAbsent(directory.absolutePath) { Mutex() }

    fun installed(): InstalledPack? {
        val version = readActiveId() ?: return null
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
        val overlays = discoverLocalOverlays(location, sharedOverlaysDirectory)
        return InstalledPack(
            directory = location,
            manifest = manifest,
            id = version,
            diskBytes = directoryDiskBytes(location),
            verified = true,
            isActive = true,
            overlays = overlays,
        )
    }

    /** Every pack on disk, including damaged ones (`verified = false`) so they can be repaired or deleted. */
    fun listInstalled(): List<InstalledPack> {
        if (!directory.isDirectory) return emptyList()
        val activeId = runCatching { readActiveId() }.getOrNull()
        val entries = directory.listFiles().orEmpty()
            .filter { dir ->
                dir.isDirectory &&
                    isValidPackId(dir.name) &&
                    File(dir, MANIFEST_FILE).isFile
            }
            .mapNotNull { dir ->
                runCatching {
                    val manifest = File(dir, MANIFEST_FILE).inputStream().use {
                        TripManifest.decode(it.readLimited(MAX_MANIFEST_BYTES))
                    }
                    val shaVerified = manifest.assets.all { asset -> File(dir, asset.name).matches(asset) }
                    InstalledPack(
                        directory = dir,
                        manifest = manifest,
                        id = dir.name,
                        diskBytes = directoryDiskBytes(dir),
                        verified = shaVerified,
                        isActive = dir.name == activeId,
                        overlays = discoverLocalOverlays(dir, sharedOverlaysDirectory),
                    )
                }.getOrNull()
            }
        return entries.sortedWith(
            compareByDescending<InstalledPack> { it.isActive }
                .thenBy { it.manifest.title.lowercase(Locale.US) }
                .thenBy { it.id },
        )
    }

    fun activate(packId: String): InstalledPack {
        val cleanId = packId.trim()
        require(isValidPackId(cleanId)) { "Invalid trip pack identifier." }
        val targetDir = File(directory, cleanId)
        require(targetDir.isDirectory) { "Trip pack is not installed ($cleanId)." }
        val manifestFile = File(targetDir, MANIFEST_FILE)
        require(manifestFile.isFile) { "Trip pack manifest is missing ($cleanId)." }
        val manifest = manifestFile.inputStream().use {
            TripManifest.decode(it.readLimited(MAX_MANIFEST_BYTES))
        }
        for (asset in manifest.assets) {
            require(File(targetDir, asset.name).matches(asset)) {
                "Trip pack failed SHA-256 verification (${asset.name})."
            }
        }
        writeActivePointer(cleanId)
        return InstalledPack(
            directory = targetDir,
            manifest = manifest,
            id = cleanId,
            diskBytes = directoryDiskBytes(targetDir),
            verified = true,
            isActive = true,
            overlays = discoverLocalOverlays(targetDir, sharedOverlaysDirectory),
        )
    }

    fun delete(packId: String): InstalledPack? {
        val cleanId = packId.trim()
        require(isValidPackId(cleanId)) { "Invalid trip pack identifier." }
        val targetDir = File(directory, cleanId)
        require(targetDir.isDirectory) { "Trip pack is not installed ($cleanId)." }
        val wasActive = runCatching { readActiveId() }.getOrNull() == cleanId

        // The manifest goes last so an interrupted delete leaves a pack that is still listed and deletable.
        SearchIndexCache.invalidate(File(targetDir, SEARCH_FILE))
        val assetsDeleted = targetDir.listFiles().orEmpty()
            .filter { it.name != MANIFEST_FILE }
            .all { it.deleteRecursively() }
        check(assetsDeleted && targetDir.deleteRecursively()) { "Could not delete trip pack ($cleanId)." }
        File(directory, "$cleanId.partial").takeIf { it.exists() }?.deleteRecursively()

        if (!wasActive) {
            // The delete already succeeded, so a damaged active pack must not turn it into an error.
            return runCatching { installed() }.getOrNull()?.let { it.copy(verified = verify(it)) }
        }
        val fallback = listInstalled().firstOrNull { it.verified }
        return if (fallback != null) {
            writeActivePointer(fallback.id)
            fallback.copy(isActive = true)
        } else {
            File(directory, "active").delete()
            null
        }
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
                val missing = manifest.assets.filterNot { File(destination, it.name).matches(it) }
                if (missing.isNotEmpty()) {
                    transfer(source, manifest, manifestBytes, missing, destination, progress)
                }
                val installedManifest = File(destination, MANIFEST_FILE)
                if (!installedManifest.holds(manifestBytes)) installedManifest.writeAtomically(manifestBytes)
                writeActivePointer(version)
                removeSupersededPartials(manifest)
                InstalledPack(
                    directory = destination,
                    manifest = manifest,
                    id = version,
                    diskBytes = directoryDiskBytes(destination),
                    verified = true,
                    isActive = true,
                    overlays = discoverLocalOverlays(destination, sharedOverlaysDirectory),
                )
            }
        }

    /** Stages [missing] assets, then publishes a new pack or repairs the damaged one at [destination]. */
    private suspend fun transfer(
        source: URI,
        manifest: TripManifest,
        manifestBytes: ByteArray,
        missing: List<Asset>,
        destination: File,
        progress: (TransferProgress) -> Unit,
    ) {
        val partial = File(directory, "${destination.name}.partial")
        check(partial.mkdirs() || partial.isDirectory) { "Could not create the transfer directory." }
        // The directory name is the manifest digest, so different content here is a torn write, not a new pack.
        val stagedManifest = File(partial, MANIFEST_FILE)
        if (!stagedManifest.holds(manifestBytes)) stagedManifest.writeAtomically(manifestBytes)
        requireSpace(partial, missing)

        val total = manifest.totalBytes
        var completed = total - missing.sumOf { it.bytes }
        for (asset in missing) {
            download(source.resolve(asset.name), File(partial, asset.name), asset) { bytes ->
                progress(TransferProgress(completed + bytes, total, asset.name))
            }
            completed += asset.bytes
        }
        if (destination.isDirectory) {
            // Replace files one by one: the pack directory may also hold the user's overlays.
            for (asset in missing) {
                if (asset.name == SEARCH_FILE) {
                    SearchIndexCache.invalidate(File(destination, SEARCH_FILE))
                }
                Files.move(
                    File(partial, asset.name).toPath(),
                    File(destination, asset.name).toPath(),
                    ATOMIC_MOVE,
                    REPLACE_EXISTING,
                )
            }
            syncDirectory(destination)
            partial.deleteRecursively()
        } else {
            syncDirectory(partial)
            Files.move(partial.toPath(), destination.toPath(), ATOMIC_MOVE)
        }
        SearchIndexCache.invalidate(File(destination, SEARCH_FILE))
        syncDirectory(directory)
    }

    private fun requireSpace(partial: File, missing: List<Asset>) {
        val needed = missing.sumOf { it.bytes - File(partial, it.name).length().coerceAtMost(it.bytes) }
        var available = usableBytes(directory)
        if (available < needed) {
            // Other paused transfers are only worth keeping while they do not block this one.
            val paused = partialDirectories().filter { it != partial }
            if (available + paused.sumOf(::directoryDiskBytes) >= needed) {
                paused.forEach { it.deleteRecursively() }
                available = usableBytes(directory)
            }
        }
        check(available >= needed) {
            "Not enough storage for this trip pack: ${formatBytes(needed)} needed, ${formatBytes(available)} free."
        }
    }

    /** Deletes staged leftovers of older builds of this region, which no later transfer would resume. */
    private fun removeSupersededPartials(manifest: TripManifest) {
        for (partial in partialDirectories()) {
            val staged = runCatching { TripManifest.decode(File(partial, MANIFEST_FILE).readBytes()) }.getOrNull()
                ?: continue
            if (staged.title == manifest.title && staged.bounds == manifest.bounds) partial.deleteRecursively()
        }
    }

    private fun partialDirectories(): List<File> =
        directory.listFiles().orEmpty().filter { it.isDirectory && it.name.endsWith(".partial") }

    private fun readActiveId(): String? {
        val active = File(directory, "active")
        if (!active.isFile) return null
        val version = active.readText().trim()
        require(isValidPackId(version)) { "Invalid active trip pack." }
        return version
    }

    private fun writeActivePointer(packId: String) {
        check(directory.mkdirs() || directory.isDirectory) { "Could not create packs root." }
        File(directory, "active").writeAtomically(
            packId.encodeToByteArray(),
            staging = File(directory, "active.staging"),
        )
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
        var inlineDigestHex: String? = null
        request(uri, {
            setRequestProperty("If-Match", asset.etag)
            setRequestProperty("Accept-Encoding", "identity")
            if (start > 0) setRequestProperty("Range", "bytes=$start-")
        }) { response ->
            val status = response.responseCode
            require(status in setOf(200, 206, 412)) { "Trip pack download failed (HTTP $status)." }
            require(status != 412 && response.getHeaderField("ETag") == asset.etag) { "Trip pack changed during transfer." }
            val encoding = response.contentEncoding
            require(encoding == null || encoding.equals("identity", ignoreCase = true)) {
                "Encoded trip pack response is unsupported."
            }
            // A server or proxy may ignore Range and send the whole file: start over instead of never resuming.
            if (status == 200) received = 0L
            require(
                status == 200 || start > 0 &&
                    response.getHeaderField("Content-Range") == "bytes $start-${asset.bytes - 1}/${asset.bytes}",
            ) { "Talus did not return the expected byte range." }
            require(response.contentLengthLong in listOf(-1L, asset.bytes - received)) { "Unexpected file size." }
            // Full HTTP 200 transfers hash bytes inline while streaming to disk so we avoid a redundant full-file re-read.
            val inlineDigest = if (status == 200) MessageDigest.getInstance("SHA-256") else null
            response.inputStream.use { input ->
                writing { FileOutputStream(path, received > 0) }.use { output ->
                    val buffer = ByteArray(IO_BUFFER_BYTES)
                    while (received < asset.bytes) {
                        val size = input.read(buffer, 0, minOf(asset.bytes - received, buffer.size.toLong()).toInt())
                        // Cancelled while blocked in read: do not touch the file or report a short transfer.
                        coroutineContext.ensureActive()
                        if (size < 0) break
                        writing { output.write(buffer, 0, size) }
                        inlineDigest?.update(buffer, 0, size)
                        received += size
                        report(received)
                    }
                    val endedCleanly = received == asset.bytes && input.read() == -1
                    writing { output.fd.sync() }
                    if (!endedCleanly) {
                        coroutineContext.ensureActive()
                        throw IllegalArgumentException("Trip pack transfer ended at the wrong size.")
                    }
                }
            }
            inlineDigestHex = inlineDigest?.digest()?.toHex()
        }
        val verified = if (inlineDigestHex != null) {
            path.isFile && path.length() == asset.bytes && inlineDigestHex == asset.sha256
        } else {
            path.matches(asset)
        }
        if (!verified) {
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
        SearchIndexCache.query(path, terms, bounds)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    private suspend fun <T> request(
        uri: URI,
        configure: HttpURLConnection.() -> Unit = {},
        use: suspend (HttpURLConnection) -> T,
    ): T = coroutineScope {
        val connection = uri.toURL().openConnection() as HttpURLConnection
        // Socket reads ignore coroutine cancellation, so close the connection to release the transfer lock.
        val canceller = launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                connection.disconnect()
            }
        }
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = connectTimeoutMs
            connection.readTimeout = readTimeoutMs
            connection.configure()
            use(connection)
        } catch (error: IOException) {
            ensureActive()
            throw networkFailure(uri, error)
        } finally {
            canceller.cancel()
        }
    }

    private inline fun <T> writing(block: () -> T): T = try {
        block()
    } catch (error: IOException) {
        throw IllegalStateException("Could not save the trip pack. Free some storage and try again.", error)
    }

    companion object {
        private val transferLocks = ConcurrentHashMap<String, Mutex>()

        fun isValidPackId(id: String): Boolean =
            packIdPattern.matches(id) &&
                !id.endsWith(".partial") &&
                id !in setOf("active", "active.staging", "overlays")
    }
}

internal fun discoverLocalOverlays(packDir: File, sharedOverlaysDir: File? = null): List<LocalOverlayLayer> {
    val searchRoots = listOfNotNull(
        packDir.takeIf { it.isDirectory },
        File(packDir, "overlays").takeIf { it.isDirectory },
        sharedOverlaysDir?.takeIf { it.isDirectory },
    )
    val candidatesByRole = listOf(
        OverlayRole.HILLSHADE to listOf("hillshade.pmtiles", "terrain.pmtiles"),
        OverlayRole.IMAGERY to listOf("aerial.pmtiles", "imagery.pmtiles", "ortho.pmtiles"),
        OverlayRole.PUBLIC_LANDS to listOf("blm.pmtiles", "land.pmtiles", "blm.geojson", "land.geojson"),
        OverlayRole.MVUM_ROADS to listOf("mvum.pmtiles", "mvum.geojson"),
        OverlayRole.CONTOURS to listOf("contours.pmtiles", "contours.geojson"),
    )

    // Skip files the map cannot draw so a damaged archive neither shows a dead toggle nor hides a usable sibling.
    return candidatesByRole.mapNotNull { (role, filenames) ->
        searchRoots.asSequence()
            .flatMap { root -> filenames.asSequence().map { File(root, it) } }
            .filter { it.isFile && it.length() > 0L }
            .mapNotNull { localOverlay(role, it) }
            .firstOrNull()
    }
}

private fun localOverlay(role: OverlayRole, file: File): LocalOverlayLayer? {
    if (!file.name.endsWith(".pmtiles", ignoreCase = true)) {
        return LocalOverlayLayer(role, file, isVectorPmtiles = false, isRasterPmtiles = false)
    }
    val info = pmtilesInfo(file)
    if (role == OverlayRole.HILLSHADE || role == OverlayRole.IMAGERY) {
        if (info.tileType !in RASTER_TILE_TYPES) return null
        return LocalOverlayLayer(role, file, isVectorPmtiles = false, isRasterPmtiles = true)
    }
    val sourceLayer = if (info.tileType == 1) info.vectorLayers.firstOrNull() else null
    return sourceLayer?.let {
        LocalOverlayLayer(role, file, isVectorPmtiles = true, isRasterPmtiles = false, sourceLayer = it)
    }
}

/** PMTiles v3 tile types MapLibre draws as raster: PNG, JPEG, WebP, and AVIF. */
internal val RASTER_TILE_TYPES = 2..5

internal data class PmtilesInspectInfo(
    val tileType: Int,
    val vectorLayers: Set<String>,
)

private val EMPTY_PMTILES_INFO = PmtilesInspectInfo(0, emptySet())
private const val PMTILES_INFO_CACHE_MAX = 32

private data class CachedPmtilesInfo(
    val identity: SearchFileIdentity,
    val info: PmtilesInspectInfo,
)

private val pmtilesInfoLock = Any()
private val pmtilesInfoCache = LinkedHashMap<String, CachedPmtilesInfo>(PMTILES_INFO_CACHE_MAX, 0.75f, true)

/**
 * Reads PMTiles v3 tile type and vector layer IDs in a single file open, cached by file identity
 * (`size`, `lastModifiedTime`, `fileKey`) so repeated style rebuilds avoid re-opening and gunzipping archives.
 */
internal fun pmtilesInfo(file: File): PmtilesInspectInfo {
    val before = SearchFileIdentity.read(file) ?: return EMPTY_PMTILES_INFO
    if (before.size < 127L) return EMPTY_PMTILES_INFO
    val key = runCatching { file.canonicalPath }.getOrDefault(file.absolutePath)
    synchronized(pmtilesInfoLock) {
        val hit = pmtilesInfoCache[key]
        if (hit != null && hit.identity == before) {
            return hit.info
        }
    }

    val info = runCatching {
        RandomAccessFile(file, "r").use { raf ->
            val fileLen = raf.length()
            if (fileLen < 127L) return@use EMPTY_PMTILES_INFO
            val header = ByteArray(127)
            raf.readFully(header)
            if (header[0] != 'P'.code.toByte() ||
                header[1] != 'M'.code.toByte() ||
                header[2] != 'T'.code.toByte() ||
                header[3] != 'i'.code.toByte() ||
                header[4] != 'l'.code.toByte() ||
                header[5] != 'e'.code.toByte() ||
                header[6] != 's'.code.toByte() ||
                header[7].toInt() != 3
            ) {
                return@use EMPTY_PMTILES_INFO
            }
            val tileType = header[99].toInt() and 0xff
            if (tileType in RASTER_TILE_TYPES) {
                return@use PmtilesInspectInfo(tileType, emptySet())
            }
            val buffer = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
            val jsonOffset = buffer.getLong(24)
            val jsonLength = buffer.getLong(32)
            val internalCompression = header[97].toInt()
            if (jsonOffset < 127L || jsonLength <= 0L || jsonLength > MAX_PMTILES_METADATA_BYTES) {
                return@use PmtilesInspectInfo(tileType, emptySet())
            }
            if (jsonOffset > fileLen - jsonLength) {
                return@use PmtilesInspectInfo(tileType, emptySet())
            }
            raf.seek(jsonOffset)
            val raw = ByteArray(jsonLength.toInt())
            raf.readFully(raw)
            val decoded = when (internalCompression) {
                1 -> raw
                2 -> GZIPInputStream(ByteArrayInputStream(raw)).use { it.readLimited(MAX_PMTILES_METADATA_BYTES) }
                else -> return@use PmtilesInspectInfo(tileType, emptySet())
            }
            val metadata = JSONObject(decoded.decodeToString())
            val vectorLayers = metadata.optJSONArray("vector_layers")
                ?: return@use PmtilesInspectInfo(tileType, emptySet())
            val layers = buildSet {
                for (i in 0 until vectorLayers.length()) {
                    val id = vectorLayers.optJSONObject(i)?.optString("id").orEmpty()
                    if (id.isNotBlank()) add(id)
                }
            }
            PmtilesInspectInfo(tileType, layers)
        }
    }.getOrDefault(EMPTY_PMTILES_INFO)

    // Cache valid raster archives and vector archives with parsed layers (skip caching hostile/corrupt entries).
    val cacheable = (info.tileType in RASTER_TILE_TYPES) || info.vectorLayers.isNotEmpty()
    if (cacheable && SearchFileIdentity.read(file) == before) {
        synchronized(pmtilesInfoLock) {
            pmtilesInfoCache[key] = CachedPmtilesInfo(before, info)
            while (pmtilesInfoCache.size > PMTILES_INFO_CACHE_MAX) {
                val eldestKey = pmtilesInfoCache.entries.firstOrNull()?.key ?: break
                pmtilesInfoCache.remove(eldestKey)
            }
        }
    }
    return info
}

internal fun pmtilesTileType(file: File): Int = pmtilesInfo(file).tileType

internal fun pmtilesVectorLayers(file: File): Set<String> = pmtilesInfo(file).vectorLayers

internal fun directoryDiskBytes(dir: File): Long =
    if (!dir.exists()) 0L
    else dir.walkTopDown().filter { it.isFile }.sumOf { it.length() }

internal fun formatBytes(bytes: Long): String = when {
    bytes >= 1_000_000L -> {
        val scaled = (bytes / 10_000L) + if (bytes % 10_000L >= 5_000L) 1L else 0L
        val whole = scaled / 100L
        val frac = scaled % 100L
        "$whole.${frac / 10L}${frac % 10L} MB"
    }
    bytes >= 1_000L -> "${(bytes / 1_000L) + if (bytes % 1_000L >= 500L) 1L else 0L} KB"
    else -> "$bytes B"
}

private const val IO_BUFFER_BYTES = 256 * 1024
private val HEX_CHARS = "0123456789abcdef".toCharArray()

private data class SearchFileIdentity(
    val size: Long,
    val lastModifiedTime: FileTime,
    val fileKey: Any?,
) {
    companion object {
        fun read(file: File): SearchFileIdentity? = runCatching {
            val attrs = Files.readAttributes(file.toPath(), BasicFileAttributes::class.java)
            if (!attrs.isRegularFile) return null
            SearchFileIdentity(
                size = attrs.size(),
                lastModifiedTime = attrs.lastModifiedTime(),
                fileKey = attrs.fileKey(),
            )
        }.getOrNull()
    }
}

private class CachedSearchHandle(
    val identity: SearchFileIdentity?,
    private val connection: SQLiteConnection,
    private val unboundedStmt: SQLiteStatement,
    private val boundedStmt: SQLiteStatement,
) {
    private val queryLock = Any()
    var lastUsed: Long = 0L
    var refs: Int = 0
    var retired: Boolean = false

    fun query(terms: String, bounds: GeoBounds?): List<Place> = synchronized(queryLock) {
        val statement = if (bounds == null) unboundedStmt else boundedStmt
        try {
            statement.bindText(1, terms)
            if (bounds != null) {
                statement.bindDouble(2, bounds.west)
                statement.bindDouble(3, bounds.east)
                statement.bindDouble(4, bounds.south)
                statement.bindDouble(5, bounds.north)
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
        } finally {
            statement.reset()
            statement.clearBindings()
        }
    }

    fun closeQuietly() {
        runCatching { unboundedStmt.close() }
        runCatching { boundedStmt.close() }
        runCatching { connection.close() }
    }
}

/**
 * Bounded LRU pool of read-only SQLite connections and prepared FTS5 statements
 * validated against on-disk file identity, avoiding per-keystroke open/prepare/close
 * overhead while retiring stale handles immediately on pack replacement or deletion.
 */
internal object SearchIndexCache {
    internal const val MAX_ENTRIES = 8

    // The text match drives bounded queries, so filter FTS5 hits directly by
    // longitude/latitude instead of scanning every place inside place_bounds.
    private val UNBOUNDED_SQL = """
        SELECT p.name, p.category, p.longitude, p.latitude
        FROM place_search JOIN places AS p ON p.id = place_search.rowid
        WHERE place_search MATCH ?
        ORDER BY bm25(place_search, 10.0, 1.0), p.name, p.id LIMIT 20
    """.trimIndent()

    private val BOUNDED_SQL = """
        SELECT p.name, p.category, p.longitude, p.latitude
        FROM place_search JOIN places AS p ON p.id = place_search.rowid
        WHERE place_search MATCH ?
         AND p.longitude BETWEEN ? AND ? AND p.latitude BETWEEN ? AND ?
        ORDER BY bm25(place_search, 10.0, 1.0), p.name, p.id LIMIT 20
    """.trimIndent()

    private val lock = Any()
    private var tick = 0L
    private val entries = HashMap<String, CachedSearchHandle>()

    internal fun cachedCount(): Int = synchronized(lock) { entries.size }

    internal fun query(file: File, terms: String, bounds: GeoBounds?): List<Place> {
        val handle = acquire(file)
        return try {
            handle.query(terms, bounds)
        } finally {
            release(handle)
        }
    }

    private fun acquire(file: File): CachedSearchHandle {
        val key = canonicalKey(file)
        val before = SearchFileIdentity.read(file)
        var toClose: CachedSearchHandle? = null

        synchronized(lock) {
            val hit = entries[key]
            if (hit != null) {
                if (before != null && hit.identity == before) {
                    hit.lastUsed = ++tick
                    hit.refs++
                    return hit
                }
                entries.remove(key)
                hit.retired = true
                if (hit.refs == 0) toClose = hit
            }
        }
        toClose?.closeQuietly()

        val opened = openHandle(file, before)
        val after = SearchFileIdentity.read(file)
        if (before == null || after != before) {
            opened.retired = true
            opened.refs = 1
            return opened
        }

        val postClose = ArrayList<CachedSearchHandle>()
        val result: CachedSearchHandle
        synchronized(lock) {
            val raced = entries[key]
            if (raced != null && raced.identity == before) {
                raced.lastUsed = ++tick
                raced.refs++
                postClose.add(opened)
                result = raced
            } else {
                if (raced != null) {
                    raced.retired = true
                    if (raced.refs == 0) postClose.add(raced)
                }
                opened.lastUsed = ++tick
                opened.refs = 1
                entries[key] = opened
                while (entries.size > MAX_ENTRIES) {
                    var victimKey: String? = null
                    var victim: CachedSearchHandle? = null
                    for ((entryKey, entry) in entries) {
                        if (entryKey == key) continue
                        if (victim == null || entry.lastUsed < victim.lastUsed) {
                            victimKey = entryKey
                            victim = entry
                        }
                    }
                    if (victimKey == null || victim == null) break
                    entries.remove(victimKey)
                    victim.retired = true
                    if (victim.refs == 0) postClose.add(victim)
                }
                result = opened
            }
        }
        for (handle in postClose) handle.closeQuietly()
        return result
    }

    private fun release(handle: CachedSearchHandle) {
        var shouldClose = false
        synchronized(lock) {
            handle.refs--
            if (handle.refs == 0 && handle.retired) {
                shouldClose = true
            }
        }
        if (shouldClose) handle.closeQuietly()
    }

    internal fun invalidate(file: File) {
        val key = canonicalKey(file)
        var toClose: CachedSearchHandle? = null
        synchronized(lock) {
            val hit = entries.remove(key)
            if (hit != null) {
                hit.retired = true
                if (hit.refs == 0) toClose = hit
            }
        }
        toClose?.closeQuietly()
    }

    private fun openHandle(file: File, identity: SearchFileIdentity?): CachedSearchHandle {
        val connection = BundledSQLiteDriver().open(file.absolutePath, SQLITE_OPEN_READONLY)
        var unbounded: SQLiteStatement? = null
        var bounded: SQLiteStatement? = null
        try {
            connection.execSQL("PRAGMA query_only = ON")
            connection.execSQL("PRAGMA temp_store = MEMORY")
            connection.execSQL("PRAGMA cache_size = -4096")
            unbounded = connection.prepare(UNBOUNDED_SQL)
            bounded = connection.prepare(BOUNDED_SQL)
            return CachedSearchHandle(identity, connection, unbounded, bounded)
        } catch (error: Throwable) {
            runCatching { bounded?.close() }
            runCatching { unbounded?.close() }
            runCatching { connection.close() }
            throw error
        }
    }

    private fun canonicalKey(file: File): String =
        runCatching { file.canonicalPath }.getOrElse { file.absolutePath }
}

private fun File.matches(asset: Asset): Boolean {
    if (!isFile || length() != asset.bytes) return false
    val digest = MessageDigest.getInstance("SHA-256")
    inputStream().use { input ->
        val buffer = ByteArray(IO_BUFFER_BYTES)
        while (true) {
            val length = input.read(buffer)
            if (length < 0) break
            digest.update(buffer, 0, length)
        }
    }
    return digest.digest().toHex() == asset.sha256
}

private fun ByteArray.toHex(): String {
    val chars = CharArray(size * 2)
    for (index in indices) {
        val value = this[index].toInt() and 0xFF
        chars[index * 2] = HEX_CHARS[value ushr 4]
        chars[index * 2 + 1] = HEX_CHARS[value and 0x0F]
    }
    return String(chars)
}

private fun File.holds(bytes: ByteArray): Boolean =
    isFile && length() == bytes.size.toLong() && readBytes().contentEquals(bytes)

internal fun File.writeAtomically(bytes: ByteArray, staging: File = File(parentFile, ".$name.staging")) =
    writeAtomically(staging) { it.write(bytes) }

/** Replaces this file through a synced [staging] sibling, which is removed again if anything fails. */
internal fun File.writeAtomically(staging: File = File(parentFile, ".$name.staging"), write: (OutputStream) -> Unit) {
    try {
        FileOutputStream(staging).use {
            write(it)
            it.fd.sync()
        }
        Files.move(staging.toPath(), toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
    } catch (error: Throwable) {
        staging.delete()
        throw error
    }
    parentFile?.let(::syncDirectory)
}

/** Makes renames inside [directory] survive power loss, where the filesystem allows syncing directories. */
internal fun syncDirectory(directory: File) {
    runCatching { FileChannel.open(directory.toPath(), READ).use { it.force(true) } }
}
