package dev.talus.mobile

import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.time.Instant
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit.MILLISECONDS

private const val JOURNAL_PREFIX = ".recording-"
private const val SYNC_AFTER_MS = 30_000L

internal data class JournaledRecording(
    val name: String,
    val startedAt: Instant,
    val stoppedAt: Instant,
    val points: List<TrackPoint>,
)

/**
 * The live recording on disk: a header, then one JSON line per point.
 *
 * Every line reaches the system at once, so killing the app loses nothing. Syncing is slow, so it happens on a
 * background thread within 30 seconds of the first unsynced point; that is the most a power cut can lose.
 */
internal class RecordingJournal(
    private val file: File,
    name: String,
    /** Must count time asleep: a phone recording in a pocket sleeps between fixes and timers stop with it. */
    private val elapsedMs: () -> Long,
    private val sync: (FileOutputStream) -> Unit,
) {
    private val out = FileOutputStream(file)
    private var unsyncedSince: Long? = null
    private var nextSync: ScheduledFuture<*>? = null
    private var torn = false

    init {
        write(JSONObject().put("name", name).put("startedAt", Instant.now().toString()).toString())
    }

    @Synchronized
    fun append(point: TrackPoint) = write(point.toJournalLine())

    private fun write(line: String) {
        // After a failed write, end the line it may have torn so that this one can still be read.
        val written = runCatching { out.write((if (torn) "\n$line\n" else "$line\n").encodeToByteArray()) }
        torn = written.isFailure
        val now = elapsedMs()
        val since = unsyncedSince
        if (since == null) {
            unsyncedSince = now
            nextSync = syncThread.schedule(::syncNow, SYNC_AFTER_MS, MILLISECONDS)
        } else if (now - since >= SYNC_AFTER_MS) {
            syncThread.execute(::syncNow)
        }
    }

    /** Appending never waits for the disk: only the bookkeeping holds the lock. */
    fun syncNow() {
        synchronized(this) {
            if (unsyncedSince == null) return
            unsyncedSince = null
            nextSync?.cancel(false)
        }
        runCatching { sync(out) }
    }

    @Synchronized
    fun delete() {
        unsyncedSince = null
        nextSync?.cancel(false)
        runCatching { out.close() }
        file.delete()
    }

    companion object {
        private val syncThread by lazy {
            Executors.newSingleThreadScheduledExecutor { task -> Thread(task, "track-journal-sync").apply { isDaemon = true } }
        }

        fun newFile(directory: File, id: String) = File(directory, "$JOURNAL_PREFIX$id.jsonl")

        fun filesIn(directory: File): List<File> =
            directory.listFiles().orEmpty().filter { it.isFile && it.name.startsWith(JOURNAL_PREFIX) }

        /** Reads whatever a killed app left. The header and a torn line have no coordinates and add no point. */
        fun read(file: File): JournaledRecording {
            var name = ""
            var startedAt: Instant? = null
            val points = mutableListOf<TrackPoint>()
            file.useLines { lines ->
                for (line in lines) {
                    val json = runCatching { JSONObject(line) }.getOrNull() ?: continue
                    val point = runCatching { json.toJournaledPoint() }.getOrNull()
                    if (point != null) {
                        points += point
                    } else {
                        name = name.ifBlank { json.optString("name") }
                        startedAt = startedAt ?: json.optInstant("startedAt")
                    }
                }
            }
            val modified = Instant.ofEpochMilli(file.lastModified())
            return JournaledRecording(
                name = name.ifBlank { "Trail" },
                startedAt = startedAt ?: modified,
                stoppedAt = points.lastOrNull()?.timeIso?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: modified,
                points = points,
            )
        }
    }
}

private fun JSONObject.optInstant(key: String): Instant? = runCatching { Instant.parse(getString(key)) }.getOrNull()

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
