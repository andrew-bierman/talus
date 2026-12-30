package dev.talus.mobile

import java.io.BufferedWriter
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStreamWriter
import java.nio.file.Files
import java.nio.file.attribute.BasicFileAttributes
import java.nio.file.attribute.FileTime
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

internal const val EARTH_RADIUS_METERS = 6_371_008.8
private const val METERS_PER_MILE = 1_609.344

/** Same as `minimumSampleDisplacementMeters` on iOS. */
private const val MIN_POINT_SPACING_METERS = 2.0
private const val EMPTY_FEATURE_COLLECTION_JSON = """{"type":"FeatureCollection","features":[]}"""
private val TRACK_ID_STAMP_FORMAT: DateTimeFormatter =
    DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss", Locale.US).withZone(ZoneOffset.UTC)
private val LOCAL_TIME_FORMAT: DateTimeFormatter =
    DateTimeFormatter.ofPattern("MMM d HH:mm", Locale.US)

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
    private val summaryCache = HashMap<String, CachedTrackSummary>()

    private data class TrackFileIdentity(
        val size: Long,
        val lastModified: FileTime,
        val fileKey: Any?,
    )

    private data class CachedTrackSummary(
        val identity: TrackFileIdentity,
        val track: SavedTrack,
    )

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
        val stamp = TRACK_ID_STAMP_FORMAT.format(now)
        val slug = trackFileSlug(cleanName)
        var candidateId = "$stamp-$slug"
        var suffix = 2
        while (trackFile(candidateId).exists()) {
            candidateId = "$stamp-$slug-$suffix"
            suffix++
        }

        val targetFile = trackFile(candidateId)
        targetFile.writeAtomically { out ->
            BufferedWriter(OutputStreamWriter(out, Charsets.UTF_8), 64 * 1024).apply {
                appendGpx11(cleanName, segments, now.toString())
                flush()
            }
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
        val gpxFiles = tracksDirectory.listFiles().orEmpty()
            .filter { it.isFile && it.name.endsWith(".gpx") && !it.name.startsWith(".") }
        val presentKeys = HashSet<String>(gpxFiles.size * 2)
        val result = ArrayList<SavedTrack>(gpxFiles.size)
        for (file in gpxFiles) {
            val key = file.name
            presentKeys.add(key)
            val before = readFileIdentity(file)
            val cached = if (before != null) summaryCache[key] else null
            if (cached != null && cached.identity == before) {
                result.add(cached.track)
                continue
            }
            val track = summarize(file)
            if (before != null && readFileIdentity(file) == before) {
                if (summaryCache.size >= MAX_CACHED_TRACK_SUMMARIES && key !in summaryCache) {
                    summaryCache.clear()
                }
                summaryCache[key] = CachedTrackSummary(before, track)
            } else {
                summaryCache.remove(key)
            }
            result.add(track)
        }
        if (summaryCache.size > presentKeys.size) {
            summaryCache.keys.retainAll(presentKeys)
        }
        result.sortByDescending { it.id }
        result
    }

    fun loadTrack(track: SavedTrack): LoadedTrack =
        LoadedTrack(track, trackFile(track.id).inputStream().use { readGpx(it) }.drawnSegments)

    /** Whether the track is gone, which it also is when an earlier delete removed it. */
    fun deleteTrack(trackId: String): Boolean {
        val file = trackFile(trackId)
        val removed = file.delete() || !file.exists()
        synchronized(listingLock) {
            summaryCache.remove(file.name)
        }
        return removed
    }

    private fun readFileIdentity(file: File): TrackFileIdentity? = runCatching {
        val attrs = Files.readAttributes(file.toPath(), BasicFileAttributes::class.java)
        TrackFileIdentity(
            size = attrs.size(),
            lastModified = attrs.lastModifiedTime(),
            fileKey = attrs.fileKey(),
        )
    }.getOrNull()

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
        private const val MAX_CACHED_TRACK_SUMMARIES = 256

        /** Named in the phone's own time, because that is the time the person remembers. */
        fun defaultTrackName(
            title: String = "Trail",
            now: Instant = Instant.now(),
            zone: ZoneId = ZoneId.systemDefault(),
        ): String = "$title ${formatLocalTime(now, zone)}"
    }
}

