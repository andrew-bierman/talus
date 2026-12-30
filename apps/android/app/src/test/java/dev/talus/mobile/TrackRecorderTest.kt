package dev.talus.mobile

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.system.measureNanoTime

class TrackRecorderTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val first = GpsFix(39.2508, -106.2925, elevationMeters = 3094.0, timeEpochMs = 1_764_500_000_000L)
    private val second = GpsFix(39.2540, -106.2990, timeEpochMs = 1_764_500_030_000L)

    @Test
    fun recordingKilledMidTrackIsRecoveredOnTheNextLaunch() {
        val tracks = File(temporary.root, "tracks")
        TrackRecorder(tracks).apply {
            start("Mosquito Pass")
            recordFix(first)
            recordFix(second)
            // Process dies here: neither stopAndSave nor discard runs.
        }
        journals(tracks).single().appendText("""{"lat":39.26,"lo""") // the write the kill tore

        val relaunched = TrackRecorder(tracks)
        assertEquals(Instant.ofEpochMilli(second.timeEpochMs), relaunched.recoverInterrupted().single().stoppedAt)
        val recovered = relaunched.listSavedTracks().single()
        assertEquals("Mosquito Pass (recovered)", recovered.name)
        assertEquals(listOf(listOf(first.toTrackPoint(), second.toTrackPoint())), relaunched.loadTrack(recovered).segments)
        assertTrue(journals(tracks).isEmpty())
        assertTrue(TrackRecorder(tracks).recoverInterrupted().isEmpty())
        assertEquals(1, relaunched.listSavedTracks().size)
    }

    @Test
    fun listingWhileRecordingLeavesTheLiveRecordingAlone() {
        val tracks = temporary.newFolder("live")
        val recorder = TrackRecorder(tracks)
        recorder.start("Live")
        recorder.recordFix(first)
        assertTrue(recorder.recoverInterrupted().isEmpty())
        assertTrue(recorder.listSavedTracks().isEmpty())
        recorder.recordFix(second)
        recorder.stopAndSave()
        assertEquals(listOf(2), recorder.listSavedTracks().map { it.pointCount })
        assertTrue(journals(tracks).isEmpty())

        recorder.start("Dropped")
        recorder.recordFix(first)
        recorder.discard()
        assertEquals(1, TrackRecorder(tracks).listSavedTracks().size)
    }

    @Test
    fun failedSaveKeepsTheRecordingForARetry() {
        val tracks = File(temporary.root, "blocked").apply { writeText("a file where the directory belongs") }
        val recorder = TrackRecorder(tracks)
        recorder.start("Keep me")
        recorder.recordFix(first)
        recorder.recordFix(second)
        assertThrows(IllegalStateException::class.java) { recorder.stopAndSave() }
        assertTrue(recorder.isRecording)

        assertTrue(tracks.delete())
        assertEquals(2, recorder.stopAndSave().pointCount)
        assertFalse(recorder.isRecording)
    }

    @Test
    fun namesWithCharactersXmlForbidsStillReload() {
        val tracks = temporary.newFolder("xml")
        val name = "Camp\u0001 \uD83C\uDFD5 \uD83C& <Pass>\uFFFF"
        TrackRecorder(tracks).saveTrack(name, listOf(listOf(first.toTrackPoint())))
        assertEquals("Camp \uD83C\uDFD5 & <Pass>", TrackRecorder(tracks).listSavedTracks().single().name)
    }

    @Test
    fun gpxNumbersIgnoreTheDeviceLocale() {
        val original = Locale.getDefault()
        try {
            for (tag in listOf("de-DE", "ar-EG-u-nu-arab", "fa-IR-u-nu-arabext")) {
                Locale.setDefault(Locale.forLanguageTag(tag))
                val track = buildString { appendGpx11("t", listOf(listOf(first.toTrackPoint())), Instant.EPOCH.toString()) }
                assertTrue(tag, """<trkpt lat="39.250800" lon="-106.292500">""" in track && "<ele>3094.0</ele>" in track)
                val pin = Waypoint("id", "Pin", 39.2508, -106.2925, elevationMeters = 3094.0)
                assertTrue(tag, """<wpt lat="39.250800" lon="-106.292500">""" in waypointsToGpx11Xml(listOf(pin)))
                assertEquals(tag, "090° E", formatBearing(90.0))
            }
        } finally {
            Locale.setDefault(original)
        }
    }

    @Test
    fun aJournalFromAnEarlierVersionIsRecovered() {
        val tracks = temporary.newFolder("upgrade")
        // Written by 0.2.0, then cut off by the kill.
        File(tracks, ".recording-2f1c.jsonl").writeText(
            """
            {"name":"Hagerman Pass","startedAt":"2026-12-20T17:00:00.123Z"}
            {"lat":39.2508,"lon":-106.2925,"ele":3094,"time":"2026-12-20T17:00:05Z"}
            {"lat":39.254,"lon":-106.299,"time":"2026-12-20T17:04:05Z"}
            {"lat":39.26,"lo
            """.trimIndent(),
        )
        val recorder = TrackRecorder(tracks)
        val recovered = recorder.recoverInterrupted().single()
        assertEquals("Hagerman Pass (recovered)", recovered.track.name)
        assertEquals(Instant.parse("2026-12-20T17:04:05Z"), recovered.stoppedAt)
        assertEquals("2026-12-20T17:00:00.123Z", recovered.track.createdAtIso)
        val points = recorder.loadTrack(recorder.listSavedTracks().single()).segments.single()
        assertEquals(TrackPoint(39.2508, -106.2925, 3094.0, "2026-12-20T17:00:05Z"), points.first())
        assertEquals(2, points.size)
    }

    @Test
    fun aRecoveryThatCannotBeSavedSucceedsOnTheNextLaunch() {
        val tracks = temporary.newFolder("full")
        // Written at noon UTC, so the name of the file it will be saved through is known.
        File(tracks, ".recording-1.jsonl").writeText(
            """
            {"name":"Weston Pass","startedAt":"2026-12-20T12:00:00Z"}
            {"lat":39.2508,"lon":-106.2925,"time":"2026-12-20T12:00:05Z"}
            """.trimIndent(),
        )
        val blocker = File(tracks, ".20261220-120000-weston-pass-recovered.gpx.staging/x").apply { mkdirs() }
        val blocked = TrackRecorder(tracks)
        assertTrue(blocked.recoverInterrupted().isEmpty())
        assertTrue(blocked.hasUnsavedRecording)
        assertEquals(1, journals(tracks).size)

        assertTrue(blocker.delete() && blocker.parentFile!!.delete())
        val next = TrackRecorder(tracks)
        assertEquals("Weston Pass (recovered)", next.recoverInterrupted().single().track.name)
        assertFalse(next.hasUnsavedRecording)
        assertTrue(journals(tracks).isEmpty())
    }

    @Test
    fun aWriteThatFailsPartwayLeavesTheOldFileAndNothingElse() {
        val directory = temporary.newFolder("partial")
        val file = File(directory, "track.gpx").apply { writeText("old") }
        assertThrows(IllegalStateException::class.java) {
            file.writeAtomically { it.write(1); error("not a disk error") }
        }
        assertEquals(listOf("track.gpx"), directory.list()?.toList())
        assertEquals("old", file.readText())
    }

    @Test
    fun aParkedPhoneAddsNoPoints() {
        val recorder = TrackRecorder(temporary.newFolder("parked"))
        recorder.start("Parked")
        assertTrue(recorder.recordFix(first))
        for (step in 1..10) assertFalse(recorder.recordFix(first.copy(latitude = first.latitude + (step % 2) * 0.000_015)))
        assertEquals(1, recorder.pointCount)
        assertEquals(0.0, recorder.distanceMeters, 0.0)
        assertTrue(recorder.recordFix(first.copy(latitude = first.latitude + 0.000_020)))
        assertEquals(2.2, recorder.distanceMeters, 0.1)
    }

    @Test
    fun theDiskIsSyncedOncePer30SecondsAndAgainAtTheEnd() {
        val now = AtomicLong()
        val syncs = Semaphore(0)
        val recorder = TrackRecorder(temporary.newFolder("sync"), now::get) { syncs.release() }
        var latitude = 39.0
        fun recordPoints(count: Int) = repeat(count) {
            latitude += 0.001
            recorder.recordFix(first.copy(latitude = latitude))
        }
        recorder.start("Sync")
        recordPoints(200)
        now.set(29_999)
        recordPoints(200)
        assertFalse(syncs.tryAcquire(200, TimeUnit.MILLISECONDS))
        now.set(30_000)
        recordPoints(1)
        assertTrue(syncs.tryAcquire(5, TimeUnit.SECONDS))
        now.set(59_000)
        recordPoints(200)
        assertFalse(syncs.tryAcquire(200, TimeUnit.MILLISECONDS))
        recorder.stopAndSave()
        assertTrue(syncs.tryAcquire())
        assertEquals(0, syncs.availablePermits())
    }

    @Test
    fun pointsReachTheDiskWhenNoMoreArrive() {
        val syncs = Semaphore(0)
        val journal = RecordingJournal(File(temporary.root, "idle"), "Idle", { 0 }, { syncs.release() }, syncAfterMs = 50)
        journal.append(first.toTrackPoint())
        assertTrue(syncs.tryAcquire(5, TimeUnit.SECONDS))
        journal.delete()
    }

    @Test
    fun aFixThatAddsNoPointStillSyncsOverduePoints() {
        val now = AtomicLong()
        val syncs = Semaphore(0)
        val recorder = TrackRecorder(temporary.newFolder("asleep"), now::get) { syncs.release() }
        recorder.start("Asleep")
        recorder.recordFix(first)
        now.set(30_000)
        assertFalse(recorder.recordFix(first))
        assertTrue(syncs.tryAcquire(5, TimeUnit.SECONDS))
        recorder.discard()
    }

    @Test
    fun pointsRefusedByAFullDiskAreWrittenOnceThereIsSpace() {
        val file = File(temporary.root, "full.jsonl")
        var room = Int.MAX_VALUE
        val journal = RecordingJournal(file, "Full", { 0 }, {}) {
            object : FileOutputStream(it) {
                override fun write(bytes: ByteArray) {
                    super.write(bytes, 0, minOf(room, bytes.size))
                    if (room < bytes.size) throw IOException("No space left on device")
                }
            }
        }
        val points = List(8) { first.copy(latitude = 39 + it / 100.0).toTrackPoint() }
        val sample = File(temporary.root, "sample.jsonl")
        RecordingJournal(sample, "", { 0 }, {}).append(points[1])
        val line = sample.readLines().last().length
        journal.append(points[0])
        // The second point's line: nothing of it, part of it, then all of it but the newline.
        listOf(0, 10, line + 1).forEachIndexed { index, bytes ->
            room = bytes
            journal.append(points[1 + index])
        }
        room = Int.MAX_VALUE
        points.subList(4, 7).forEach(journal::append)
        assertEquals(points.take(7), RecordingJournal.read(file).points)
        assertEquals("Full", RecordingJournal.read(file).name)
        journal.delete()
    }

    @Test
    fun refusedPointsAreWrittenOnceThereIsSpaceThoughNoMoreArrive() {
        val file = File(temporary.root, "parked.jsonl")
        val syncs = Semaphore(0)
        val full = AtomicBoolean(true)
        val journal = RecordingJournal(file, "Parked", { 0 }, { syncs.release() }, syncAfterMs = 50) {
            object : FileOutputStream(it) {
                override fun write(bytes: ByteArray) {
                    if (full.get()) throw IOException("No space left on device")
                    super.write(bytes)
                }
            }
        }
        journal.append(first.toTrackPoint())
        assertTrue(syncs.tryAcquire(5, TimeUnit.SECONDS))
        full.set(false)
        // The first may have been under way while the disk was still full.
        assertTrue(syncs.tryAcquire(5, TimeUnit.SECONDS))
        waitUntil { RecordingJournal.read(file).points == listOf(first.toTrackPoint()) }
        journal.delete()
    }

    @Test
    fun aRecordingThatStartsWithoutATracksFolderIsStillRecoverable() {
        val tracks = File(temporary.root, "missing").apply { writeText("in the way") }
        val recorder = TrackRecorder(tracks)
        recorder.start("Late")
        recorder.recordFix(first)
        assertTrue(tracks.delete())
        recorder.recordFix(second)
        assertEquals(2, TrackRecorder(tracks).recoverInterrupted().single().track.pointCount)
    }

    @Test
    fun deletingATrackTwiceIsNoFailure() {
        val recorder = TrackRecorder(temporary.newFolder("twice"))
        val saved = recorder.saveTrack("Once", listOf(listOf(first.toTrackPoint())))
        assertTrue(recorder.deleteTrack(saved.id))
        assertTrue(recorder.deleteTrack(saved.id))
        assertTrue(recorder.listSavedTracks().isEmpty())
    }

    @Test
    fun aRecordingThatStartsOnAnUnwritableFolderIsStillRecoverable() {
        val tracks = temporary.newFolder("late")
        val recorder = TrackRecorder(tracks)
        assertTrue(tracks.setWritable(false))
        try {
            assumeFalse("root ignores permissions", tracks.canWrite())
            recorder.start("Late")
            recorder.recordFix(first)
        } finally {
            tracks.setWritable(true)
        }
        recorder.recordFix(second)
        assertEquals(2, TrackRecorder(tracks).recoverInterrupted().single().track.pointCount)
    }

    @Test
    fun aHundredThousandPointsAppendInLinearTime() {
        val recorder = TrackRecorder(temporary.newFolder("steady"))
        recorder.start("All day")
        fun appendUpTo(count: Int): Long {
            val before = recorder.pointCount
            val nanos = measureNanoTime {
                for (i in before until count) recorder.recordFix(first.copy(latitude = 10 + i / 10_000.0))
            }
            return nanos / (count - before)
        }
        appendUpTo(500)
        val early = appendUpTo(1_500)
        appendUpTo(99_000)
        val late = appendUpTo(100_000)
        println("Per-fix time: ${early / 1_000} µs at 1,000 points, ${late / 1_000} µs at 100,000 points")
        assertEquals(100_000, recorder.pointCount)
        assertTrue("early $early ns, late $late ns", late < early * 4 + 100_000)
        assertEquals(haversineMeters(10.0, 0.0, 19.9999, 0.0), recorder.distanceMeters, 1.0)
        recorder.discard()
    }

    @Test
    fun defaultNamesUseThePhonesOwnTime() {
        val now = Instant.parse("2026-12-25T23:30:00Z")
        assertEquals("Trail Dec 26 00:30", TrackRecorder.defaultTrackName(now = now, zone = ZoneId.of("Europe/Paris")))
        assertEquals("Moab Trail Dec 25 16:30", TrackRecorder.defaultTrackName("Moab Trail", now, ZoneId.of("America/Denver")))
        val saved = TrackRecorder(temporary.newFolder("utc")).saveTrack("Trail", listOf(listOf(first.toTrackPoint())), now)
        assertEquals("2026-12-25T23:30:00Z", saved.createdAtIso)
    }

    @Test
    fun aTrackOver16MegabytesIsListedAndOpens() {
        val tracks = temporary.newFolder("long")
        val count = 200_000
        File(tracks, "long.gpx").bufferedWriter().use { out ->
            out.write("""<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1"><trk><name>Long way</name><trkseg>""")
            for (i in 0 until count) {
                out.write("""<trkpt lat="${"%.5f".format(Locale.US, 10 + i / 10_000.0)}" lon="20.000000"><ele>3094.0</ele>""")
                out.write("<time>2026-12-01T00:00:00.000Z</time></trkpt>\n")
            }
            out.write("</trkseg></trk></gpx>")
        }
        assertTrue(File(tracks, "long.gpx").length() > 16 * 1024 * 1024)
        val listed = TrackRecorder(tracks).listSavedTracks().single()
        assertEquals("Long way", listed.name)
        assertEquals(count, listed.pointCount)
        assertEquals(haversineMeters(10.0, 20.0, 10 + (count - 1) / 10_000.0, 20.0), listed.distanceMeters, 1.0)
        assertEquals(count, TrackRecorder(tracks).loadTrack(listed).segments.single().size)
    }

    @Test
    fun everyGpxFileIsListedAndOneThatCannotBeDrawnSaysWhy() {
        val tracks = temporary.newFolder("mixed")
        val recorder = TrackRecorder(tracks)
        recorder.saveTrack("Good", listOf(listOf(first.toTrackPoint(), second.toTrackPoint())))
        File(tracks, "empty.gpx").writeText("")
        File(tracks, "Cut off (1).gpx").writeText("<gpx><trk><name>Half</name><trkseg><trkpt lat=\"1\" lon=\"2\"/>")
        File(tracks, "short.gpx").writeText("<gpx><trk><name>Named</name>")
        File(tracks, "pins.gpx").writeText("""<gpx><wpt lat="1" lon="2"/></gpx>""")
        File(tracks, ".recording.gpx.staging").writeText("ignored")

        val listed = recorder.listSavedTracks().associateBy { it.name }
        assertEquals(setOf("Good", "empty", "Half", "Named", "pins"), listed.keys)
        assertNull(listed.getValue("Good").problem)
        assertTrue(listed.getValue("empty").problem!!.contains("damaged"))
        assertTrue(listed.getValue("Half").problem!!.contains("damaged"))
        assertTrue(listed.getValue("pins").problem!!.contains("no track"))
        for (track in listed.values) assertTrue(recorder.deleteTrack(track.id))
        assertTrue(recorder.listSavedTracks().isEmpty())
    }

    @Test
    fun listSavedTracksCachesAndInvalidatesOnExternalRewriteAndDelete() {
        val tracks = temporary.newFolder("cache")
        val recorder = TrackRecorder(tracks)
        val saved = recorder.saveTrack("Ridge Pass", listOf(listOf(first.toTrackPoint(), second.toTrackPoint())))
        val firstPass = recorder.listSavedTracks().single()
        val secondPass = recorder.listSavedTracks().single()
        assertEquals(firstPass, secondPass)
        assertEquals("Ridge Pass", secondPass.name)
        assertEquals(2, secondPass.pointCount)

        // Rewrite the .gpx file externally with different content and size; summary cache must invalidate.
        saved.file.writeText(
            buildString {
                appendGpx11(
                    "Updated Summit Loop",
                    listOf(listOf(first.toTrackPoint())),
                    Instant.parse("2026-12-29T12:00:00Z").toString(),
                )
            },
        )
        val refreshed = recorder.listSavedTracks().single()
        assertEquals("Updated Summit Loop", refreshed.name)
        assertEquals(1, refreshed.pointCount)

        assertTrue(recorder.deleteTrack(saved.id))
        assertTrue(recorder.listSavedTracks().isEmpty())
    }

    @Test
    fun appendGpx11FormatsNegativeSubUnitAndZeroCoordinatesAccurately() {
        val points = listOf(
            TrackPoint(-0.5, -0.000001, elevationMeters = -12.4, timeIso = "2026-12-29T00:00:00Z"),
            TrackPoint(0.0, 0.0, elevationMeters = 0.0, timeIso = null),
        )
        val xml = buildString { appendGpx11("Zero & Subunit", listOf(points), "2026-12-29T00:00:00Z") }
        assertTrue(xml, """<trkpt lat="-0.500000" lon="-0.000001">""" in xml)
        assertTrue(xml, "<ele>-12.4</ele>" in xml)
        assertTrue(xml, """<trkpt lat="0.000000" lon="0.000000">""" in xml)
        assertTrue(xml, "<ele>0.0</ele>" in xml)
        assertTrue(xml, "<name>Zero &amp; Subunit</name>" in xml)
    }

    @Test
    fun recordingJournalEscapesNamesAndSkipsBlankLinesOnRead() {
        val dir = temporary.newFolder("journal-escape")
        val file = RecordingJournal.newFile(dir, "esc")
        val trickyName = "Rim \"A\" \\ Loop\t#1"
        val journal = RecordingJournal(file, trickyName, elapsedMs = { 0L }, sync = {})
        journal.append(TrackPoint(38.5733, -109.5498, 1226.5, "2026-12-29T01:00:00Z"))
        journal.append(TrackPoint(38.5800, -109.5510, null, null))
        file.appendText("\n   \n{\"lat\":38.59,\"lon\":\n")

        val recovered = RecordingJournal.read(file)
        assertEquals(trickyName, recovered.name)
        assertEquals(2, recovered.points.size)
        assertEquals(1226.5, recovered.points[0].elevationMeters!!, 0.001)
        assertNull(recovered.points[1].elevationMeters)
        assertNull(recovered.points[1].timeIso)
        journal.delete()
    }

    @Test
    fun gpsLocationGeoJsonHandlesNullPropertiesAndNonFiniteValues() {
        val empty = JSONObject(gpsLocationGeoJson(null))
        assertEquals("FeatureCollection", empty.getString("type"))
        assertEquals(0, empty.getJSONArray("features").length())

        val full = JSONObject(
            gpsLocationGeoJson(
                GpsFix(39.2508, -106.2925, elevationMeters = 3094.0, accuracyMeters = 4.5f),
            ),
        )
        val feature = full.getJSONArray("features").getJSONObject(0)
        assertEquals("Feature", feature.getString("type"))
        val coords = feature.getJSONObject("geometry").getJSONArray("coordinates")
        assertEquals(-106.2925, coords.getDouble(0), 1e-9)
        assertEquals(39.2508, coords.getDouble(1), 1e-9)
        val props = feature.getJSONObject("properties")
        assertEquals(3094.0, props.getDouble("ele"), 1e-9)
        assertEquals(4.5, props.getDouble("accuracy"), 1e-6)

        val nonFinite = JSONObject(
            gpsLocationGeoJson(
                GpsFix(39.2508, -106.2925, elevationMeters = Double.NaN, accuracyMeters = Float.POSITIVE_INFINITY),
            ),
        )
        val nonFiniteProps = nonFinite.getJSONArray("features").getJSONObject(0).getJSONObject("properties")
        assertEquals(0, nonFiniteProps.length())
    }

    @Test
    fun tracksGeoJsonHandlesEmptySinglePointAndMultiSegmentTracks() {
        assertEquals(0, JSONObject(tracksGeoJson(emptyList())).getJSONArray("features").length())
        assertEquals(0, JSONObject(tracksGeoJson(listOf(listOf(emptyList())))).getJSONArray("features").length())

        val p1 = TrackPoint(39.0, -106.0)
        val p2 = TrackPoint(39.1, -106.1)
        val p3 = TrackPoint(39.2, -106.2)
        val singlePoint = JSONObject(tracksGeoJson(listOf(listOf(emptyList(), listOf(p1), emptyList()))))
        val spFeatures = singlePoint.getJSONArray("features")
        assertEquals(2, spFeatures.length())
        assertEquals("start", spFeatures.getJSONObject(0).getJSONObject("properties").getString("role"))
        assertEquals("end", spFeatures.getJSONObject(1).getJSONObject("properties").getString("role"))

        val multi = JSONObject(tracksGeoJson(listOf(listOf(emptyList(), listOf(p1), emptyList(), listOf(p2, p3), emptyList()))))
        val features = multi.getJSONArray("features")
        assertEquals(3, features.length())
        assertEquals("LineString", features.getJSONObject(0).getJSONObject("geometry").getString("type"))
        val startCoords = features.getJSONObject(1).getJSONObject("geometry").getJSONArray("coordinates")
        val endCoords = features.getJSONObject(2).getJSONObject("geometry").getJSONArray("coordinates")
        assertEquals(39.0, startCoords.getDouble(1), 1e-9)
        assertEquals(39.2, endCoords.getDouble(1), 1e-9)
    }

    @Test
    fun trackFileSlugAndFormattersMatchLocaleIndependentOutput() {
        assertEquals("weston-pass-recovered", trackFileSlug("Weston Pass (recovered)"))
        assertEquals("track", trackFileSlug("---!!!---"))
        assertEquals("a".repeat(35) + "-", trackFileSlug("a".repeat(35) + "-b"))
        assertEquals("a".repeat(35), trackFileSlug("a".repeat(35) + "---"))

        assertEquals("0 m (0.00 mi)", formatDistance(0.0))
        assertEquals("999 m (0.62 mi)", formatDistance(999.0))
        assertEquals("1.00 km (0.62 mi)", formatDistance(1_000.0))
        assertEquals("11.12 km (6.91 mi)", formatDistance(11_119.5))
        assertEquals("0 m", formatCompactDistance(0.0))
        assertEquals("1.89 km", formatCompactDistance(1_890.0))
        assertEquals("39.2508°N, 106.2925°W", formatCoordinate(39.2508, -106.2925))
        assertEquals("0.0000°N, 0.0000°E", formatCoordinate(0.0, 0.0))
        assertEquals("12.3457°S, 45.0005°E", formatCoordinate(-12.34567, 45.0005))
        assertEquals("Trail (3)", unusedName("Trail", setOf("Trail", "Trail (2)")))
    }

    private fun waitUntil(condition: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (!condition()) {
            assertTrue("Timed out", System.nanoTime() < deadline)
            Thread.sleep(10)
        }
    }

    private fun journals(directory: File) = directory.listFiles().orEmpty().filter { it.name.startsWith(".recording-") }
}
