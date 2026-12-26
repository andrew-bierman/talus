package dev.talus.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

internal const val EARTH_RADIUS_METERS = 6_371_008.8
private const val METERS_PER_MILE = 1_609.344

/** Same as `minimumSampleDisplacementMeters` on iOS. */
private const val MIN_POINT_SPACING_METERS = 2.0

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

/** One file in the track list. Its points stay on disk until the track is shown. */
internal data class SavedTrack(
    val id: String,
    val name: String,
    val file: File,
    val pointCount: Int,
    val distanceMeters: Double,
    val createdAtIso: String,
    val problem: String? = null,
)

internal data class LoadedTrack(
    val track: SavedTrack,
    val segments: List<List<TrackPoint>>,
)

/** A recording that the app did not get to finish, now saved as [track]. */
internal data class RecoveredTrack(val track: SavedTrack, val stoppedAt: Instant)

/**
 * Pure Kotlin/JVM offline breadcrumb track recorder + GPX 1.1 persistence store (`tracks/<id>.gpx`).
 *
 * The live recording is a [RecordingJournal]; the GPX file is written once, at the end. When Android kills the
 * process mid-recording, the next recorder's [recoverInterrupted] turns the journal into a saved track. Use one
 * recorder per directory at a time: a second one would claim the first one's live journal.
 *
 * Reading and writing whole files happens outside the recorder's own lock, so it can run while fixes arrive.
 */
internal class TrackRecorder(
    private val tracksDirectory: File,
    private val elapsedMs: () -> Long = { System.nanoTime() / 1_000_000 },
    private val syncJournal: (FileOutputStream) -> Unit = { it.fd.sync() },
) {
    private val listingLock = Any()
    private val savingLock = Any()

    /** Journals already here when this recorder was made. Any later one belongs to its own recording. */
    @Volatile
    private var interrupted = RecordingJournal.filesIn(tracksDirectory)

    /** Whether a recording an earlier run left behind is still waiting to be saved. */
    val hasUnsavedRecording: Boolean get() = interrupted.isNotEmpty()

    private var recordingName: String? = null
    private val activePoints = mutableListOf<TrackPoint>()
    private var journal: RecordingJournal? = null

    @get:Synchronized
    val isRecording: Boolean get() = recordingName != null

    @get:Synchronized
    val pointCount: Int get() = activePoints.size

    /** Kept as points arrive, so reading it costs the same on a long track. */
    @get:Synchronized
    var distanceMeters: Double = 0.0
        private set

    /** Copies every point: for drawing and saving, not for each fix. */
    @Synchronized
    fun points(): List<TrackPoint> = activePoints.toList()

    @Synchronized
    fun start(name: String = defaultTrackName()) {
        val cleanName = name.trim().ifEmpty { defaultTrackName() }
        recordingName = cleanName
        activePoints.clear()
        distanceMeters = 0.0
        // An unwritable journal must not stop the recording itself: it keeps trying.
        val file = RecordingJournal.newFile(tracksDirectory, UUID.randomUUID().toString())
        journal = RecordingJournal(file, cleanName, elapsedMs, syncJournal)
    }

    fun recordFix(fix: GpsFix): Boolean = recordPoint(fix.toTrackPoint())

    /** Returns whether the point was added. A parked car would otherwise add one for every wobble of the fix. */
    @Synchronized
    fun recordPoint(point: TrackPoint): Boolean {
        if (!isRecording) return false
        val moved = activePoints.lastOrNull()?.let {
            haversineMeters(it.latitude, it.longitude, point.latitude, point.longitude)
        }
        if (moved != null && moved < MIN_POINT_SPACING_METERS) {
            journal?.syncIfDue()
            return false
        }
        activePoints.add(point)
        distanceMeters += moved ?: 0.0
        journal?.append(point)
        return true
    }

    @Synchronized
    fun discard() {
        recordingName = null
        activePoints.clear()
        distanceMeters = 0.0
        journal?.delete()
        journal = null
    }

    /** Points that arrive while the file is written are after the stop, so they are dropped with the recording. */
    fun stopAndSave(now: Instant = Instant.now()): SavedTrack {
        val (name, points, live) = synchronized(this) {
            Triple(checkNotNull(recordingName) { "No track recording is currently active." }, points(), journal)
        }
        require(points.isNotEmpty()) { "Record at least one GPS point before saving a GPX track." }
        live?.syncNow()
        // Forget the recording only once it is on disk, so a full device can be cleaned up and retried.
        val saved = saveTrack(name, listOf(points), now)
        discard()
        return saved
    }

    /** Saves each of [segments] as its own `<trkseg>`, so a gap stays a gap. */
    fun saveTrack(name: String, segments: List<List<TrackPoint>>, now: Instant = Instant.now()): SavedTrack = synchronized(savingLock) {
        val pointCount = segments.sumOf { it.size }
        require(pointCount > 0) { "GPX track requires at least one coordinate." }
        check(tracksDirectory.mkdirs() || tracksDirectory.isDirectory) {
            "Could not create offline tracks directory."
        }
        val cleanName = name.trim().ifEmpty { defaultTrackName(now = now) }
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
        while (trackFile(candidateId).exists()) {
            candidateId = "$stamp-$slug-$suffix"
            suffix++
        }

        val targetFile = trackFile(candidateId)
        targetFile.writeAtomically { out ->
            out.bufferedWriter().apply { appendGpx11(cleanName, segments, now.toString()) }.flush()
        }

        SavedTrack(
            id = candidateId,
            name = cleanName,
            file = targetFile,
            pointCount = pointCount,
            distanceMeters = segments.sumOf(::totalDistanceMeters),
            createdAtIso = now.toString(),
            problem = drawingProblem(pointCount),
        )
    }

    /** Saves what an earlier process was recording when it died. Later calls retry only what could not be saved. */
    fun recoverInterrupted(): List<RecoveredTrack> = synchronized(listingLock) {
        val recovered = mutableListOf<RecoveredTrack>()
        // A journal that cannot be saved yet, for example on a full device, stays for the next attempt.
        interrupted = interrupted.filterNot { file ->
            runCatching {
                val recording = RecordingJournal.read(file)
                if (recording.points.isNotEmpty()) {
                    val track = saveTrack("${recording.name} (recovered)", listOf(recording.points), recording.startedAt)
                    recovered += RecoveredTrack(track, recording.stoppedAt)
                }
                file.delete()
            }.isSuccess
        }
        recovered
    }

    fun listSavedTracks(): List<SavedTrack> = synchronized(listingLock) {
        tracksDirectory.listFiles().orEmpty()
            .filter { it.isFile && it.name.endsWith(".gpx") && !it.name.startsWith(".") }
            .map(::summarize)
            .sortedByDescending { it.id }
    }

    fun loadTrack(track: SavedTrack): LoadedTrack =
        LoadedTrack(track, trackFile(track.id).inputStream().use { readGpx(it) }.drawnSegments)

    /** Whether the track is gone, which it also is when an earlier delete removed it. */
    fun deleteTrack(trackId: String): Boolean = trackFile(trackId).let { it.delete() || !it.exists() }

    private fun trackFile(trackId: String): File {
        require(trackId.isNotEmpty() && !trackId.startsWith(".") && '/' !in trackId) { "Invalid track identifier." }
        return File(tracksDirectory, "$trackId.gpx")
    }

    private fun summarize(file: File): SavedTrack {
        val summary = runCatching { file.inputStream().use { summarizeGpx(it) } }.getOrNull()
        val id = file.name.removeSuffix(".gpx")
        return SavedTrack(
            id = id,
            name = summary?.name.orEmpty().ifEmpty { id },
            file = file,
            pointCount = summary?.pointCount ?: 0,
            distanceMeters = summary?.distanceMeters ?: 0.0,
            createdAtIso = summary?.createdAtIso.orEmpty().ifEmpty { Instant.ofEpochMilli(file.lastModified()).toString() },
            problem = if (summary == null) "Can't be shown: the file couldn't be read." else summary.problem,
        )
    }

    companion object {
        /** Named in the phone's own time, because that is the time the person remembers. */
        fun defaultTrackName(
            title: String = "Trail",
            now: Instant = Instant.now(),
            zone: ZoneId = ZoneId.systemDefault(),
        ): String = "$title ${formatLocalTime(now, zone)}"
    }
}

