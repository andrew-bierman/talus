package dev.talus.mobile

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.Locale

internal const val MAX_IMPORT_BYTES = 64L * 1024 * 1024
internal const val MAX_IMPORT_LINES = 500

/** A track or route that will be saved as its own track. */
internal data class ImportedLine(val name: String, val segments: List<List<TrackPoint>>) {
    val distanceMeters = segments.sumOf(::totalDistanceMeters)
}

/** What a GPX file holds, for the person to check. Nothing is saved until [saveImport]. */
internal data class GpxImport(
    val lines: List<ImportedLine>,
    val waypoints: List<GpxWaypoint>,
) {
    /** Waypoints whose name or note is longer than Talus keeps. */
    val shortenedWaypoints = waypoints.count { it.name.length > MAX_WAYPOINT_NAME || it.note.length > MAX_WAYPOINT_NOTE }
}

/**
 * Reads a file another app hands over, by way of [copy], which is always removed again. [takenNames] are the saved
 * tracks' names and [waypointRoom] is how many more waypoints fit. Every refusal says why.
 */
internal fun readImport(
    fileName: String,
    copy: File,
    takenNames: Set<String>,
    waypointRoom: Int,
    open: () -> InputStream?,
): GpxImport {
    val document = try {
        // The app that owns the file words its own failures, so none of them reach the person.
        val source = runCatching(open).getOrNull() ?: throw IOException("The file could not be opened.")
        source.use { copyLimited(it, copy) }
        require(copy.length() > 0) { "That file is empty." }
        copy.inputStream().use { readGpx(it, maxWaypoints = MAX_WAYPOINTS) }
    } finally {
        copy.delete()
    }
    val paths = document.tracks + document.routes
    require(paths.isNotEmpty() || document.waypoints.isNotEmpty()) { "This GPX file has no tracks, routes or waypoints." }
    require(paths.size <= MAX_IMPORT_LINES) {
        "This GPX file has %,d tracks and routes. Talus imports %,d at most.".format(Locale.US, paths.size, MAX_IMPORT_LINES)
    }
    require(document.waypoints.size <= waypointRoom) {
        "This GPX file has %,d waypoints, and Talus has room for %,d more."
            .format(Locale.US, document.waypoints.size, waypointRoom)
    }
    val fallback = singleLine(document.name).ifEmpty { singleLine(fileName.removeSuffix(".gpx")) }.ifEmpty { "Imported track" }
    val taken = takenNames.toHashSet()
    return GpxImport(
        lines = paths.map { path ->
            ImportedLine(unusedName(singleLine(path.name).ifEmpty { fallback }, taken).also(taken::add), path.segments)
        },
        waypoints = document.waypoints,
    )
}

/** Saves everything or, when any part fails, nothing. */
internal fun saveImport(import: GpxImport, tracks: TrackRecorder, waypoints: WaypointStore): List<SavedTrack> {
    val saved = mutableListOf<SavedTrack>()
    try {
        for (line in import.lines) saved += tracks.saveTrack(line.name, line.segments)
        if (import.waypoints.isNotEmpty()) waypoints.addAll(import.waypoints)
    } catch (error: Throwable) {
        for (track in saved) runCatching { tracks.deleteTrack(track.id) }
        throw error
    }
    return saved
}

private const val IMPORT_COPY_BUFFER_BYTES = 64 * 1024

private fun copyLimited(source: InputStream, copy: File) {
    copy.parentFile?.mkdirs()
    copy.outputStream().use { out ->
        val buffer = ByteArray(IMPORT_COPY_BUFFER_BYTES)
        var total = 0L
        while (true) {
            val read = source.read(buffer)
            if (read < 0) break
            total += read
            require(total <= MAX_IMPORT_BYTES) { "This file is larger than ${MAX_IMPORT_BYTES / (1024 * 1024)} MB." }
            out.write(buffer, 0, read)
        }
    }
}

private fun singleLine(name: String): String {
    val trimmed = name.trim()
    if (trimmed.isEmpty()) return ""
    var needsCollapse = false
    var prevSpace = false
    for (i in 0 until trimmed.length) {
        val ch = trimmed[i]
        if (ch.isWhitespace()) {
            if (ch != ' ' || prevSpace) {
                needsCollapse = true
                break
            }
            prevSpace = true
        } else {
            prevSpace = false
        }
    }
    if (!needsCollapse) return trimmed
    val sb = StringBuilder(trimmed.length)
    var inSpace = false
    for (i in 0 until trimmed.length) {
        val ch = trimmed[i]
        if (ch.isWhitespace()) {
            if (!inSpace) {
                sb.append(' ')
                inSpace = true
            }
        } else {
            sb.append(ch)
            inSpace = false
        }
    }
    return sb.toString()
}
