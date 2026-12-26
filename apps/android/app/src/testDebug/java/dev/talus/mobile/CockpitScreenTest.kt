package dev.talus.mobile

import android.Manifest
import android.content.Intent
import android.location.LocationManager
import android.net.Uri
import android.os.Looper
import android.os.Vibrator
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.text.TextLayoutResult
import androidx.core.app.ActivityOptionsCompat
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.time.Instant
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.system.measureNanoTime

private const val ROUTE_GPX = """<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Talus">
  <wpt lat="39.250000" lon="-106.290000"><name>Start</name></wpt>
  <wpt lat="39.270000" lon="-106.290000"><name>Destination</name></wpt>
  <trk><name>To the lake</name><trkseg>
    <trkpt lat="39.250000" lon="-106.290000"></trkpt>
    <trkpt lat="39.260000" lon="-106.290000"></trkpt>
    <trkpt lat="39.270000" lon="-106.290000"></trkpt>
  </trkseg></trk>
</gpx>"""

/** Drives the whole cockpit over real storage and a real HTTP rig; only the native map is replaced. */
@RunWith(RobolectricTestRunner::class)
class CockpitScreenTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val app get() = RuntimeEnvironment.getApplication() as TalusApplication
    private val lake = Place("Turquoise Lake", "lake", -106.37, 39.27)
    private val town = Place("Leadville", "town", -106.29, 39.25)

    private var search = PlaceSearch { _, _, _ -> emptyList() }
    private val model by lazy { TalusViewModel(app, app.trackSession) { pack, query, bounds -> search.find(pack, query, bounds) } }
    private var map: MapEvents? = null
    private var mapAttempt = -1
    private var rig: HttpServer? = null
    private val releaseRig = CountDownLatch(1)

    @After
    fun stopRig() {
        releaseRig.countDown()
        rig?.stop(0)
    }

    /** Answers permission prompts the way the user would. */
    private inner class PermissionPrompt(private val grant: Boolean) : ActivityResultRegistryOwner {
        val asked = mutableListOf<String>()
        override val activityResultRegistry = object : ActivityResultRegistry() {
            override fun <I, O> onLaunch(
                requestCode: Int,
                contract: ActivityResultContract<I, O>,
                input: I,
                options: ActivityOptionsCompat?,
            ) {
                val permissions = (input as Array<*>).filterIsInstance<String>()
                asked += permissions
                if (grant) shadowOf(app).grantPermissions(*permissions.toTypedArray())
                @Suppress("UNCHECKED_CAST")
                dispatchResult(requestCode, permissions.associateWith { grant } as O)
            }
        }
    }

    private fun showCockpit(
        prompt: ActivityResultRegistryOwner? = null,
        manifestOverride: String = "",
        gpxOverride: String = "",
    ) {
        compose.setContent {
            CompositionLocalProvider(
                LocalActivityResultRegistryOwner provides (prompt ?: compose.activity),
            ) { Cockpit(manifestOverride, gpxOverride) }
        }
    }

    @Composable
    private fun Cockpit(manifestOverride: String, gpxOverride: String) {
        // Consumed once, as MainActivity does.
        var pendingLink by remember { mutableStateOf(manifestOverride) }
        var pendingGpx by remember { mutableStateOf(gpxOverride) }
        TalusCockpitScreen(
            manifestOverride = pendingLink,
            onConsumeManifestOverride = { pendingLink = "" },
            gpxOverride = pendingGpx,
            onConsumeGpx = { pendingGpx = "" },
            model = model,
            map = { _, _, attempt, events ->
                mapAttempt = attempt
                map = events
                Box(Modifier)
            },
        )
    }

    private fun waitUntil(condition: () -> Boolean) = compose.waitUntil(15_000) {
        shadowOf(Looper.getMainLooper()).idle()
        condition()
    }

    private fun waitForText(text: String) =
        waitUntil { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }

    private fun startRig(port: Int, stallMapAfter: Int? = null, ranges: MutableList<String> = mutableListOf()): HttpServer {
        val manifest = testManifest("Leadville, Colorado")
        var stalls = stallMapAfter
        return HttpServer.create(InetSocketAddress("127.0.0.1", port), 0).apply {
            executor = Executors.newCachedThreadPool()
            createContext("/trip-pack/manifest.json") { exchange ->
                exchange.sendResponseHeaders(200, manifest.size.toLong())
                exchange.responseBody.use { it.write(manifest) }
            }
            for ((name, body) in listOf(MAP_FILE to TEST_MAP, SEARCH_FILE to TEST_SEARCH)) {
                createContext("/trip-pack/$name") { exchange ->
                    val range = exchange.requestHeaders.getFirst("Range")
                    range?.let { ranges += it }
                    val from = range?.removePrefix("bytes=")?.removeSuffix("-")?.toInt() ?: 0
                    exchange.responseHeaders.add("ETag", "\"${sha256(body)}\"")
                    if (range != null) {
                        exchange.responseHeaders.add("Content-Range", "bytes $from-${body.size - 1}/${body.size}")
                    }
                    exchange.sendResponseHeaders(if (range != null) 206 else 200, (body.size - from).toLong())
                    val stall = stalls.takeIf { name == MAP_FILE }
                    exchange.responseBody.use {
                        if (stall != null) {
                            stalls = null
                            it.write(body, 0, stall)
                            it.flush()
                            releaseRig.await()
                        } else {
                            it.write(body, from, body.size - from)
                        }
                    }
                }
            }
            start()
            rig = this
        }
    }

    private fun typeSearch(query: String) {
        compose.onNodeWithContentDescription("Find a place").performTextReplacement(query)
        compose.onNodeWithContentDescription("Find a place").performImeAction()
    }

    @Test
    fun aFailedDownloadExplainsItselfAndRetrySucceeds() {
        val port = ServerSocket(0).use { it.localPort }
        showCockpit()
        waitForText("Connect to Talus rig")
        compose.onNodeWithContentDescription("Trip pack manifest or rig URL")
            .performTextInput("127.0.0.1:$port/trip-pack/manifest.json")
        compose.onNodeWithText("Download trip pack").performClick()
        waitForText("Could not connect to 127.0.0.1:$port")

        startRig(port)
        compose.onNodeWithText("Retry download").performClick()
        waitForText("Search Leadville…")
        compose.onNodeWithText("SHA-256 verified", substring = true).assertIsDisplayed()
        assertEquals("127.0.0.1:$port/trip-pack/manifest.json", model.lastRigAddress)
    }

    @Test
    fun aStoppedDownloadResumesFromTheBytesItKept() {
        val ranges = CopyOnWriteArrayList<String>()
        val port = startRig(0, stallMapAfter = 65_536, ranges = ranges).address.port
        showCockpit()
        waitForText("Connect to Talus rig")
        compose.onNodeWithContentDescription("Trip pack manifest or rig URL")
            .performTextInput("127.0.0.1:$port/trip-pack/manifest.json")
        compose.onNodeWithText("Download trip pack").performClick()
        val staged = File(app.filesDir, "packs/${sha256(testManifest("Leadville, Colorado"))}.partial/$MAP_FILE")
        waitUntil { staged.length() == 65_536L }

        compose.onNodeWithText("Stop download").performClick()
        compose.onNodeWithText("Stopping…").assertIsDisplayed()
        // The JDK's disconnect() waits for a blocked read, unlike Android's, so let the rig hang up.
        releaseRig.countDown()
        waitUntil { !model.state.value.loading }
        assertNull(model.state.value.pack)
        assertNull(model.state.value.error)

        compose.onNodeWithText("Download trip pack").performClick()
        waitForText("Search Leadville…")
        assertEquals(listOf("bytes=65536-"), ranges)
    }

    @Test
    fun anUnreadableActivePackFallsBackToAnotherAndSaysSo() {
        installTestPack(app.filesDir, "Moab, Utah", active = false)
        File(app.filesDir, "packs/active").writeText(sha256("gone".encodeToByteArray()))
        showCockpit()
        waitForText("Talus switched to Moab, Utah")
        compose.onNodeWithText("Search Moab…").assertIsDisplayed()
    }

    @Test
    fun aDamagedActivePackStillOpensWithAWarning() {
        val id = installTestPack(app.filesDir, "Moab, Utah")
        File(app.filesDir, "packs/$id/$MAP_FILE").writeBytes(TEST_MAP.copyOf().also { it[9] = 0x7f })
        showCockpit()
        waitForText("Moab, Utah failed its SHA-256 check")
        compose.onNodeWithText("Not verified", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Dismiss").performClick()
        compose.onNodeWithText("Moab, Utah failed", substring = true).assertDoesNotExist()
    }

    @Test
    fun aSlowOlderSearchCannotReplaceNewerResults() {
        installTestPack(app.filesDir, "Leadville")
        val slow = CompletableDeferred<List<Place>>()
        // Like the real SQLite call, the first search ignores cancellation and still returns rows.
        search = PlaceSearch { _, query, _ ->
            if (query == "lake") {
                withContext(NonCancellable) { slow.await() }
            } else {
                listOf(town)
            }
        }
        showCockpit()
        waitForText("Search Leadville…")
        typeSearch("lake")
        waitForText("Searching…")
        typeSearch("town")
        waitForText("Matching places (1)")
        slow.complete(listOf(lake))
        shadowOf(Looper.getMainLooper()).idle()
        compose.onNodeWithText("Turquoise Lake").assertDoesNotExist()
        assertEquals(listOf(town), model.state.value.results)
    }

    @Test
    fun aFailedSearchCanBeRetriedAndBackClosesTheResults() {
        installTestPack(app.filesDir, "Leadville")
        var broken = true
        search = PlaceSearch { _, _, _ -> if (broken) error("") else listOf(lake) }
        showCockpit()
        waitForText("Search Leadville…")
        typeSearch("lake")
        waitForText("Search couldn't read this trip pack.")
        broken = false
        compose.onNodeWithText("Retry").performClick()
        waitForText("Matching places (1)")

        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithText("Matching places", substring = true).assertDoesNotExist()
        assertFalse(compose.activity.isFinishing)
    }

    @Test
    fun aRefusedLocationPromptExplainsAndDoesNotStartRecording() {
        installTestPack(app.filesDir, "Leadville")
        val prompt = PermissionPrompt(grant = false)
        showCockpit(prompt)
        waitForText("Search Leadville…")
        compose.onNodeWithContentDescription("Record track").performClick()
        waitForText("Talus needs location access")
        assertTrue(Manifest.permission.ACCESS_FINE_LOCATION in prompt.asked)
        compose.onNodeWithContentDescription("Record track").assertIsDisplayed()
        assertFalse(app.trackSession.recording.value.active)

        compose.onNodeWithText("Settings").performClick()
        assertEquals(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            shadowOf(compose.activity).nextStartedActivity.action,
        )
    }

    @Test
    fun recordingWaitsForPermissionRunsInTheBackgroundAndSaves() {
        installTestPack(app.filesDir, "Leadville")
        shadowOf(app.getSystemService(LocationManager::class.java)).setProviderEnabled(LocationManager.GPS_PROVIDER, true)
        showCockpit(PermissionPrompt(grant = true))
        waitForText("Search Leadville…")
        compose.onNodeWithContentDescription("Record track").performClick()
        waitForText("REC · Waiting for GPS")
        assertEquals(TrackRecordingService::class.java.name, shadowOf(app).nextStartedService.component?.className)

        // The screen's ViewModel is gone here, as when Android destroys the activity.
        val now = System.currentTimeMillis()
        app.trackSession.onFix(GpsFix(39.25, -106.29, timeEpochMs = now))
        app.trackSession.onFix(GpsFix(39.26, -106.30, timeEpochMs = now + 1_000))
        assertEquals(2, TalusViewModel(app).state.value.activeTrackPointCount)

        waitForText("REC · 2 pts")
        compose.onNodeWithContentDescription("Stop & save GPX").performClick()
        waitUntil { model.state.value.savedTracks.size == 1 }
        assertEquals(2, model.state.value.savedTracks.single().pointCount)
        assertEquals(1, File(app.filesDir, "tracks").listFiles { f -> f.extension == "gpx" }!!.size)
    }

    @Test
    fun aTrackThatCannotBeSavedKeepsRecordingAndSavesOnRetry() {
        installTestPack(app.filesDir, "Leadville")
        app.trackSession.start("Trail")
        app.trackSession.onFix(GpsFix(39.25, -106.29))
        val tracks = File(app.filesDir, "tracks")
        tracks.deleteRecursively()
        tracks.writeText("in the way")
        showCockpit()
        waitForText("REC · 1 pts")
        compose.onNodeWithContentDescription("Stop & save GPX").performClick()
        waitForText("Could not create offline tracks directory.")
        compose.onNodeWithText("REC · 1 pts", substring = true).assertIsDisplayed()

        tracks.delete()
        compose.onNodeWithContentDescription("Stop & save GPX").performClick()
        waitUntil { model.state.value.savedTracks.size == 1 }
        assertFalse(model.state.value.isRecordingTrack)
    }

    @Test
    fun aRecordingKilledMidTrackIsSavedAndNamedOnceOnTheNextLaunch() {
        installTestPack(app.filesDir, "Leadville")
        val tracks = File(app.filesDir, "tracks")
        TrackRecorder(tracks).apply {
            start("Mosquito Pass")
            repeat(50) { recordFix(GpsFix(39.25 + it / 1_000.0, -106.29, timeEpochMs = 1_764_500_000_000L + it * 1_000L)) }
            // The process dies here: neither stopAndSave nor discard runs.
        }
        showCockpit()
        val stoppedAt = formatLocalTime(Instant.ofEpochMilli(1_764_500_049_000L))
        waitForText("Recording was cut off after $stoppedAt. It is saved as “Mosquito Pass (recovered)”.")
        waitUntil { model.state.value.savedTracks.map { it.pointCount } == listOf(50) }
        compose.onNodeWithText("Show").performClick()
        waitUntil { model.state.value.displayedTrack?.segments?.single()?.size == 50 }
        compose.onNodeWithText("Recording was cut off", substring = true).assertDoesNotExist()

        val nextLaunch = TrackRecorder(tracks)
        assertTrue(nextLaunch.recoverInterrupted().isEmpty())
        assertEquals(1, nextLaunch.listSavedTracks().size)
    }

    @Test
    fun aLongRecordingTakesEachFixAsFastAsAShortOne() {
        app.trackSession.start("All day")
        val start = System.currentTimeMillis()
        fun fixes(range: IntRange) = measureNanoTime {
            for (i in range) app.trackSession.onFix(GpsFix(10 + i / 10_000.0, 20.0, timeEpochMs = start + i * 1_000L))
        }
        fixes(0 until 5_000) // warm up
        val early = fixes(5_000 until 15_000)
        fixes(15_000 until 90_000)
        val late = fixes(90_000 until 100_000)
        assertEquals(100_000, app.trackSession.recording.value.pointCount)
        // Copying or measuring the whole track for each fix makes the late ones more than 15 times slower.
        assertTrue("early ${early / 1_000_000} ms, late ${late / 1_000_000} ms", late < early * 4 + 500_000_000)
        app.trackSession.finish()
    }

    @Test
    fun aTrackSavedDuringTheStartupListingIsListedWithTheOthers() {
        val tracks = File(app.filesDir, "tracks")
        TrackRecorder(tracks).saveTrack("Long", listOf(List(200_000) { TrackPoint(10 + it / 25_000.0, 20.0) }))
        installTestPack(app.filesDir, "Leadville")
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION)
        showCockpit()
        // Once it reads this file, the listing has the folder's old contents.
        waitUntil { Thread.getAllStackTraces().values.any { stack -> stack.any { it.methodName == "summarizeGpx" } } }
        compose.runOnUiThread { model.startTrackRecording() }
        app.trackSession.onFix(GpsFix(39.25, -106.29))
        compose.runOnUiThread { model.stopAndSaveTrackRecording() }
        waitUntil { !model.state.value.isRecordingTrack && !model.state.value.loadingTracks }
        waitUntil { model.state.value.savedTracks.map { it.pointCount }.toSet() == setOf(1, 200_000) }
    }

    @Test
    fun aSlowSaveHoldsUpNoFix() {
        val saving = CountDownLatch(1)
        val release = CountDownLatch(1)
        val recorder = TrackRecorder(File(app.filesDir, "slow"), syncJournal = {
            saving.countDown()
            release.await(30, TimeUnit.SECONDS)
        })
        val session = TrackSession(app, recorder)
        session.start("Slow")
        session.onFix(GpsFix(39.25, -106.29))
        val executor = Executors.newFixedThreadPool(2)
        try {
            val saved = executor.submit<SavedTrack?> { session.finish() }
            assertTrue(saving.await(10, TimeUnit.SECONDS))
            executor.submit { session.onFix(GpsFix(39.26, -106.29)) }.get(5, TimeUnit.SECONDS)
            assertEquals(39.26, session.fix.value!!.latitude, 0.0)
            release.countDown()
            assertEquals("Slow", saved.get(10, TimeUnit.SECONDS)?.name)
        } finally {
            release.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun aTrackSavedByAnEarlierScreenAppearsInTheList() {
        installTestPack(app.filesDir, "Leadville")
        app.trackSession.start("Earlier screen")
        app.trackSession.onFix(GpsFix(39.25, -106.29))
        showCockpit()
        waitUntil { model.state.value.isRecordingTrack && !model.state.value.loadingTracks }
        assertEquals("Earlier screen", app.trackSession.finish()?.name)
        waitUntil { model.state.value.savedTracks.map { it.name } == listOf("Earlier screen") }
        assertNull(app.trackSession.finish())
    }

    @Test
    fun aRecordingThatCouldNotBeRecoveredSaysSoAndIsSavedOnceThereIsSpace() {
        installTestPack(app.filesDir, "Leadville")
        val tracks = File(app.filesDir, "tracks")
        TrackRecorder(tracks).apply {
            saveTrack("Old", listOf(listOf(TrackPoint(39.25, -106.29))))
            start("Cut off")
            recordFix(GpsFix(39.25, -106.29))
        }
        val journal = tracks.listFiles()!!.single { it.name.startsWith(".recording-") }
        // Its staging name is taken by a folder, so the GPX cannot be written.
        val slug = RecordingJournal.read(journal).startedAt.let {
            java.time.format.DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss").withZone(java.time.ZoneOffset.UTC).format(it)
        }
        val blocker = File(tracks, ".$slug-cut-off-recovered.gpx.staging/x").apply { mkdirs() }
        showCockpit()
        waitForText("couldn't be saved yet")
        assertTrue(model.state.value.recoveredTracks.isEmpty())
        assertTrue(blocker.delete() && blocker.parentFile!!.delete())
        waitUntil { model.state.value.savedTracks.size == 1 }
        compose.runOnUiThread { model.deleteSavedTrack(model.state.value.savedTracks.single().id) }
        waitForText("Recording was cut off")
        waitUntil { model.state.value.savedTracks.map { it.name } == listOf("Cut off (recovered)") }
    }

    @Test
    fun twoTracksOnTheSameMapGetDifferentNames() {
        installTestPack(app.filesDir, "Leadville, Colorado")
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION)
        showCockpit()
        waitUntil { !model.state.value.loadingTracks }
        for (count in 1..2) {
            compose.runOnUiThread { model.startTrackRecording() }
            app.trackSession.onFix(GpsFix(39.25, -106.29))
            compose.runOnUiThread { model.stopAndSaveTrackRecording() }
            waitUntil { model.state.value.savedTracks.size == count && !model.state.value.isRecordingTrack }
        }
        val names = model.state.value.savedTracks.map { it.name }
        assertEquals(2, names.toSet().size)
        assertTrue(names.toString(), names.all { it.startsWith("Leadville Trail ") })
    }

    @Test
    fun theMapOpensBeforeALongTrackListIsRead() {
        installTestPack(app.filesDir, "Leadville")
        val tracks = File(app.filesDir, "tracks").apply { mkdirs() }
        File(tracks, "long.gpx").bufferedWriter().use { out ->
            out.write("<gpx><trk><name>Long way</name><trkseg>")
            repeat(300_000) { out.write("<trkpt lat=\"39.${100_000 + it}\" lon=\"-106.3\"/>") }
            out.write("</trkseg></trk></gpx>")
        }
        // Unconfined sees every published state, so this does not depend on how fast the file is read.
        val states = CopyOnWriteArrayList<ScreenState>()
        CoroutineScope(Dispatchers.Unconfined).launch { model.state.collect { states += it } }
        showCockpit()
        waitUntil { !model.state.value.loadingTracks }
        assertTrue(states.any { it.pack != null && !it.starting && it.loadingTracks })

        compose.onNodeWithContentDescription("Tracks (1)").performClick()
        waitForText("more than 250,000 points")
    }

    @Test
    fun aDamagedTrackCanBeSharedAndDeletedButNotShown() {
        installTestPack(app.filesDir, "Leadville")
        val file = File(app.filesDir, "tracks/broken.gpx").apply {
            parentFile!!.mkdirs()
            writeText("<gpx><trk><name>Half a pass</name>")
        }
        showCockpit()
        waitUntil { model.state.value.savedTracks.size == 1 }
        compose.onNodeWithContentDescription("Tracks (1)").performClick()
        waitForText("Can't be shown: the file is damaged.")
        compose.onNodeWithContentDescription("Show track Half a pass").assertDoesNotExist()
        compose.onNodeWithContentDescription("Share GPX track Half a pass").performClick()
        assertEquals(Intent.ACTION_CHOOSER, shadowOf(compose.activity).nextStartedActivity.action)

        compose.onNodeWithContentDescription("Delete track Half a pass").performClick()
        // The dialog's button. The row's own has a description.
        compose.onNode(hasText("Delete") and SemanticsMatcher.keyNotDefined(SemanticsProperties.ContentDescription))
            .performClick()
        waitUntil { !file.exists() && model.state.value.savedTracks.isEmpty() }
    }

    private val savedTrackFiles get() = File(app.filesDir, "tracks").listFiles().orEmpty().filter { it.name.endsWith(".gpx") }

    @Test
    fun aFileFromAnotherAppIsSavedOnlyAfterTheTapAndThenShown() {
        installTestPack(app.filesDir, "Leadville")
        showCockpit(gpxOverride = shareGpx(ROUTE_GPX))
        waitForText("1 track and 2 waypoints")
        compose.onNodeWithText("To the lake").assertIsDisplayed()
        assertTrue(savedTrackFiles.isEmpty() && model.state.value.waypoints.isEmpty())
        assertFalse(File(app.cacheDir, "import.gpx").exists())

        compose.onNodeWithText("Save import").performClick()
        waitUntil { model.state.value.displayedTrack?.track?.name == "To the lake" }
        waitUntil { model.state.value.savedTracks.map { it.name } == listOf("To the lake") }
        assertEquals(setOf("Start", "Destination"), model.state.value.waypoints.map { it.name }.toSet())
        compose.onNodeWithText("Import GPX").assertDoesNotExist()
        assertEquals(1, savedTrackFiles.size)
    }

    @Test
    fun cancellingAnImportSavesNothing() {
        installTestPack(app.filesDir, "Leadville")
        showCockpit(gpxOverride = shareGpx(ROUTE_GPX))
        waitForText("Save import")
        compose.onNodeWithText("Cancel").performClick()
        waitUntil { compose.onAllNodesWithText("Save import").fetchSemanticsNodes().isEmpty() }
        assertNull(model.state.value.gpxImport)
        assertTrue(savedTrackFiles.isEmpty() && model.state.value.waypoints.isEmpty())
    }

    @Test
    fun aFileThatCannotBeImportedSaysWhy() {
        installTestPack(app.filesDir, "Leadville")
        showCockpit(gpxOverride = shareGpx("<gpx><trk><trkseg>"))
        waitForText("This file is damaged or is not a GPX file.")
        compose.runOnUiThread { model.openGpx(Uri.parse("content://dev.talus.test/gone.gpx")) }
        waitForText("Couldn't open that file.")
        assertNull(model.state.value.gpxImport)
        assertFalse(model.state.value.readingGpx)
        assertTrue(savedTrackFiles.isEmpty())
    }

    @Test
    fun aFileThatNeverArrivesDoesNotBlockTheNextOne() {
        installTestPack(app.filesDir, "Leadville")
        val stalled = CountDownLatch(1)
        val asked = CountDownLatch(1)
        val slow = Uri.parse("content://dev.talus.test/slow.gpx")
        shadowOf(app.contentResolver).registerInputStreamSupplier(slow) {
            asked.countDown()
            stalled.await()
            "".byteInputStream()
        }
        showCockpit(gpxOverride = slow.toString())
        waitUntil { asked.count == 0L }
        val next = Uri.parse(shareGpx(ROUTE_GPX))
        compose.runOnUiThread { model.openGpx(next) }
        waitForText("Save import")
        stalled.countDown()
        waitUntil { app.cacheDir.listFiles().orEmpty().none { it.name.startsWith("import") } }
        compose.onNodeWithText("Save import").assertExists()
        assertNull(model.state.value.error)
    }

    @Test
    fun aFileOpenedAtLaunchDoesNotRepeatASavedName() {
        installTestPack(app.filesDir, "Leadville")
        saveLine("Once")
        val xml = """<gpx><trk><name>Once</name><trkseg><trkpt lat="39.25" lon="-106.29"/></trkseg></trk></gpx>"""
        showCockpit(gpxOverride = shareGpx(xml))
        waitUntil { model.state.value.gpxImport != null }
        assertEquals("Once (2)", model.state.value.gpxImport!!.lines.single().name)
    }

    @Test
    fun aFailedImportKeepsNothingAndCanBeTriedAgain() {
        installTestPack(app.filesDir, "Leadville")
        val blocker = File(app.filesDir, "waypoints/waypoints.json.staging/x").apply { mkdirs() }
        showCockpit(gpxOverride = shareGpx(ROUTE_GPX))
        waitForText("Save import")
        compose.onNodeWithText("Save import").performClick()
        waitForText("Nothing was imported")
        assertTrue(savedTrackFiles.isEmpty())

        assertTrue(blocker.delete() && blocker.parentFile!!.delete())
        compose.onNodeWithText("Save import").performClick()
        waitUntil { model.state.value.waypoints.size == 2 && savedTrackFiles.size == 1 }
    }

    @Test
    fun aFileWithOnlyWaypointsOpensThePins() {
        installTestPack(app.filesDir, "Leadville")
        showCockpit(gpxOverride = shareGpx("""<gpx><wpt lat="39.25" lon="-106.29"><name>Spring</name></wpt></gpx>"""))
        waitForText("1 waypoint")
        compose.onNodeWithText("Save import").performClick()
        waitForText("Pins (1)")
        compose.onNodeWithText("Spring").assertExists()
    }

    @Test
    @Config(qualifiers = "w320dp-h568dp", fontScale = 2f)
    @GraphicsMode(GraphicsMode.Mode.NATIVE) // Measures text as a phone does.
    fun theLargestTextOnASmallPhoneLeavesTheButtonsInReach() {
        installTestPack(app.filesDir, "Leadville")
        val names = listOf("🏔️ مسار البحيرة الطويل ".repeat(8), "Ein sehr langer Name ohne Ende ".repeat(8)) + List(10) { "Track $it" }
        val point = """<trkpt lat="39.25" lon="-106.29"/><trkpt lat="39.27" lon="-106.29"/>"""
        showCockpit(gpxOverride = shareGpx(names.joinToString("", "<gpx>", "</gpx>") { "<trk><name>$it</name><trkseg>$point</trkseg></trk>" }))
        waitForText("12 tracks")
        compose.onNodeWithText("Cancel").assertIsDisplayed()
        compose.onNodeWithText("Save import").assertIsDisplayed().performClick()
        waitUntil { model.state.value.displayedTrack?.track?.name == names[0].trim() }

        waitForText("Follow")
        compose.onNodeWithText("Follow").assertIsDisplayed().performClick()
        arriveAt(39.26)
        waitForText("On the line")
        compose.onNodeWithText("Reverse").assertIsDisplayed()
        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText("Stop following", useUnmergedTree = true)
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
        assertFalse("The Stop button loses a word", layouts.single().hasVisualOverflow)
        assertTrue("The Stop button splits a word", layouts.single().lineCount <= 2)
        compose.onNodeWithText("Stop following").assertIsDisplayed().performClick()
        waitUntil { model.state.value.following == null }
    }

    /** A straight line north, about 2.2 km long, saved and listed. */
    private fun saveLine(name: String = "To the lake"): SavedTrack =
        TrackRecorder(File(app.filesDir, "tracks")).saveTrack(name, listOf(List(21) { TrackPoint(39.25 + it / 1_000.0, -106.29) }))

    private fun arriveAt(latitude: Double, longitude: Double = -106.29) =
        compose.runOnUiThread { app.trackSession.onFix(GpsFix(latitude, longitude, accuracyMeters = 5f)) }

    private fun followFromTheList(name: String = "To the lake") {
        waitUntil { model.state.value.savedTracks.isNotEmpty() }
        compose.onNodeWithContentDescription("Tracks (1)").performClick()
        compose.onNodeWithContentDescription("Follow track $name").performClick()
        waitUntil { model.state.value.following != null }
    }

    @Test
    fun followingALineShowsWhereThePersonIs() {
        installTestPack(app.filesDir, "Leadville")
        saveLine()
        showCockpit(PermissionPrompt(grant = true))
        followFromTheList()
        waitForText("Waiting for GPS")
        compose.onNodeWithText(FOLLOW_WARNING).assertIsDisplayed()
        compose.onNodeWithText(FOLLOW_NEEDS_SCREEN).assertIsDisplayed()
        compose.onNodeWithText("Reverse").assertIsNotEnabled()
        assertEquals("To the lake", model.state.value.displayedTrack?.track?.name)

        val vibrator = shadowOf(app.getSystemService(Vibrator::class.java))
        arriveAt(39.25)
        waitForText("On the line")
        waitForText("2.22 km (1.38 mi) left")
        compose.onNodeWithText("To the end · To the lake").assertIsDisplayed()
        assertFalse(vibrator.isVibrating)

        arriveAt(39.255, -106.288)
        waitForText("Off the line")
        waitForText("Line is 172 m W")
        assertTrue(vibrator.isVibrating)
        compose.runOnUiThread { app.getSystemService(Vibrator::class.java).cancel() }
        arriveAt(39.2555, -106.288)
        waitForText("Off the line")
        assertFalse(vibrator.isVibrating)
        arriveAt(39.256)
        waitForText("On the line")

        compose.onNodeWithText("Reverse").performClick()
        waitForText("To the start · To the lake")
        waitForText("667 m (0.41 mi) left")
        compose.onNodeWithText("Reverse").performClick()
        arriveAt(39.2699)
        waitForText("You have arrived")
        compose.onNodeWithText(FOLLOW_WARNING).assertIsDisplayed()

        compose.onNodeWithText("Stop following").performClick()
        waitUntil { model.state.value.following == null }
        compose.onNodeWithText("Follow").assertIsDisplayed()
    }

    @Test
    fun onlyTheStateIsAnnounced() {
        installTestPack(app.filesDir, "Leadville")
        saveLine()
        showCockpit(PermissionPrompt(grant = true))
        followFromTheList()
        arriveAt(39.251)
        waitForText("On the line")
        val live = SemanticsMatcher.keyIsDefined(SemanticsProperties.LiveRegion)
        val before = compose.onAllNodes(live).fetchSemanticsNodes().map { it.id to it.config[SemanticsProperties.Text] }
        arriveAt(39.253)
        waitForText("1.89 km")
        assertEquals(before, compose.onAllNodes(live).fetchSemanticsNodes().map { it.id to it.config[SemanticsProperties.Text] })
    }

    @Test
    fun followingBackLeadsToTheStartWhileTheRecordingGoesOn() {
        installTestPack(app.filesDir, "Leadville")
        showCockpit(PermissionPrompt(grant = true))
        waitForText("Search Leadville…")
        compose.onNodeWithContentDescription("Record track").performClick()
        for (step in 0..10) arriveAt(39.25 + step / 1_000.0)
        waitForText("Follow back")
        compose.onNodeWithText("Follow back").performClick()
        waitForText("To the start · Your recording")
        waitForText("1.11 km")
        compose.onNodeWithText(FOLLOW_NEEDS_SCREEN).assertDoesNotExist()
        for (step in 9 downTo 5) arriveAt(39.25 + step / 1_000.0)
        waitForText("556 m")
        assertTrue(model.state.value.isRecordingTrack)
        assertEquals(16, model.state.value.activeTrackPointCount)
        assertEquals(11, model.state.value.following!!.line.segments.single().size)

        compose.runOnUiThread { model.stopAndSaveTrackRecording() }
        waitUntil { model.state.value.savedTracks.size == 1 }
        waitUntil { model.state.value.following?.trackId == model.state.value.savedTracks.single().id }
        arriveAt(39.2501)
        waitForText("You have arrived")
    }

    @Test
    fun aFollowedLineSurvivesARestart() {
        installTestPack(app.filesDir, "Leadville")
        val saved = saveLine()
        showCockpit(PermissionPrompt(grant = true))
        followFromTheList()
        arriveAt(39.26)
        waitUntil { model.state.value.following?.reversed != null }
        compose.onNodeWithText("Reverse").performClick()
        val direction = model.state.value.following!!.reversed
        // The process ends: what it held in memory is gone, what it stored stays.
        val session = TrackSession(app, TrackRecorder(File(app.filesDir, "tracks")))
        val next = TalusViewModel(app, session)
        waitUntil { next.state.value.following != null }
        assertEquals(saved.id, next.state.value.following?.trackId)
        assertEquals(direction, next.state.value.following?.reversed)
        assertNull(next.state.value.following?.readout)
    }

    @Test
    fun aRestartOnTheWayBackKeepsTheProgress() {
        installTestPack(app.filesDir, "Leadville")
        val out = List(21) { TrackPoint(39.25 + it / 1_000.0, -106.29) }
        TrackRecorder(File(app.filesDir, "tracks")).saveTrack("There and back", listOf(out + out.reversed()))
        showCockpit(PermissionPrompt(grant = true))
        followFromTheList("There and back")
        for (step in 0..20 step 5) arriveAt(39.25 + step / 1_000.0)
        for (step in 15 downTo 10 step 5) arriveAt(39.25 + step / 1_000.0)
        waitForText("1.11 km")

        val session = TrackSession(app, TrackRecorder(File(app.filesDir, "tracks")))
        val next = TalusViewModel(app, session)
        waitUntil { next.state.value.following != null }
        compose.runOnUiThread { session.onFix(GpsFix(39.256, -106.29, accuracyMeters = 5f)) }
        waitUntil { next.state.value.following?.readout != null }
        assertEquals(667.0, next.state.value.following!!.readout!!.metersLeft, 5.0)
    }

    @Test
    fun turningRoundAtTheEndOfALoopStartsItAgain() {
        installTestPack(app.filesDir, "Leadville")
        val corners = listOf(39.25 to -106.29, 39.254 to -106.29, 39.254 to -106.285, 39.25 to -106.285, 39.25 to -106.29)
        TrackRecorder(File(app.filesDir, "tracks")).saveTrack("Loop", listOf(corners.map { TrackPoint(it.first, it.second) }))
        showCockpit(PermissionPrompt(grant = true))
        followFromTheList("Loop")
        for ((latitude, longitude) in corners) arriveAt(latitude, longitude)
        waitForText("You have arrived")
        compose.onNodeWithText("Reverse").performClick()
        waitForText("On the line")
    }

    @Test
    fun aWaypointChosenDuringARestartReplacesTheLine() {
        installTestPack(app.filesDir, "Leadville")
        saveLine()
        val camp = WaypointStore(File(app.filesDir, "waypoints")).add("Camp", 39.25, -106.29)
        showCockpit(PermissionPrompt(grant = true))
        followFromTheList()

        val session = TrackSession(app, TrackRecorder(File(app.filesDir, "tracks")))
        val next = TalusViewModel(app, session)
        compose.runOnUiThread { next.toggleActiveWaypoint(camp) }
        waitUntil { !next.state.value.loadingTracks && next.state.value.displayedTrack != null }
        compose.waitForIdle()
        assertEquals("Camp", next.state.value.activeWaypoint?.name)
        assertNull(next.state.value.following)
    }

    @Test
    fun aRecordingThatWasFollowedBackIsStillFollowedAfterACrash() {
        installTestPack(app.filesDir, "Leadville")
        showCockpit(PermissionPrompt(grant = true))
        waitForText("Search Leadville…")
        compose.onNodeWithContentDescription("Record track").performClick()
        for (step in 0..10) arriveAt(39.25 + step / 1_000.0)
        waitForText("Follow back")
        compose.onNodeWithText("Follow back").performClick()
        waitForText("To the start · Your recording")
        arriveAt(39.259)

        val session = TrackSession(app, TrackRecorder(File(app.filesDir, "tracks")))
        val next = TalusViewModel(app, session)
        waitUntil { next.state.value.following != null }
        val recovered = next.state.value.recoveredTracks.single().track
        assertEquals(12, recovered.pointCount)
        assertEquals(recovered.id, next.state.value.following?.trackId)
        assertEquals(11, next.state.value.following!!.line.segments.single().size)
        assertEquals(true, next.state.value.following?.reversed)
    }

    @Test
    fun deletingTheFollowedTrackStopsFollowing() {
        installTestPack(app.filesDir, "Leadville")
        val saved = saveLine()
        showCockpit(PermissionPrompt(grant = true))
        followFromTheList()
        compose.runOnUiThread { model.deleteSavedTrack(saved.id) }
        waitUntil { model.state.value.following == null && model.state.value.savedTracks.isEmpty() }
        compose.onNodeWithText("Stop following").assertDoesNotExist()
    }

    @Test
    fun aLineAndATargetWaypointReplaceEachOther() {
        installTestPack(app.filesDir, "Leadville")
        val track = saveLine()
        val camp = WaypointStore(File(app.filesDir, "waypoints")).add("Camp", 39.25, -106.29)
        showCockpit(PermissionPrompt(grant = true))
        waitUntil { model.state.value.savedTracks.isNotEmpty() && model.state.value.waypoints.isNotEmpty() }
        compose.runOnUiThread { model.toggleActiveWaypoint(camp) }
        compose.runOnUiThread { model.followTrack(track) }
        waitUntil { model.state.value.following != null }
        assertNull(model.state.value.activeWaypoint)

        compose.runOnUiThread { model.addWaypoint("Gate", 39.26, -106.29, WaypointCategory.OTHER, "") }
        waitUntil { model.state.value.waypoints.size == 2 }
        assertNull(model.state.value.activeWaypoint)
        assertTrue(model.state.value.following != null)

        compose.runOnUiThread { model.toggleActiveWaypoint(camp) }
        waitUntil { model.state.value.following == null }
        assertEquals("Camp", model.state.value.activeWaypoint?.name)
    }

    private fun shareGpx(xml: String): String {
        val uri = "content://dev.talus.test/trip.gpx"
        shadowOf(app.contentResolver).registerInputStreamSupplier(Uri.parse(uri)) { xml.byteInputStream() }
        return uri
    }

    @Test
    fun aRecordingThatNeverGotAFixCanBeStopped() {
        installTestPack(app.filesDir, "Leadville")
        showCockpit(PermissionPrompt(grant = true))
        waitForText("Search Leadville…")
        compose.onNodeWithContentDescription("Record track").performClick()
        waitForText("REC · Waiting for GPS")
        compose.onNodeWithContentDescription("Stop & save GPX").performClick()
        waitForText("No GPS points arrived")
        compose.onNodeWithContentDescription("Record track").assertIsDisplayed()
    }

    @Test
    fun theRecordingServiceGoesForegroundOnlyWhileRecording() {
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION)
        val idle = Robolectric.buildService(TrackRecordingService::class.java).create().startCommand(0, 1)
        assertNull(shadowOf(idle.get()).lastForegroundNotification)
        assertTrue(shadowOf(idle.get()).isStoppedBySelf)

        app.trackSession.start("Trail")
        val recording = Robolectric.buildService(TrackRecordingService::class.java).create().startCommand(0, 1)
        val notification = shadowOf(recording.get()).lastForegroundNotification
        assertEquals("Recording track", notification.extras.getString("android.title"))
        assertFalse(app.trackSession.recording.value.backgroundBlocked)
    }

    @Test
    fun panningTheMapStopsFollowingGps() {
        installTestPack(app.filesDir, "Leadville")
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION)
        showCockpit()
        waitForText("Search Leadville…")
        compose.onNodeWithContentDescription("Follow GPS").performClick()
        waitForText("Waiting for a GPS fix…")
        compose.onNodeWithContentDescription("Following GPS").assertIsDisplayed()
        compose.runOnUiThread { map!!.onUserPan() }
        waitUntil { !model.state.value.followGps }
        compose.onNodeWithContentDescription("Follow GPS").assertIsDisplayed()
    }

    @Test
    fun aMapThatFailsToDrawCanBeRetried() {
        installTestPack(app.filesDir, "Leadville")
        showCockpit()
        waitForText("Search Leadville…")
        compose.runOnUiThread { map!!.onLoadFailed() }
        waitForText("The offline map couldn't be drawn.")
        val firstAttempt = mapAttempt
        compose.onNodeWithText("Retry").performClick()
        compose.waitForIdle()
        assertEquals(firstAttempt + 1, mapAttempt)
        compose.onNodeWithText("The offline map couldn't be drawn.").assertDoesNotExist()
    }

    @Test
    fun aRigLinkOpenedColdShowsTheRigTabOnceThePackLoads() {
        installTestPack(app.filesDir, "Leadville")
        showCockpit(manifestOverride = "http://talus.local:8090")
        waitForText("Connect to Talus rig")
        compose.onNodeWithText("http://talus.local:8090").assertExists()
        assertEquals("Leadville", model.state.value.pack?.manifest?.title)
    }
}
