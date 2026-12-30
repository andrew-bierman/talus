package dev.talus.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.nio.file.attribute.BasicFileAttributes
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import kotlin.math.abs

internal const val MAX_WAYPOINTS = 5_000
internal const val MAX_WAYPOINT_NAME = 80
internal const val MAX_WAYPOINT_NOTE = 500
private const val MAX_WAYPOINT_FILE_BYTES = 32 * 1024 * 1024
private const val WAYPOINT_FILE = "waypoints.json"
private val GPX_EXPORT_STAMP_FORMAT: DateTimeFormatter =
    DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss", Locale.US).withZone(ZoneOffset.UTC)

internal enum class WaypointCategory(val label: String, val gpxType: String, val colorHex: String) {
    CAMP("Camp", "Camp", "#34C759"),
    TRAILHEAD("Trailhead", "Trailhead", "#FF9500"),
    WATER("Water", "Water", "#30B0C7"),
    HAZARD("Hazard", "Hazard", "#FFCC00"),
    FUEL("Fuel", "Fuel", "#A2845E"),
    PASS("Pass", "Pass", "#AF52DE"),
    OTHER("Other", "Other", "#8E8E93"),
    ;

    companion object {
        /** Tolerant lookup for stored or imported GPX `<type>` values; unknown values map to [OTHER]. */
        fun fromText(raw: String?): WaypointCategory {
            val key = raw?.trim().orEmpty()
            return entries.firstOrNull {
                it.name.equals(key, ignoreCase = true) || it.gpxType.equals(key, ignoreCase = true)
            } ?: OTHER
        }
    }
}

internal data class Waypoint(
    val id: String,
    val name: String,
    val latitude: Double,
    val longitude: Double,
    val category: WaypointCategory = WaypointCategory.CAMP,
    val note: String = "",
    val elevationMeters: Double? = null,
    val createdAtIso: String = Instant.now().toString(),
) {
    init {
        require(id.isNotBlank()) { "Waypoint id is required." }
        require(name.isNotBlank() && name.length <= MAX_WAYPOINT_NAME) {
            "Waypoint name must be 1-$MAX_WAYPOINT_NAME characters."
        }
        require(note.length <= MAX_WAYPOINT_NOTE) { "Waypoint note must not exceed $MAX_WAYPOINT_NOTE characters." }
        require(latitude.isFinite() && latitude in -90.0..90.0) { "Invalid waypoint latitude." }
        require(longitude.isFinite() && longitude in -180.0..180.0) { "Invalid waypoint longitude." }
        if (elevationMeters != null) {
            require(elevationMeters.isFinite()) { "Invalid waypoint elevation." }
        }
    }
}

private fun Waypoint.createdInstant(): Instant =
    runCatching { Instant.parse(createdAtIso) }.getOrDefault(Instant.EPOCH)

private data class WaypointFileStamp(
    val mtimeSeconds: Long,
    val mtimeNanos: Int,
    val size: Long,
    val fileKey: Any?,
)

private fun readWaypointFileStamp(source: File): WaypointFileStamp? =
    try {
        val attrs = Files.readAttributes(source.toPath(), BasicFileAttributes::class.java)
        if (!attrs.isRegularFile) {
            null
        } else {
            val instant = attrs.lastModifiedTime().toInstant()
            WaypointFileStamp(instant.epochSecond, instant.nano, attrs.size(), attrs.fileKey())
        }
    } catch (_: IOException) {
        null
    }

private fun sortWaypointsNewestFirst(waypoints: List<Waypoint>): List<Waypoint> {
    if (waypoints.size <= 1) return waypoints
    val stamped = ArrayList<Pair<Waypoint, Instant>>(waypoints.size)
    for (wp in waypoints) {
        stamped.add(wp to wp.createdInstant())
    }
    stamped.sortByDescending { it.second }
    return ArrayList<Waypoint>(stamped.size).apply {
        for (pair in stamped) add(pair.first)
    }
}