internal fun formatLocalTime(time: Instant, zone: ZoneId = ZoneId.systemDefault()): String =
    DateTimeFormatter.ofPattern("MMM d HH:mm", Locale.US).withZone(zone).format(time)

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

/** Written straight to the file: the whole document of a long track would not fit in memory twice. */
internal fun Appendable.appendGpx11(name: String, segments: List<List<TrackPoint>>, createdAtIso: String) {
    val escapedName = escapeXml(name.trim().ifEmpty { "Talus Track" })
    val escapedCreated = escapeXml(createdAtIso)
    appendLine("""<?xml version="1.0" encoding="UTF-8"?>""")
    appendLine("""<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus Android">""")
    appendLine("  <metadata>")
    appendLine("    <name>$escapedName</name>")
    appendLine("    <time>$escapedCreated</time>")
    appendLine("  </metadata>")
    appendLine("  <trk>")
    appendLine("    <name>$escapedName</name>")
    for (points in segments) {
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
    }
    appendLine("  </trk>")
    append("</gpx>\n")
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

internal fun trackGeoJson(segments: List<List<TrackPoint>>): String = tracksGeoJson(listOf(segments))

/** For each track, one line per segment plus its start and end. Written directly, because a long track is large. */
internal fun tracksGeoJson(tracks: List<List<List<TrackPoint>>>): String = buildString {
    fun coordinates(point: TrackPoint) {
        append('[').append(point.longitude).append(',').append(point.latitude).append(']')
    }
    fun feature(geometry: String, properties: String, writeCoordinates: () -> Unit) {
        if (last() != '[') append(',')
        append("""{"type":"Feature","properties":$properties,"geometry":{"type":"$geometry","coordinates":""")
        writeCoordinates()
        append("}}")
    }
    append("""{"type":"FeatureCollection","features":[""")
    for (segments in tracks) {
        for (segment in segments) {
            if (segment.size < 2) continue
            feature("LineString", """{"kind":"line"}""") {
                append('[')
                segment.forEachIndexed { index, point ->
                    if (index > 0) append(',')
                    coordinates(point)
                }
                append(']')
            }
        }
        val drawn = segments.filter { it.isNotEmpty() }
        if (drawn.isNotEmpty()) {
            feature("Point", """{"kind":"point","role":"start"}""") { coordinates(drawn.first().first()) }
            feature("Point", """{"kind":"point","role":"end"}""") { coordinates(drawn.last().last()) }
        }
    }
    append("]}")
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
