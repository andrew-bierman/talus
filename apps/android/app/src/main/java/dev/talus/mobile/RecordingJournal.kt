package dev.talus.mobile

import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStreamReader
import java.time.Instant
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit.MILLISECONDS

private const val JOURNAL_PREFIX = ".recording-"
private const val SYNC_AFTER_MS = 30_000L
private const val JOURNAL_READ_BUFFER_BYTES = 64 * 1024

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
    private val syncAfterMs: Long = SYNC_AFTER_MS,
    private val open: (File) -> FileOutputStream = ::FileOutputStream,
) {
    private var out: FileOutputStream? = null
    /** Lines a full device refused. They go out first, in order, as soon as it takes writes again. */
    private val unwritten = ArrayDeque<ByteArray>()
    private var unsyncedSince: Long? = null
    private var nextSync: ScheduledFuture<*>? = null
    private var torn = false

    init {
        write(encodeJournalHeaderLine(name, Instant.now().toString()))
    }

    @Synchronized
    fun append(point: TrackPoint) = write(point.toJournalLineBytes())

    private fun write(lineBytes: ByteArray) {
        unwritten += lineBytes
        writePending()
        if (unsyncedSince == null) {
            scheduleSync()
        } else {
            syncIfDue()
        }
    }

    private fun scheduleSync() {
        unsyncedSince = elapsedMs()
        nextSync = syncThread.schedule(::syncNow, syncAfterMs, MILLISECONDS)
    }

    private fun writePending() {
        try {
            val stream = out ?: run {
                file.parentFile?.mkdirs()
                open(file).also { out = it }
            }
            while (unwritten.isNotEmpty()) {
                // After a failed write, end the line it may have torn so that the next can still be read.
                val line = unwritten.first()
                if (torn) {
                    val prefixed = ByteArray(1 + line.size)
                    prefixed[0] = '\n'.code.toByte()
                    line.copyInto(prefixed, destinationOffset = 1)
                    stream.write(prefixed)
                } else {
                    stream.write(line)
                }
                torn = false
                unwritten.removeFirst()
            }
        } catch (_: IOException) {
            torn = out != null
        }
    }

    /** The timer stops while the phone sleeps, so every fix checks too, including one that adds no point. */
    @Synchronized
    fun syncIfDue() {
        val since = unsyncedSince ?: return
        if (elapsedMs() - since >= syncAfterMs) syncThread.execute(::syncNow)
    }

    /** Appending never waits for the disk: only the bookkeeping holds the lock. */
    fun syncNow() {
        val stream = synchronized(this) {
            if (unsyncedSince == null) return
            unsyncedSince = null
            nextSync?.cancel(false)
            writePending()
            // Someone who has parked adds no points, and may free the space only now.
            if (unwritten.isNotEmpty()) scheduleSync()
            out
        }
        runCatching { stream?.let(sync) }
    }

    @Synchronized
    fun delete() {
        unsyncedSince = null
        nextSync?.cancel(false)
        runCatching { out?.close() }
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
            BufferedReader(InputStreamReader(FileInputStream(file), Charsets.UTF_8), JOURNAL_READ_BUFFER_BYTES).use { reader ->
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isBlank()) continue
                    val json = runCatching { JSONObject(line) }.getOrNull() ?: continue
                    val point = runCatching { json.toJournaledPoint() }.getOrNull()
                    if (point != null) {
                        // A line written whole just before the write failed was written again.
                        if (point != points.lastOrNull()) points += point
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

private fun StringBuilder.appendJournalJsonString(value: String) {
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

private fun encodeJournalHeaderLine(name: String, startedAtIso: String): ByteArray =
    buildString(name.length + startedAtIso.length + 32) {
        append("""{"name":""")
        appendJournalJsonString(name)
        append(""","startedAt":""")
        appendJournalJsonString(startedAtIso)
        append("}\n")
    }.encodeToByteArray()

private fun TrackPoint.toJournalLineBytes(): ByteArray =
    buildString(96) {
        append("""{"lat":""")
        append(latitude)
        append(""","lon":""")
        append(longitude)
        elevationMeters?.let {
            append(""","ele":""")
            append(it)
        }
        timeIso?.let {
            append(""","time":""")
            appendJournalJsonString(it)
        }
        append("}\n")
    }.encodeToByteArray()

private fun JSONObject.toJournaledPoint(): TrackPoint = TrackPoint(
    latitude = getDouble("lat"),
    longitude = getDouble("lon"),
    elevationMeters = if (has("ele")) getDouble("ele") else null,
    timeIso = if (has("time")) getString("time") else null,
)