private fun sortWaypointsOldestFirst(waypoints: List<Waypoint>): List<Waypoint> {
    if (waypoints.size <= 1) return waypoints
    val stamped = ArrayList<Pair<Waypoint, Instant>>(waypoints.size)
    for (wp in waypoints) {
        stamped.add(wp to wp.createdInstant())
    }
    stamped.sortBy { it.second }
    return ArrayList<Waypoint>(stamped.size).apply {
        for (pair in stamped) add(pair.first)
    }
}

/**
 * Offline waypoint persistence (`waypoints/waypoints.json`, atomic writes) with GPX 1.1 export.
 */
internal class WaypointStore(private val directory: File) {
    private val lock = Any()
    private val file: File get() = File(directory, WAYPOINT_FILE)
    private var cachedStamp: WaypointFileStamp? = null
    private var cachedRaw: List<Waypoint>? = null
    private var cachedSorted: List<Waypoint>? = null

    /** Why the latest load problem hid saved waypoints, for the UI to show; `null` when there was none. */
    @Volatile
    var loadIssue: String? = null
        private set

    private fun clearCache() {
        cachedStamp = null
        cachedRaw = null
        cachedSorted = null
    }

    /** Newest first. Empty with [loadIssue] set when the file cannot be read, so startup never fails on it. */
    fun list(): List<Waypoint> = synchronized(lock) {
        try {
            val stamp = readWaypointFileStamp(file)
            if (stamp == null) {
                clearCache()
                return@synchronized emptyList()
            }
            if (stamp == cachedStamp) {
                cachedSorted?.let { return@synchronized it }
                cachedRaw?.let { raw ->
                    return@synchronized sortWaypointsNewestFirst(raw).also { cachedSorted = it }
                }
            }
            val raw = readAll()
            sortWaypointsNewestFirst(raw).also { sorted ->
                if (cachedStamp != null) cachedSorted = sorted
            }
        } catch (error: IOException) {
            clearCache()
            loadIssue = "Saved waypoints could not be read from storage. They have not been changed."
            emptyList()
        }
    }

    fun add(
        name: String,
        latitude: Double,
        longitude: Double,
        category: WaypointCategory = WaypointCategory.CAMP,
        note: String = "",
        elevationMeters: Double? = null,
        now: Instant = Instant.now(),
    ): Waypoint = synchronized(lock) {
        val existing = readAll()
        check(existing.size < MAX_WAYPOINTS) { "Waypoint limit of $MAX_WAYPOINTS reached." }
        val cleanName = name.trim().ifEmpty { defaultName(category, existing) }
        val waypoint = Waypoint(
            id = UUID.randomUUID().toString(),
            name = cleanName,
            latitude = latitude,
            longitude = longitude,
            category = category,
            note = note.trim(),
            elevationMeters = elevationMeters,
            createdAtIso = now.toString(),
        )
        writeAll(existing + waypoint)
        waypoint
    }

    /** Adds every waypoint in one write, or none. A name or note that is too long is cut. */
    fun addAll(imported: List<GpxWaypoint>, now: Instant = Instant.now()) = synchronized(lock) {
        val existing = readAll()
        check(existing.size + imported.size <= MAX_WAYPOINTS) { "Waypoint limit of $MAX_WAYPOINTS reached." }
        val all = ArrayList<Waypoint>(existing.size + imported.size).apply { addAll(existing) }
        val categoryCounts = IntArray(WaypointCategory.entries.size)
        for (wp in existing) {
            categoryCounts[wp.category.ordinal]++
        }
        val createdAtIso = now.toString()
        for (item in imported) {
            val category = WaypointCategory.fromText(item.type)
            val nextNumber = ++categoryCounts[category.ordinal]
            val cleanName = item.name.take(MAX_WAYPOINT_NAME).trim().ifEmpty { "${category.label} $nextNumber" }
            all += Waypoint(
                id = UUID.randomUUID().toString(),
                name = cleanName,
                latitude = item.point.latitude,
                longitude = item.point.longitude,
                category = category,
                note = item.note.take(MAX_WAYPOINT_NOTE).trim(),
                elevationMeters = item.point.elevationMeters,
                createdAtIso = createdAtIso,
            )
        }
        writeAll(all)
    }