internal fun trackFileSlug(cleanName: String): String {
    val out = StringBuilder(minOf(cleanName.length, 36))
    var pendingDash = false
    for (i in 0 until cleanName.length) {
        val raw = cleanName[i]
        val mapped = when {
            raw in 'a'..'z' || raw in '0'..'9' -> raw
            raw in 'A'..'Z' -> (raw.code + 32).toChar()
            else -> '\u0000'
        }
        if (mapped != '\u0000') {
            if (pendingDash && out.isNotEmpty()) {
                if (out.length < 36) out.append('-')
                pendingDash = false
            }
            if (out.length < 36) {
                out.append(mapped)
            } else {
                break
            }
        } else if (out.isNotEmpty()) {
            pendingDash = true
        }
    }
    return if (out.isEmpty()) "track" else out.toString()
}

internal fun formatLocalTime(time: Instant, zone: ZoneId = ZoneId.systemDefault()): String =
    LOCAL_TIME_FORMAT.withZone(zone).format(time)

internal fun haversineMeters(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
    val dLat = Math.toRadians(lat2 - lat1)
    val dLon = Math.toRadians(lon2 - lon1)
    val rLat1 = Math.toRadians(lat1)
    val rLat2 = Math.toRadians(lat2)
    val sinLat = sin(dLat * 0.5)
    val sinLon = sin(dLon * 0.5)
    val a = sinLat * sinLat + cos(rLat1) * cos(rLat2) * sinLon * sinLon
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
    if (!meters.isFinite() || meters < 0.0 || meters >= 1e9) {
        val miles = meters / METERS_PER_MILE
        return if (meters >= 1_000.0) {
            String.format(Locale.US, "%.2f km (%.2f mi)", meters / 1_000.0, miles)
        } else {
            String.format(Locale.US, "%.0f m (%.2f mi)", meters, miles)
        }
    }
    val milesScaled = Math.round((meters / METERS_PER_MILE) * 100.0)
    return buildString(24) {
        if (meters >= 1_000.0) {
            appendFixed2(Math.round((meters / 1_000.0) * 100.0))
            append(" km (")
        } else {
            append(Math.round(meters))
            append(" m (")
        }
        appendFixed2(milesScaled)
        append(" mi)")
    }
}

internal fun StringBuilder.appendFixed2(scaled: Long) {
    val whole = scaled / 100L
    val frac = scaled % 100L
    append(whole)
    append('.')
    append(('0'.code + (frac / 10L).toInt()).toChar())
    append(('0'.code + (frac % 10L).toInt()).toChar())
}

