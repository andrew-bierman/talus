package dev.talus.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.w3c.dom.Element
import org.xml.sax.InputSource
import java.io.File
import java.io.StringReader
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import javax.xml.parsers.DocumentBuilderFactory
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

private const val EARTH_RADIUS_METERS = 6_371_008.8
private const val METERS_PER_MILE = 1_609.344
private const val MAX_GPX_BYTES = 16 * 1024 * 1024
private const val JOURNAL_PREFIX = ".recording-"
private val trackIdPattern = Regex("[a-z0-9][a-z0-9._-]{0,79}")

internal data class GpsFix(
    val latitude: Double,
    val longitude: Double,
    val elevationMeters: Double? = null,
    val accuracyMeters: Float? = null,
    val timeEpochMs: Long = System.currentTimeMillis(),
) {
    init {
        require(latitude.isFinite() && latitude in -90.0..90.0) { "Invalid GPS latitude." }
        require(longitude.isFinite() && longitude in -180.0..180.0) { "Invalid GPS longitude." }
    }

    fun toTrackPoint(): TrackPoint = TrackPoint(
        latitude = latitude,
        longitude = longitude,
        elevationMeters = elevationMeters?.takeIf { it.isFinite() },
        timeIso = Instant.ofEpochMilli(timeEpochMs).toString(),
    )
}

internal data class TrackPoint(
    val latitude: Double,
    val longitude: Double,
    val elevationMeters: Double? = null,
    val timeIso: String? = null,
) {
    init {
        require(latitude.isFinite() && latitude in -90.0..90.0) { "Invalid track point latitude." }
        require(longitude.isFinite() && longitude in -180.0..180.0) { "Invalid track point longitude." }
        if (elevationMeters != null) {
            require(elevationMeters.isFinite()) { "Invalid track point elevation." }
        }
    }
}

internal data class SavedTrack(
    val id: String,
    val name: String,
    val file: File,
    val points: List<TrackPoint>,
    val distanceMeters: Double,
    val createdAtIso: String,
) {
    val pointCount: Int get() = points.size
}

/**
 * Pure Kotlin/JVM offline breadcrumb track recorder + GPX 1.1 persistence store (`tracks/<id>.gpx`).
 *
 * Each recording is journaled to `tracks/.recording-*.jsonl` as fixes arrive. When Android kills the process
 * mid-recording, the next [listSavedTracks] turns the journal into a saved track. Use one recorder per
 * directory at a time: listing from a second instance would claim the first one's live journal.
 */
internal class TrackRecorder(private val tracksDirectory: File) {
    private var recordingName: String? = null
    private val activePoints = mutableListOf<TrackPoint>()
    private var journal: File? = null

    val isRecording: Boolean get() = recordingName != null
    val currentPoints: List<TrackPoint> get() = activePoints.toList()
    val currentDistanceMeters: Double get() = totalDistanceMeters(activePoints)

    fun start(name: String = defaultTrackName()): List<TrackPoint> {
        recordingName = name.trim().ifEmpty { defaultTrackName() }
        activePoints.clear()
        // An unwritable journal must not stop the recording itself.
        journal = runCatching {
            tracksDirectory.mkdirs()
            File(tracksDirectory, "$JOURNAL_PREFIX${UUID.randomUUID()}.jsonl").apply {
                val header = JSONObject().put("name", recordingName).put("startedAt", Instant.now().toString())
                writeText("$header\n")
            }
        }.getOrNull()
        return emptyList()
    }

    fun recordFix(fix: GpsFix): List<TrackPoint> = recordPoint(fix.toTrackPoint())

    fun recordPoint(point: TrackPoint): List<TrackPoint> {
        if (!isRecording) return emptyList()
        val last = activePoints.lastOrNull()
        // Deduplicate exact duplicate fixes while preserving fine-grained trail breadcrumbs
        if (last != null && last.latitude == point.latitude && last.longitude == point.longitude) {
            return activePoints.toList()
        }
        activePoints.add(point)
        // No fsync: this runs on the location callback thread, and the page cache outlives a killed process.
        runCatching { journal?.appendText("${point.toJournalLine()}\n") }
        return activePoints.toList()
    }

    fun discard() {
        recordingName = null
        activePoints.clear()
        journal?.delete()
        journal = null
    }

    fun stopAndSave(customName: String? = null, now: Instant = Instant.now()): SavedTrack {
        check(isRecording) { "No track recording is currently active." }
        val points = activePoints.toList()
        require(points.isNotEmpty()) { "Record at least one GPS point before saving a GPX track." }
        val finalName = customName?.trim()?.takeIf { it.isNotEmpty() }
            ?: recordingName
            ?: defaultTrackName(now)

        // Forget the recording only once it is on disk, so a full device can be cleaned up and retried.
        val saved = saveTrack(finalName, points, now)
        discard()
        return saved
    }

