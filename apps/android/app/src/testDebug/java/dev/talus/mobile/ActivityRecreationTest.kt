package dev.talus.mobile

import android.content.Intent
import android.net.Uri
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File

/** Destroys and recreates real activities, as a rotation does. */
@RunWith(RobolectricTestRunner::class)
class ActivityRecreationTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val app get() = RuntimeEnvironment.getApplication() as TalusApplication

    private fun waitUntil(condition: () -> Boolean) = compose.waitUntil(15_000) {
        shadowOf(Looper.getMainLooper()).idle()
        condition()
    }

    private fun waitForText(text: String) =
        waitUntil { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    @Test
    fun aHalfTypedPinSurvivesRotation() {
        installTestPack(app.filesDir, "Leadville")
        val model = TalusViewModel(app)
        lateinit var map: MapEvents
        fun ComponentActivity.showCockpit() = setContent {
            TalusCockpitScreen(
                manifestOverride = "",
                onConsumeManifestOverride = {},
                model = model,
                map = { _, _, _, events -> map = events },
            )
        }
        ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
            scenario.onActivity { it.showCockpit() }
            waitForText("Search Leadville…")
            compose.runOnUiThread { map.onLongPress(39.2, -106.3) }
            waitForText("Pin offline waypoint")
            compose.onNodeWithContentDescription("Waypoint name").performTextInput("Water tank")
            compose.waitForIdle()

            scenario.recreate()
            scenario.onActivity { it.showCockpit() }
            waitForText("Pin offline waypoint")
            compose.onNodeWithText("Water tank").assertExists()
        }
    }

    // Instrumenting MapLibre turns its native methods into no-ops, so MainActivity can start here.
    @Test
    @Config(instrumentedPackages = ["org.maplibre.android"])
    fun rotationNeitherSavesNorReopensAnImport() {
        val uri = Uri.parse("content://dev.talus.test/trip.gpx")
        shadowOf(app.contentResolver).registerInputStreamSupplier(uri) {
            """<gpx><trk><name>Once</name><trkseg><trkpt lat="39.25" lon="-106.29"/></trkseg></trk></gpx>""".byteInputStream()
        }
        val open = Intent(Intent.ACTION_VIEW, uri, app, MainActivity::class.java)
        ActivityScenario.launch<MainActivity>(open).use { scenario ->
            lateinit var model: TalusViewModel
            scenario.onActivity { model = ViewModelProvider(it)[TalusViewModel::class.java] }
            waitForText("Save import")
            assertNull(model.state.value.error)

            scenario.recreate()
            waitForText("Save import")
            val tracks = File(app.filesDir, "tracks")
            assertTrue(tracks.listFiles().orEmpty().none { it.name.endsWith(".gpx") })
            compose.onNodeWithText("Save import").performClick()
            waitUntil { model.state.value.gpxImport == null && !model.state.value.savingImport }

            scenario.recreate()
            compose.waitForIdle()
            shadowOf(Looper.getMainLooper()).idle()
            assertNull(model.state.value.gpxImport)
            assertFalse(model.state.value.readingGpx)
            assertEquals(1, tracks.listFiles().orEmpty().count { it.name.endsWith(".gpx") })
        }
    }

    @Test
    @Config(instrumentedPackages = ["org.maplibre.android"])
    fun aFileSharedToTalusIsReadButNotAgainFromRecents() {
        val uri = Uri.parse("content://dev.talus.test/shared.gpx")
        shadowOf(app.contentResolver).registerInputStreamSupplier(uri) {
            """<gpx><trk><name>Shared</name><trkseg><trkpt lat="39.25" lon="-106.29"/></trkseg></trk></gpx>""".byteInputStream()
        }
        val share = Intent(Intent.ACTION_SEND, null, app, MainActivity::class.java)
            .setType("application/gpx+xml")
            .putExtra(Intent.EXTRA_STREAM, uri)
        ActivityScenario.launch<MainActivity>(share).use { waitForText("Save import") }

        val again = Intent(share).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)
        ActivityScenario.launch<MainActivity>(again).use { scenario ->
            lateinit var model: TalusViewModel
            scenario.onActivity { model = ViewModelProvider(it)[TalusViewModel::class.java] }
            waitUntil { !model.state.value.loadingTracks }
            compose.waitForIdle()
            assertFalse(model.state.value.readingGpx)
            assertNull(model.state.value.gpxImport)
            assertNull(model.state.value.error)
        }
    }

    @Test
    @Config(instrumentedPackages = ["org.maplibre.android"])
    fun rotationDoesNotRepeatTheLaunchIntentsDownload() {
        val launch = Intent(app, MainActivity::class.java)
            .putExtra("manifest_url", "http://127.0.0.1:1/trip-pack/manifest.json")
            .putExtra("auto_download", true)
        ActivityScenario.launch<MainActivity>(launch).use { scenario ->
            lateinit var model: TalusViewModel
            scenario.onActivity { model = ViewModelProvider(it)[TalusViewModel::class.java] }
            waitUntil { model.state.value.failedDownloadAddress != null }
            compose.runOnUiThread { model.dismissError() }

            scenario.recreate()
            compose.waitForIdle()
            assertFalse(model.state.value.loading)
            assertNull(model.state.value.error)
            assertEquals("http://127.0.0.1:1/trip-pack/manifest.json", model.state.value.failedDownloadAddress)
        }
    }
}