    fun delete(id: String): Boolean = synchronized(lock) {
        val existing = readAll()
        val remaining = existing.filterNot { it.id == id }
        if (remaining.size == existing.size) return@synchronized false
        writeAll(remaining)
        true
    }

    /** Writes `<exportsDir>/talus-waypoints-<utc>.gpx` and returns it. */
    fun exportGpx(exportsDirectory: File, now: Instant = Instant.now()): File = synchronized(lock) {
        val all = sortWaypointsOldestFirst(readAll())
        require(all.isNotEmpty()) { "Save at least one waypoint before exporting GPX." }
        check(exportsDirectory.mkdirs() || exportsDirectory.isDirectory) { "Could not create exports directory." }
        val stamp = GPX_EXPORT_STAMP_FORMAT.format(now)
        val target = File(exportsDirectory, "talus-waypoints-$stamp.gpx")
        target.writeAtomically(waypointsToGpx11Xml(all, now.toString()).encodeToByteArray())
        target
    }

    private fun defaultName(category: WaypointCategory, existing: List<Waypoint>): String {
        val next = existing.count { it.category == category } + 1
        return "${category.label} $next"
    }

    private fun readAll(): List<Waypoint> {
        val source = file
        val before = readWaypointFileStamp(source)
        if (before == null) {
            clearCache()
            return emptyList()
        }
        if (before == cachedStamp) {
            cachedRaw?.let { return it }
        }
        return try {
            check(before.size <= MAX_WAYPOINT_FILE_BYTES) { "Waypoint file is too large." }
            val root = JSONObject(source.readText())
            val items = root.optJSONArray("waypoints") ?: JSONArray()
            val epochIso = Instant.EPOCH.toString()
            val loaded = List(items.length()) { index ->
                val item = items.getJSONObject(index)
                Waypoint(
                    id = item.getString("id"),
                    name = item.getString("name"),
                    latitude = item.getDouble("lat"),
                    longitude = item.getDouble("lon"),
                    category = WaypointCategory.fromText(item.optString("category", "")),
                    note = item.optString("note", ""),
                    elevationMeters = if (item.has("ele") && !item.isNull("ele")) item.getDouble("ele") else null,
                    createdAtIso = item.optString("createdAt", epochIso),
                )
            }
            if (readWaypointFileStamp(source) == before) {
                cachedStamp = before
                cachedRaw = loaded
                cachedSorted = null
            } else {
                clearCache()
            }
            loaded
        } catch (error: IOException) {
            clearCache()
            // The file may be intact; failing here keeps add() and delete() from overwriting it.
            throw error
        } catch (error: Exception) {
            clearCache()
            // Never silently destroy user data: move the damaged file aside and start fresh.
            val aside = File(directory, "$WAYPOINT_FILE.corrupt-${System.currentTimeMillis()}")
            Files.move(source.toPath(), aside.toPath(), REPLACE_EXISTING)
            loadIssue = "Saved waypoints were damaged and have been set aside as ${aside.name}."
            emptyList()
        }
    }

    private fun writeAll(waypoints: List<Waypoint>) {
        check(directory.mkdirs() || directory.isDirectory) { "Could not create waypoint directory." }
        val items = JSONArray()
        for (wp in waypoints) {
            items.put(
                JSONObject()
                    .put("id", wp.id)
                    .put("name", wp.name)
                    .put("lat", wp.latitude)
                    .put("lon", wp.longitude)
                    .put("category", wp.category.name)
                    .put("note", wp.note)
                    .put("createdAt", wp.createdAtIso)
                    .apply { wp.elevationMeters?.let { put("ele", it) } },
            )
        }
        val body = JSONObject().put("version", 1).put("waypoints", items).toString()
        file.writeAtomically(body.encodeToByteArray(), staging = File(directory, "$WAYPOINT_FILE.staging"))
        val snapshot = waypoints.toList()
        val stamp = readWaypointFileStamp(file)
        if (stamp != null) {
            cachedStamp = stamp
            cachedRaw = snapshot
            cachedSorted = null
        } else {
            clearCache()
        }
    }
}