    fun saveTrack(name: String, points: List<TrackPoint>, now: Instant = Instant.now()): SavedTrack {
        require(points.isNotEmpty()) { "GPX track requires at least one coordinate." }
        check(tracksDirectory.mkdirs() || tracksDirectory.isDirectory) {
            "Could not create offline tracks directory."
        }
        val cleanName = name.trim().ifEmpty { defaultTrackName(now) }
        val stamp = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss", Locale.US)
            .withZone(ZoneOffset.UTC)
            .format(now)
        val slug = cleanName.lowercase(Locale.US)
            .replace(Regex("[^a-z0-9]+"), "-")
            .trim('-')
            .take(36)
            .ifEmpty { "track" }
        var candidateId = "$stamp-$slug"
        var suffix = 2
        while (File(tracksDirectory, "$candidateId.gpx").exists()) {
            candidateId = "$stamp-$slug-$suffix"
            suffix++
        }

        val xml = toGpx11Xml(cleanName, points, now.toString())
        val targetFile = File(tracksDirectory, "$candidateId.gpx")
        targetFile.writeAtomically(xml.encodeToByteArray())

        return SavedTrack(
            id = candidateId,
            name = cleanName,
            file = targetFile,
            points = points,
            distanceMeters = totalDistanceMeters(points),
            createdAtIso = now.toString(),
        )
    }

    fun listSavedTracks(): List<SavedTrack> {
        if (!tracksDirectory.isDirectory) return emptyList()
        recoverInterruptedRecordings()
        return tracksDirectory.listFiles().orEmpty()
            .filter { file ->
                file.isFile &&
                    file.name.endsWith(".gpx") &&
                    !file.name.startsWith(".") &&
                    file.length() in 1..MAX_GPX_BYTES.toLong() &&
                    trackIdPattern.matches(file.name.removeSuffix(".gpx"))
            }
            .mapNotNull { file ->
                runCatching { loadTrackFile(file) }.getOrNull()
            }
            .sortedByDescending { it.id }
    }

    fun deleteTrack(trackId: String): Boolean {
        val cleanId = trackId.trim()
        require(trackIdPattern.matches(cleanId)) { "Invalid track identifier." }
        val target = File(tracksDirectory, "$cleanId.gpx")
        return target.isFile && target.delete()
    }

    private fun recoverInterruptedRecordings() {
        val interrupted = tracksDirectory.listFiles().orEmpty()
            .filter { it.isFile && it.name.startsWith(JOURNAL_PREFIX) && it != journal }
        for (file in interrupted) {
            // A journal that cannot be saved yet, for example on a full device, stays for the next attempt.
            runCatching {
                // The header and a line torn by the kill have no coordinates and are skipped as points.
                val lines = file.readLines().mapNotNull { runCatching { JSONObject(it) }.getOrNull() }
                val points = lines.mapNotNull { runCatching { it.toJournaledPoint() }.getOrNull() }
                if (points.isNotEmpty()) {
                    val name = lines.firstNotNullOfOrNull { it.optString("name").ifBlank { null } } ?: "Trail"
                    val startedAt = lines.firstNotNullOfOrNull {
                        runCatching { Instant.parse(it.optString("startedAt")) }.getOrNull()
                    } ?: Instant.ofEpochMilli(file.lastModified())
                    saveTrack("$name (recovered)", points, startedAt)
                }
                file.delete()
            }
        }
    }

    private fun loadTrackFile(file: File): SavedTrack {
        val xml = file.inputStream().use { it.readLimited(MAX_GPX_BYTES) }.decodeToString()
        val parsed = parseGpx11Xml(xml)
        return SavedTrack(
            id = file.name.removeSuffix(".gpx"),
            name = parsed.name.ifBlank { file.name.removeSuffix(".gpx") },
            file = file,
            points = parsed.points,
            distanceMeters = totalDistanceMeters(parsed.points),
            createdAtIso = parsed.createdAtIso.ifBlank {
                Instant.ofEpochMilli(file.lastModified()).toString()
            },
        )
    }

    companion object {
        fun defaultTrackName(now: Instant = Instant.now()): String {
            val formatted = DateTimeFormatter.ofPattern("MMM d HH:mm", Locale.US)
                .withZone(ZoneOffset.UTC)
                .format(now)
            return "Trail $formatted"
        }
    }
}

private fun TrackPoint.toJournalLine(): String = JSONObject()
    .put("lat", latitude)
    .put("lon", longitude)
    .apply {
        elevationMeters?.let { put("ele", it) }
        timeIso?.let { put("time", it) }
    }
    .toString()