/** Locale-independent fixed-point ASCII decimal formatting without per-point `String.format` overhead. */
private fun Appendable.appendFixedDecimal(value: Double, decimals: Int) {
    if (!value.isFinite() || abs(value) >= 1e11) {
        append(String.format(Locale.US, "%.${decimals}f", value))
        return
    }
    val scale = if (decimals == 6) 1_000_000.0 else 10.0
    val intScale = if (decimals == 6) 1_000_000L else 10L
    val scaled = Math.rint(value * scale).toLong()
    if (scaled < 0L) append('-')
    val absScaled = if (scaled < 0L) -scaled else scaled
    append((absScaled / intScale).toString())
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

/** Written straight to the file: the whole document of a long track would not fit in memory twice. */
internal fun Appendable.appendGpx11(name: String, segments: List<List<TrackPoint>>, createdAtIso: String) {
    val escapedName = escapeXml(name.trim().ifEmpty { "Talus Track" })
    val escapedCreated = escapeXml(createdAtIso)
    append("""<?xml version="1.0" encoding="UTF-8"?>""").append('\n')
    append("""<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus Android">""").append('\n')
    append("  <metadata>\n    <name>").append(escapedName).append("</name>\n    <time>").append(escapedCreated).append("</time>\n  </metadata>\n")
    append("  <trk>\n    <name>").append(escapedName).append("</name>\n")
    for (points in segments) {
        append("    <trkseg>\n")
        for (pt in points) {
            append("""      <trkpt lat="""")
            appendFixedDecimal(pt.latitude, 6)
            append("""" lon="""")
            appendFixedDecimal(pt.longitude, 6)
            if (pt.elevationMeters == null && pt.timeIso.isNullOrBlank()) {
                append("\"/>\n")
            } else {
                append("\">\n")
                if (pt.elevationMeters != null) {
                    append("        <ele>")
                    appendFixedDecimal(pt.elevationMeters, 1)
                    append("</ele>\n")
                }
                if (!pt.timeIso.isNullOrBlank()) {
                    append("        <time>")
                    append(escapeXml(pt.timeIso))
                    append("</time>\n")
                }
                append("      </trkpt>\n")
            }
        }
        append("    </trkseg>\n")
    }
    append("  </trk>\n</gpx>\n")
}

internal fun gpsLocationGeoJson(fix: GpsFix?): String {
    if (fix == null) return EMPTY_FEATURE_COLLECTION_JSON
    return buildString(144) {
        append("""{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[""")
        append(fix.longitude)
        append(',')
        append(fix.latitude)
        append("""]},"properties":{""")
        var hasProp = false
        val ele = fix.elevationMeters
        if (ele != null && ele.isFinite()) {
            append("\"ele\":")
            append(ele)
            hasProp = true
        }
        val acc = fix.accuracyMeters
        if (acc != null && acc.isFinite()) {
            if (hasProp) append(',')
            append("\"accuracy\":")
            append(acc.toDouble())
        }
        append("}}]}")
    }
}

internal fun trackGeoJson(segments: List<List<TrackPoint>>): String = tracksGeoJson(listOf(segments))

/** For each track, one line per segment plus its start and end. Written directly, because a long track is large. */
internal fun tracksGeoJson(tracks: List<List<List<TrackPoint>>>): String {
    var totalPoints = 0
    var segmentCount = 0
    for (t in 0 until tracks.size) {
        val segments = tracks[t]
        for (s in 0 until segments.size) {
            val size = segments[s].size
            if (size > 0) {
                totalPoints += size
                segmentCount++
            }
        }
    }
    if (totalPoints == 0) return EMPTY_FEATURE_COLLECTION_JSON
    val estimatedCapacity = (64L + segmentCount.toLong() * 112L + tracks.size.toLong() * 224L + totalPoints.toLong() * 28L)
        .coerceAtMost(Int.MAX_VALUE / 2L)
        .toInt()
    return buildString(estimatedCapacity) {
        append("""{"type":"FeatureCollection","features":[""")
        var hasFeature = false
        for (t in 0 until tracks.size) {
            val segments = tracks[t]
            var firstPoint: TrackPoint? = null
            var lastPoint: TrackPoint? = null
            for (s in 0 until segments.size) {
                val segment = segments[s]
                if (segment.isEmpty()) continue
                if (firstPoint == null) firstPoint = segment[0]
                lastPoint = segment[segment.size - 1]
                if (segment.size < 2) continue
                if (hasFeature) append(',')
                hasFeature = true
                append("""{"type":"Feature","properties":{"kind":"line"},"geometry":{"type":"LineString","coordinates":[""")
                for (i in 0 until segment.size) {
                    if (i > 0) append(',')
                    val point = segment[i]
                    append('[').append(point.longitude).append(',').append(point.latitude).append(']')
                }
                append("]}}")
            }
            if (firstPoint != null && lastPoint != null) {
                if (hasFeature) append(',')
                hasFeature = true
                append("""{"type":"Feature","properties":{"kind":"point","role":"start"},"geometry":{"type":"Point","coordinates":[""")
                append(firstPoint.longitude).append(',').append(firstPoint.latitude)
                append("""]}},{"type":"Feature","properties":{"kind":"point","role":"end"},"geometry":{"type":"Point","coordinates":[""")
                append(lastPoint.longitude).append(',').append(lastPoint.latitude)
                append("]}}")
            }
        }
        append("]}")
    }
}

/** Escapes markup and drops characters XML 1.0 forbids, which would make the whole GPX file unreadable. */
internal fun escapeXml(raw: String): String {
    var clean = true
    for (i in 0 until raw.length) {
        val ch = raw[i].code
        if (ch < 0x20 || ch >= 0x7F || ch == '&'.code || ch == '<'.code || ch == '>'.code || ch == '"'.code || ch == '\''.code) {
            clean = false
            break
        }
    }
    if (clean) return raw
    return buildString(raw.length) {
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
}