private fun StringBuilder.appendWaypointFixedDecimal(value: Double, decimals: Int) {
    if (!value.isFinite() || abs(value) >= 1e11) {
        append(String.format(Locale.US, "%.${decimals}f", value))
        return
    }
    val scale = if (decimals == 6) 1_000_000.0 else 10.0
    val intScale = if (decimals == 6) 1_000_000L else 10L
    val scaled = Math.rint(value * scale).toLong()
    if (scaled < 0L) append('-')
    val absScaled = if (scaled < 0L) -scaled else scaled
    append(absScaled / intScale)
    append('.')
    val frac = absScaled % intScale
    if (decimals == 6) {
        var divisor = 100_000L
        while (divisor >= 1L) {
            append(('0'.code + ((frac / divisor) % 10L).toInt()).toChar())
            divisor /= 10L
        }
    } else {
        append(('0'.code + frac.toInt()).toChar())
    }
}

private fun StringBuilder.appendJsonString(value: String) {
    append('"')
    for (i in 0 until value.length) {
        val ch = value[i]
        when (ch) {
            '"' -> append("\\\"")
            '\\' -> append("\\\\")
            '\b' -> append("\\b")
            '\u000C' -> append("\\f")
            '\n' -> append("\\n")
            '\r' -> append("\\r")
            '\t' -> append("\\t")
            else -> if (ch.code < 0x20) {
                val hex = "0123456789abcdef"
                val code = ch.code
                append("\\u00")
                append(hex[(code ushr 4) and 0xF])
                append(hex[code and 0xF])
            } else {
                append(ch)
            }
        }
    }
    append('"')
}

/** GPX 1.1 document containing one `<wpt>` per waypoint (category in `<type>`, note in `<desc>`). */
internal fun waypointsToGpx11Xml(
    waypoints: List<Waypoint>,
    createdAtIso: String = Instant.now().toString(),
): String {
    require(waypoints.isNotEmpty()) { "GPX export requires at least one waypoint." }
    return buildString(192 + waypoints.size * 220) {
        append("""<?xml version="1.0" encoding="UTF-8"?>""").append('\n')
        append("""<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus Android">""").append('\n')
        append("  <metadata>\n")
        append("    <name>Talus waypoints</name>\n")
        append("    <time>").append(escapeXml(createdAtIso)).append("</time>\n")
        append("  </metadata>\n")
        for (wp in waypoints) {
            append("""  <wpt lat="""")
            appendWaypointFixedDecimal(wp.latitude, 6)
            append("""" lon="""")
            appendWaypointFixedDecimal(wp.longitude, 6)
            append("\">\n")
            wp.elevationMeters?.let { ele ->
                append("    <ele>")
                appendWaypointFixedDecimal(ele, 1)
                append("</ele>\n")
            }
            append("    <time>").append(escapeXml(wp.createdAtIso)).append("</time>\n")
            append("    <name>").append(escapeXml(wp.name)).append("</name>\n")
            if (wp.note.isNotBlank()) {
                append("    <desc>").append(escapeXml(wp.note)).append("</desc>\n")
            }
            append("    <type>").append(escapeXml(wp.category.gpxType)).append("</type>\n")
            append("  </wpt>\n")
        }
        append("</gpx>\n")
    }
}

internal fun waypointsGeoJson(waypoints: List<Waypoint>, activeId: String?): String =
    buildString(48 + waypoints.size * 160) {
        append("""{"type":"FeatureCollection","features":[""")
        for ((index, wp) in waypoints.withIndex()) {
            if (index > 0) append(',')
            append("""{"type":"Feature","geometry":{"type":"Point","coordinates":[""")
            append(wp.longitude)
            append(',')
            append(wp.latitude)
            append("""]},"properties":{"id":""")
            appendJsonString(wp.id)
            append(""","name":""")
            appendJsonString(wp.name)
            append(""","category":""")
            appendJsonString(wp.category.name)
            append(""","color":""")
            appendJsonString(wp.category.colorHex)
            append(""","active":""")
            append(wp.id == activeId)
            append("}}")
        }
        append("]}")
    }