private fun JSONObject.toJournaledPoint(): TrackPoint = TrackPoint(
    latitude = getDouble("lat"),
    longitude = getDouble("lon"),
    elevationMeters = if (has("ele")) getDouble("ele") else null,
    timeIso = if (has("time")) getString("time") else null,
)

internal data class ParsedGpxTrack(
    val name: String,
    val createdAtIso: String,
    val points: List<TrackPoint>,
)

internal fun haversineMeters(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
    val dLat = Math.toRadians(lat2 - lat1)
    val dLon = Math.toRadians(lon2 - lon1)
    val rLat1 = Math.toRadians(lat1)
    val rLat2 = Math.toRadians(lat2)
    val a = sin(dLat / 2.0).pow(2) + cos(rLat1) * cos(rLat2) * sin(dLon / 2.0).pow(2)
    val c = 2.0 * asin(sqrt(a.coerceIn(0.0, 1.0)))
    return EARTH_RADIUS_METERS * c
}

internal fun totalDistanceMeters(points: List<TrackPoint>): Double {
    if (points.size < 2) return 0.0
    var sum = 0.0
    for (i in 1 until points.size) {
        val prev = points[i - 1]
        val curr = points[i]
        sum += haversineMeters(prev.latitude, prev.longitude, curr.latitude, curr.longitude)
    }
    return sum
}

internal fun formatDistance(meters: Double): String {
    val miles = meters / METERS_PER_MILE
    return if (meters >= 1_000.0) {
        String.format(Locale.US, "%.2f km (%.2f mi)", meters / 1_000.0, miles)
    } else {
        String.format(Locale.US, "%.0f m (%.2f mi)", meters, miles)
    }
}

internal fun toGpx11Xml(
    name: String,
    points: List<TrackPoint>,
    createdAtIso: String = Instant.now().toString(),
): String {
    require(points.isNotEmpty()) { "GPX 1.1 export requires at least one track point." }
    val escapedName = escapeXml(name.trim().ifEmpty { "Talus Track" })
    val escapedCreated = escapeXml(createdAtIso)
    return buildString {
        appendLine("""<?xml version="1.0" encoding="UTF-8"?>""")
        appendLine("""<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus Android">""")
        appendLine("  <metadata>")
        appendLine("    <name>$escapedName</name>")
        appendLine("    <time>$escapedCreated</time>")
        appendLine("  </metadata>")
        appendLine("  <trk>")
        appendLine("    <name>$escapedName</name>")
        appendLine("    <trkseg>")
        for (pt in points) {
            val latStr = String.format(Locale.US, "%.6f", pt.latitude)
            val lonStr = String.format(Locale.US, "%.6f", pt.longitude)
            if (pt.elevationMeters == null && pt.timeIso.isNullOrBlank()) {
                appendLine("""      <trkpt lat="$latStr" lon="$lonStr"/>""")
            } else {
                appendLine("""      <trkpt lat="$latStr" lon="$lonStr">""")
                if (pt.elevationMeters != null) {
                    appendLine(String.format(Locale.US, "        <ele>%.1f</ele>", pt.elevationMeters))
                }
                if (!pt.timeIso.isNullOrBlank()) {
                    appendLine("        <time>${escapeXml(pt.timeIso)}</time>")
                }
                appendLine("      </trkpt>")
            }
        }
        appendLine("    </trkseg>")
        appendLine("  </trk>")
        append("</gpx>\n")
    }
}

