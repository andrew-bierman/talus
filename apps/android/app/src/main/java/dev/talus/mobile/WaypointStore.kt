package dev.talus.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

internal const val MAX_WAYPOINTS = 5_000
internal const val MAX_WAYPOINT_NAME = 80
internal const val MAX_WAYPOINT_NOTE = 500
private const val MAX_WAYPOINT_FILE_BYTES = 32 * 1024 * 1024
private const val WAYPOINT_FILE = "waypoints.json"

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

/**
 * Offline waypoint persistence (`waypoints/waypoints.json`, atomic writes) with GPX 1.1 export.
 */
internal class WaypointStore(private val directory: File) {
    private val lock = Any()
    private val file: File get() = File(directory, WAYPOINT_FILE)

    /** Why the latest load problem hid saved waypoints, for the UI to show; `null` when there was none. */
    @Volatile
    var loadIssue: String? = null
        private set

    /** Newest first. Empty with [loadIssue] set when the file cannot be read, so startup never fails on it. */
    fun list(): List<Waypoint> = synchronized(lock) {
        try {
            readAll().sortedByDescending { it.createdInstant() }
        } catch (error: IOException) {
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
        val all = readAll().toMutableList()
        check(all.size + imported.size <= MAX_WAYPOINTS) { "Waypoint limit of $MAX_WAYPOINTS reached." }
        for (item in imported) {
            val category = WaypointCategory.fromText(item.type)
            all += Waypoint(
                id = UUID.randomUUID().toString(),
                name = item.name.take(MAX_WAYPOINT_NAME).trim().ifEmpty { defaultName(category, all) },
                latitude = item.point.latitude,
                longitude = item.point.longitude,
                category = category,
                note = item.note.take(MAX_WAYPOINT_NOTE).trim(),
                elevationMeters = item.point.elevationMeters,
                createdAtIso = now.toString(),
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
        val all = readAll().sortedBy { it.createdInstant() }
        require(all.isNotEmpty()) { "Save at least one waypoint before exporting GPX." }
        check(exportsDirectory.mkdirs() || exportsDirectory.isDirectory) { "Could not create exports directory." }
        val stamp = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss", Locale.US).withZone(ZoneOffset.UTC).format(now)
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
        if (!source.isFile) return emptyList()
        return try {
            check(source.length() <= MAX_WAYPOINT_FILE_BYTES) { "Waypoint file is too large." }
            val root = JSONObject(source.readText())
            val items = root.optJSONArray("waypoints") ?: JSONArray()
            List(items.length()) { index ->
                val item = items.getJSONObject(index)
                Waypoint(
                    id = item.getString("id"),
                    name = item.getString("name"),
                    latitude = item.getDouble("lat"),
                    longitude = item.getDouble("lon"),
                    category = WaypointCategory.fromText(item.optString("category", "")),
                    note = item.optString("note", ""),
                    elevationMeters = if (item.has("ele") && !item.isNull("ele")) item.getDouble("ele") else null,
                    createdAtIso = item.optString("createdAt", Instant.EPOCH.toString()),
                )
            }
        } catch (error: IOException) {
            // The file may be intact; failing here keeps add() and delete() from overwriting it.
            throw error
        } catch (error: Exception) {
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
    }
}

/** GPX 1.1 document containing one `<wpt>` per waypoint (category in `<type>`, note in `<desc>`). */
internal fun waypointsToGpx11Xml(
    waypoints: List<Waypoint>,
    createdAtIso: String = Instant.now().toString(),
): String {
    require(waypoints.isNotEmpty()) { "GPX export requires at least one waypoint." }
    return buildString {
        appendLine("""<?xml version="1.0" encoding="UTF-8"?>""")
        appendLine("""<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus Android">""")
        appendLine("  <metadata>")
        appendLine("    <name>Talus waypoints</name>")
        appendLine("    <time>${escapeXml(createdAtIso)}</time>")
        appendLine("  </metadata>")
        for (wp in waypoints) {
            val lat = String.format(Locale.US, "%.6f", wp.latitude)
            val lon = String.format(Locale.US, "%.6f", wp.longitude)
            appendLine("""  <wpt lat="$lat" lon="$lon">""")
            wp.elevationMeters?.let { appendLine(String.format(Locale.US, "    <ele>%.1f</ele>", it)) }
            appendLine("    <time>${escapeXml(wp.createdAtIso)}</time>")
            appendLine("    <name>${escapeXml(wp.name)}</name>")
            if (wp.note.isNotBlank()) appendLine("    <desc>${escapeXml(wp.note)}</desc>")
            appendLine("    <type>${escapeXml(wp.category.gpxType)}</type>")
            appendLine("  </wpt>")
        }
        append("</gpx>\n")
    }
}

internal fun waypointsGeoJson(waypoints: List<Waypoint>, activeId: String?): String {
    val features = JSONArray()
    for (wp in waypoints) {
        features.put(
            JSONObject()
                .put("type", "Feature")
                .put(
                    "geometry",
                    JSONObject()
                        .put("type", "Point")
                        .put("coordinates", JSONArray().put(wp.longitude).put(wp.latitude)),
                )
                .put(
                    "properties",
                    JSONObject()
                        .put("id", wp.id)
                        .put("name", wp.name)
                        .put("category", wp.category.name)
                        .put("color", wp.category.colorHex)
                        .put("active", wp.id == activeId),
                ),
        )
    }
    return JSONObject().put("type", "FeatureCollection").put("features", features).toString()
}
