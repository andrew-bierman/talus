package dev.talus.mobile

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File

@RunWith(RobolectricTestRunner::class)
class CockpitContentTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val calls = mutableListOf<String>()
    private val packs = listOf(testPack("leadville", "Leadville"), testPack("moab", "Moab"))
    private val waypoint = Waypoint(id = "w1", name = "Spring", latitude = 39.2, longitude = -106.3)
    private val track = SavedTrack(
        id = "t1",
        name = "Pass Trail",
        file = File("t1.gpx"),
        pointCount = 1,
        distanceMeters = 1_500.0,
        createdAtIso = "",
    )

    private fun showDrawer(
        tab: DrawerTab,
        packs: List<InstalledPack> = this.packs,
        waypoints: List<Waypoint> = listOf(waypoint),
        tracks: List<SavedTrack> = listOf(track),
        busyPackId: String? = null,
        error: String? = null,
        recording: Boolean = false,
    ) = compose.setContent {
        AppleFieldDrawerContent(
            currentTab = tab,
            onSelectTab = { calls += "tab $it" },
            palette = AppleLightPalette,
            packs = packs,
            activePackId = "leadville",
            busyPackId = busyPackId,
            packChangesEnabled = busyPackId == null,
            onActivatePack = { calls += "activate $it" },
            onDeletePack = { calls += "delete pack $it" },
            waypoints = waypoints,
            activeWaypointId = null,
            gpsFix = null,
            onDropPinAtCenter = {},
            onToggleTargetWaypoint = {},
            onDeleteWaypoint = { calls += "delete waypoint $it" },
            onExportAndShareWaypoints = {},
            savedTracks = tracks,
            loadingTracks = false,
            displayedTrackId = null,
            isRecording = recording,
            activePointCount = 0,
            activeDistanceMeters = 0.0,
            onImportGpx = {},
            followedTrackId = null,
            onFollowTrack = {},
            onStopFollowing = {},
            onStartRecording = {},
            onStopRecording = { calls += "stop recording" },
            onToggleTrackDisplay = {},
            onShareTrack = {},
            onDeleteTrack = { calls += "delete track $it" },
            address = "",
            onAddressChange = {},
            onPasteClipboardLink = {},
            loading = false,
            cancelling = false,
            downloadFailed = false,
            inspecting = false,
            progress = null,
            preview = null,
            error = error,
            errorAction = null,
            onErrorAction = {},
            onDismissError = { calls += "dismiss" },
            onCancelDownload = {},
            onInspect = {},
            onDownload = {},
            onDownloadRigPack = {},
        )
    }

    private fun confirmsBeforeDeleting(description: String, title: String, expected: String) {
        compose.onNodeWithContentDescription(description).performClick()
        compose.onNodeWithText(title).assertIsDisplayed()
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithText(title).assertDoesNotExist()
        assertEquals(emptyList<String>(), calls)

        compose.onNodeWithContentDescription(description).performClick()
        compose.onNode(hasText("Delete") and SemanticsMatcher.keyNotDefined(SemanticsProperties.ContentDescription))
            .performClick()
        compose.onNodeWithText(title).assertDoesNotExist()
        assertEquals(listOf(expected), calls)
    }

    @Test
    fun deletingAPackNeedsConfirmation() {
        showDrawer(DrawerTab.PACKS)
        confirmsBeforeDeleting("Delete Moab", "Delete Moab?", "delete pack moab")
    }

    @Test
    fun deletingAWaypointNeedsConfirmation() {
        showDrawer(DrawerTab.WAYPOINTS)
        confirmsBeforeDeleting("Delete waypoint Spring", "Delete Spring?", "delete waypoint w1")
    }

    @Test
    fun deletingATrackNeedsConfirmation() {
        showDrawer(DrawerTab.TRACKS)
        confirmsBeforeDeleting("Delete track Pass Trail", "Delete Pass Trail?", "delete track t1")
    }

    @Test
    fun errorsAreVisibleInsideTheOpenDrawer() {
        showDrawer(DrawerTab.WAYPOINTS, error = "Couldn't export the waypoints. Try again.")
        compose.onNodeWithText("Couldn't export the waypoints. Try again.").assertIsDisplayed()
        compose.onNodeWithText("Dismiss").performClick()
        assertEquals(listOf("dismiss"), calls)
    }

    @Test
    fun packsCreditTheirMapData() {
        showDrawer(DrawerTab.PACKS, packs = listOf(packs[0]))
        compose.onNodeWithText("© OpenStreetMap contributors").assertIsDisplayed()
    }

    @Test
    fun packRowsLockWhileOneIsChanging() {
        showDrawer(DrawerTab.PACKS, busyPackId = "moab")
        compose.onNodeWithText("Working…").assertIsDisplayed()
        compose.onNodeWithContentDescription("Switch to Moab").assertDoesNotExist()
        compose.onNodeWithContentDescription("Delete Leadville").assertIsNotEnabled()
    }

    @Test
    fun aDamagedPackOffersRepairInsteadOfSwitching() {
        showDrawer(DrawerTab.PACKS, packs = listOf(packs[0], packs[1].copy(verified = false)))
        compose.onNodeWithText("Damaged", substring = true).assertIsDisplayed()
        compose.onNodeWithContentDescription("Switch to Moab").assertDoesNotExist()
        compose.onNodeWithContentDescription("Delete Moab").assertIsEnabled()
        compose.onNodeWithContentDescription("Download Moab again").performClick()
        assertEquals(listOf("tab RIG_SYNC"), calls)
    }

    @Test
    fun emptyDrawerTabsSayWhatToDoNext() {
        showDrawer(DrawerTab.PACKS, packs = emptyList())
        compose.onNodeWithText("No trip packs installed.", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Add Pack").performClick()
        assertEquals(listOf("tab RIG_SYNC"), calls)
    }

    @Test
    fun theLastOfManyTracksCanBeReached() {
        showDrawer(DrawerTab.TRACKS, tracks = List(40) { track.copy(id = "t$it", name = "Trail $it") })
        compose.onNodeWithContentDescription("Delete track Trail 39").performScrollTo().performClick()
        compose.onNodeWithText("Delete Trail 39?").assertIsDisplayed()
    }

    @Test
    fun aRecordingWithoutPointsCanStillBeStopped() {
        showDrawer(DrawerTab.TRACKS, recording = true)
        compose.onNodeWithText("Stop & save GPX").assertIsEnabled().performClick()
        assertEquals(listOf("stop recording"), calls)
    }

    private fun showSearch(
        results: List<Place> = emptyList(),
        searching: Boolean = false,
        error: String? = null,
        inBounds: Boolean = false,
    ) = compose.setContent {
        AppleSearchDropdownCard(
            results = results,
            searching = searching,
            error = error,
            selected = null,
            filterInBounds = inBounds,
            palette = AppleLightPalette,
            onRetry = { calls += "retry" },
            onToggleBounds = {},
            onSelectPlace = { calls += "select ${it.category}" },
            onPinPlace = {},
            onClose = {},
        )
    }

    @Test
    fun repeatedPlacesDoNotCrashTheResultList() {
        val place = Place("Turquoise Lake", "lake", -106.37, 39.27)
        showSearch(results = listOf(place, place.copy(category = "reservoir")))
        compose.onNodeWithText("Matching places (2)").assertIsDisplayed()
        compose.onNodeWithText("reservoir").performClick()
        assertEquals(listOf("select reservoir"), calls)
    }

    @Test
    fun aFailedSearchOffersRetryInsteadOfClaimingNoMatches() {
        showSearch(error = "Search couldn't read this trip pack. Try again.")
        compose.onNodeWithText("No matching", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Retry").performClick()
        assertEquals(listOf("retry"), calls)
    }

    @Test
    fun aRunningSearchIsNotReportedAsEmpty() {
        showSearch(searching = true)
        compose.onNodeWithText("Searching…").assertIsDisplayed()
        compose.onNodeWithText("No matching", substring = true).assertDoesNotExist()
    }

    @Test
    fun aFailedSaveKeepsThePinFormOpenWithItsText() {
        var saving by mutableStateOf(false)
        var error by mutableStateOf<String?>(null)
        compose.setContent {
            AppleWaypointComposerContent(
                draft = WaypointDraft(39.2, -106.3),
                palette = AppleLightPalette,
                saving = saving,
                error = error,
                onSave = { name, category, note -> calls += "$name/$category/$note" },
            )
        }
        compose.onNodeWithContentDescription("Waypoint name").performTextInput("Gate")
        compose.onNodeWithContentDescription("Waypoint note").performTextInput("Code 4412")
        compose.onNodeWithText("Hazard").performScrollTo().performClick()
        compose.onNodeWithText("Hazard").assertIsSelected()
        compose.onNodeWithText("Save Waypoint").performClick()
        assertEquals(listOf("Gate/HAZARD/Code 4412"), calls)

        saving = true
        compose.onNodeWithText("Saving…").assertIsNotEnabled()
        saving = false
        error = "This device is out of storage."
        compose.onNodeWithText("This device is out of storage.").assertIsDisplayed()
        compose.onNodeWithText("Code 4412").assertExists()
        compose.onNodeWithText("Save Waypoint").assertIsEnabled()
    }

    @Test
    fun aWaypointNameTooLongForStorageIsTrimmedNotRejected() {
        compose.setContent {
            AppleWaypointComposerContent(
                draft = WaypointDraft(39.2, -106.3),
                palette = AppleLightPalette,
                saving = false,
                error = null,
                onSave = { name, _, _ -> calls += name },
            )
        }
        compose.onNodeWithContentDescription("Waypoint name").performTextInput("x".repeat(MAX_WAYPOINT_NAME + 20))
        compose.onNodeWithText("Save Waypoint").performClick()
        assertEquals(listOf("x".repeat(MAX_WAYPOINT_NAME)), calls)
    }

    @Test
    fun layerSwitchesAreOneLabelledControl() {
        compose.setContent {
            AppleInsetSwitchRow(
                title = "Topo contours",
                subtitle = "contours.pmtiles",
                checked = true,
                enabled = true,
                palette = AppleLightPalette,
                onToggle = { calls += "toggle" },
            )
        }
        val row = compose.onNode(
            hasText("Topo contours") and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Switch),
        )
        row.assertIsOn().performClick()
        assertEquals(listOf("toggle"), calls)
    }

    @Test
    fun screenReadersHearTheWaypointDistanceAndBearing() {
        compose.setContent {
            AppleBottomGrabberBar(
                pack = packs[0],
                packCount = 2,
                verified = false,
                isOffline = true,
                gpsFix = GpsFix(39.1, -106.3),
                followGps = false,
                selected = null,
                activeWaypoint = waypoint,
                waypointCount = 1,
                displayedTrack = null,
                savedTrackCount = 0,
                palette = AppleLightPalette,
                onExpandPacks = {},
                onExpandWaypoints = {},
                onExpandTracks = {},
                onExpandRigSync = {},
                onClearActiveWaypoint = {},
                onResetOverview = {},
            )
        }
        compose.onNodeWithContentDescription("Active waypoint Spring · 11.12 km (6.91 mi) · 000° N").assertExists()
        assertEquals(1, compose.onAllNodesWithContentDescription("Open trip packs").fetchSemanticsNodes().size)
    }
}