internal fun parseGpx11Xml(xml: String): ParsedGpxTrack {
    val factory = DocumentBuilderFactory.newInstance().apply {
        isNamespaceAware = true
        runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
        runCatching { setFeature("http://xml.org/sax/features/external-general-entities", false) }
        runCatching { setFeature("http://xml.org/sax/features/external-parameter-entities", false) }
        isExpandEntityReferences = false
    }
    val doc = try {
        factory.newDocumentBuilder().parse(InputSource(StringReader(xml)))
    } catch (error: Exception) {
        throw IllegalArgumentException("Invalid GPX XML document.", error)
    }
    val root = doc.documentElement ?: throw IllegalArgumentException("Empty GPX document.")
    val rootName = root.localName ?: root.tagName
    val ns = root.namespaceURI
    require(
        rootName == "gpx" &&
            ns in setOf(null, "", "http://www.topografix.com/GPX/1/0", "http://www.topografix.com/GPX/1/1"),
    ) { "Expected a GPX 1.0 or 1.1 root element." }

    fun Element.directChildren(tag: String): List<Element> {
        val nodes = childNodes
        return buildList {
            for (i in 0 until nodes.length) {
                val n = nodes.item(i)
                if (n is Element && (n.localName ?: n.tagName) == tag) {
                    add(n)
                }
            }
        }
    }

    fun parsePointElement(el: Element): TrackPoint {
        val lat = el.getAttribute("lat").trim().toDoubleOrNull()
            ?: throw IllegalArgumentException("GPX point is missing lat.")
        val lon = el.getAttribute("lon").trim().toDoubleOrNull()
            ?: throw IllegalArgumentException("GPX point is missing lon.")
        val ele = el.directChildren("ele").firstOrNull()?.textContent?.trim()?.toDoubleOrNull()
        val time = el.directChildren("time").firstOrNull()?.textContent?.trim()?.takeIf { it.isNotEmpty() }
        return TrackPoint(latitude = lat, longitude = lon, elevationMeters = ele, timeIso = time)
    }

    val metadata = root.directChildren("metadata").firstOrNull()
    val metaName = metadata?.directChildren("name")?.firstOrNull()?.textContent?.trim().orEmpty()
    val metaTime = metadata?.directChildren("time")?.firstOrNull()?.textContent?.trim().orEmpty()

    val tracks = root.directChildren("trk")
    val trkName = tracks.firstOrNull()?.directChildren("name")?.firstOrNull()?.textContent?.trim().orEmpty()

    val points = buildList {
        for (trk in tracks) {
            for (seg in trk.directChildren("trkseg")) {
                for (pt in seg.directChildren("trkpt")) {
                    add(parsePointElement(pt))
                }
            }
        }
        if (isEmpty()) {
            for (rte in root.directChildren("rte")) {
                for (pt in rte.directChildren("rtept")) {
                    add(parsePointElement(pt))
                }
            }
        }
        if (isEmpty()) {
            for (wpt in root.directChildren("wpt")) {
                add(parsePointElement(wpt))
            }
        }
    }
    require(points.isNotEmpty()) { "GPX document contains no track, route, or waypoint coordinates." }

    return ParsedGpxTrack(
        name = trkName.ifBlank { metaName.ifBlank { "Saved Track" } },
        createdAtIso = metaTime,
        points = points,
    )
}

internal fun gpsLocationGeoJson(fix: GpsFix?): String {
    val features = JSONArray()
    if (fix != null) {
        features.put(
            JSONObject()
                .put("type", "Feature")
                .put(
                    "geometry",
                    JSONObject()
                        .put("type", "Point")
                        .put("coordinates", JSONArray().put(fix.longitude).put(fix.latitude)),
                )
                .put(
                    "properties",
                    JSONObject().apply {
                        fix.elevationMeters?.let { put("ele", it) }
                        fix.accuracyMeters?.let { put("accuracy", it.toDouble()) }
                    },
                ),
        )
    }
    return JSONObject()
        .put("type", "FeatureCollection")
        .put("features", features)
        .toString()
}

internal fun trackGeoJson(points: List<TrackPoint>): String {
    val features = JSONArray()
    if (points.size >= 2) {
        val coords = JSONArray()
        for (pt in points) {
            coords.put(JSONArray().put(pt.longitude).put(pt.latitude))
        }
        features.put(
            JSONObject()
                .put("type", "Feature")
                .put("geometry", JSONObject().put("type", "LineString").put("coordinates", coords))
                .put("properties", JSONObject().put("kind", "line")),
        )
    }
    for ((index, pt) in points.withIndex()) {
        val role = when (index) {
            0 -> "start"
            points.lastIndex -> "end"
            else -> "crumb"
        }
        features.put(
            JSONObject()
                .put("type", "Feature")
                .put(
                    "geometry",
                    JSONObject()
                        .put("type", "Point")
                        .put("coordinates", JSONArray().put(pt.longitude).put(pt.latitude)),
                )
                .put("properties", JSONObject().put("kind", "point").put("role", role)),
        )
    }
    return JSONObject()
        .put("type", "FeatureCollection")
        .put("features", features)
        .toString()
}

/** Escapes markup and drops characters XML 1.0 forbids, which would make the whole GPX file unreadable. */
internal fun escapeXml(raw: String): String = buildString(raw.length) {
    var index = 0
    while (index < raw.length) {
        val codePoint = raw.codePointAt(index)
        index += Character.charCount(codePoint)
        when (codePoint) {
            '&'.code -> append("&amp;")
            '<'.code -> append("&lt;")
            '>'.code -> append("&gt;")
            '"'.code -> append("&quot;")
            '\''.code -> append("&apos;")
            0x9, 0xA, 0xD, in 0x20..0xD7FF, in 0xE000..0xFFFD, in 0x10000..0x10FFFF -> appendCodePoint(codePoint)
        }
    }
}
