package dev.talus.mobile

import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.maplibre.android.MapLibre

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AppleFieldDrawerSheet(
    palette: ApplePalette,
    onDismiss: () -> Unit,
    content: @Composable () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = palette.sheetCanvas,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
    ) {
        content()
    }
}

@Composable
internal fun AppleFieldDrawerContent(
    currentTab: DrawerTab,
    onSelectTab: (DrawerTab) -> Unit,
    palette: ApplePalette,
    packs: List<InstalledPack>,
    activePackId: String?,
    busyPackId: String?,
    packChangesEnabled: Boolean,
    onActivatePack: (String) -> Unit,
    onDeletePack: (String) -> Unit,
    waypoints: List<Waypoint>,
    activeWaypointId: String?,
    gpsFix: GpsFix?,
    onDropPinAtCenter: () -> Unit,
    onToggleTargetWaypoint: (Waypoint) -> Unit,
    onDeleteWaypoint: (String) -> Unit,
    onExportAndShareWaypoints: () -> Unit,
    savedTracks: List<SavedTrack>,
    loadingTracks: Boolean,
    displayedTrackId: String?,
    isRecording: Boolean,
    activePointCount: Int,
    activeDistanceMeters: Double,
    onImportGpx: () -> Unit,
    onStartRecording: () -> Unit,
    onStopRecording: () -> Unit,
    followedTrackId: String?,
    onFollowTrack: (SavedTrack) -> Unit,
    onStopFollowing: () -> Unit,
    onToggleTrackDisplay: (SavedTrack) -> Unit,
    onShareTrack: (SavedTrack) -> Unit,
    onDeleteTrack: (String) -> Unit,
    address: String,
    onAddressChange: (String) -> Unit,
    onPasteClipboardLink: () -> Unit,
    loading: Boolean,
    cancelling: Boolean,
    downloadFailed: Boolean,
    inspecting: Boolean,
    progress: TransferProgress?,
    preview: RemotePackPreview?,
    error: String?,
    errorAction: ErrorAction?,
    onErrorAction: (ErrorAction) -> Unit,
    onDismissError: () -> Unit,
    onCancelDownload: () -> Unit,
    onInspect: () -> Unit,
    onDownload: () -> Unit,
    onDownloadRigPack: (RemoteRigPack) -> Unit,
) {
    var pendingDelete by rememberSaveable { mutableStateOf<String?>(null) }
    var waypointQuery by rememberSaveable { mutableStateOf("") }
    var waypointCategoryName by rememberSaveable { mutableStateOf<String?>(null) }
    var trackQuery by rememberSaveable { mutableStateOf("") }
    val waypointCategory = remember(waypointCategoryName) {
        waypointCategoryName?.let { name -> WaypointCategory.entries.firstOrNull { it.name == name } }
    }
    PendingDeleteDialog(
        pendingDelete = pendingDelete,
        packs = packs,
        activePackId = activePackId,
        waypoints = waypoints,
        savedTracks = savedTracks,
        palette = palette,
        onDeletePack = onDeletePack,
        onDeleteWaypoint = onDeleteWaypoint,
        onDeleteTrack = onDeleteTrack,
        onClose = { pendingDelete = null },
    )

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(remember(currentTab) { ScrollState(0) })
            .padding(bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // Authentic iOS Segmented Control
        AppleSegmentedControl(
            options = DrawerTab.entries,
            selected = currentTab,
            palette = palette,
            labelFor = { tab ->
                when (tab) {
                    DrawerTab.PACKS -> "Packs (${packs.size})"
                    DrawerTab.WAYPOINTS -> "Pins (${waypoints.size})"
                    DrawerTab.TRACKS -> "Tracks (${savedTracks.size})"
                    DrawerTab.RIG_SYNC -> "Rig"
                }
            },
            onSelect = onSelectTab,
            modifier = Modifier.padding(horizontal = 16.dp),
        )

        // The Rig tab shows errors next to its own controls.
        if (error != null && currentTab != DrawerTab.RIG_SYNC) {
            MessageBanner(
                message = error,
                actionLabel = errorAction?.let { "Settings" },
                palette = palette,
                onAction = { errorAction?.let(onErrorAction) },
                onDismiss = onDismissError,
                modifier = Modifier.padding(horizontal = 16.dp),
            )
        }

        when (currentTab) {
            DrawerTab.PACKS -> {
                val totalDisk = remember(packs) { packs.sumOf { it.diskBytes } }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "Installed trip packs (${packs.size}) · ${formatBytes(totalDisk)}",
                        style = TextStyle(
                            color = palette.secondaryLabel,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            fontFeatureSettings = "tnum",
                        ),
                    )
                    Text(
                        text = "Add Pack",
                        color = palette.blue,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.clickable(role = Role.Button) {
                            onSelectTab(DrawerTab.RIG_SYNC)
                        },
                    )
                }

                // iOS Inset Grouped Card
                Column(
                    modifier = Modifier
                        .padding(horizontal = 16.dp)
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(palette.groupedCard),
                ) {
                    if (packs.isEmpty()) {
                        Text(
                            text = "No trip packs installed. Tap Add Pack to download one from your rig.",
                            color = palette.secondaryLabel,
                            fontSize = 14.sp,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 16.dp),
                        )
                    }
                    for ((index, item) in packs.withIndex()) {
                        if (index > 0) {
                            HorizontalDivider(
                                modifier = Modifier.padding(start = 16.dp),
                                thickness = 0.5.dp,
                                color = palette.separator,
                            )
                        }
                        val isActive = item.id == activePackId
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(if (isActive) palette.blueTint else Color.Transparent)
                                .padding(horizontal = 16.dp, vertical = 13.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(
                                modifier = Modifier.weight(1f),
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                Text(
                                    text = item.manifest.title + if (isActive) " · Active" else "",
                                    color = palette.label,
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    letterSpacing = (-0.2).sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = buildString {
                                        append(formatBytes(item.diskBytes))
                                        append(" · ${item.manifest.placeCount} places · ")
                                        append(if (item.verified) "Verified" else "Damaged")
                                    },
                                    style = TextStyle(
                                        color = palette.secondaryLabel,
                                        fontSize = 12.sp,
                                        fontFeatureSettings = "tnum",
                                    ),
                                )
                                // The map hides MapLibre's own credit, so the data licence is met here.
                                if (item.manifest.displayAttribution.isNotBlank()) {
                                    Text(
                                        text = item.manifest.displayAttribution,
                                        color = palette.secondaryLabel,
                                        fontSize = 11.sp,
                                    )
                                }
                            }

                            Row(
                                horizontalArrangement = Arrangement.spacedBy(14.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.padding(start = 12.dp),
                            ) {
                                if (item.id == busyPackId) {
                                    Text(text = "Working…", color = palette.secondaryLabel, fontSize = 14.sp)
                                } else {
                                    if (!item.verified) {
                                        // Downloading the same pack replaces only its damaged files.
                                        Text(
                                            text = "Download again",
                                            color = palette.blue,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier
                                                .clickable(enabled = packChangesEnabled, role = Role.Button) {
                                                    onSelectTab(DrawerTab.RIG_SYNC)
                                                }
                                                .padding(vertical = 4.dp)
                                                .semantics { contentDescription = "Download ${item.manifest.title} again" },
                                        )
                                    } else if (!isActive) {
                                        Text(
                                            text = "Switch",
                                            color = palette.blue,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier
                                                .clickable(enabled = packChangesEnabled, role = Role.Button) { onActivatePack(item.id) }
                                                .padding(vertical = 4.dp)
                                                .semantics { contentDescription = "Switch to ${item.manifest.title}" },
                                        )
                                    }
                                    Text(
                                        text = "Delete",
                                        color = palette.red,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier
                                            .clickable(enabled = packChangesEnabled, role = Role.Button) {
                                                pendingDelete = DELETE_PACK + item.id
                                            }
                                            .padding(vertical = 4.dp)
                                            .semantics { contentDescription = "Delete ${item.manifest.title}" },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            DrawerTab.WAYPOINTS -> {
                val hasWaypointFilter = waypointQuery.isNotBlank() || waypointCategory != null
                val filteredWaypoints = remember(waypoints, waypointQuery, waypointCategory) {
                    filterWaypoints(waypoints, waypointQuery, waypointCategory)
                }
                val categoryCounts = remember(waypoints) { countWaypointsByCategory(waypoints) }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (hasWaypointFilter) {
                            "Offline waypoints (${filteredWaypoints.size}/${waypoints.size})"
                        } else {
                            "Offline waypoints (${waypoints.size})"
                        },
                        style = TextStyle(
                            color = palette.secondaryLabel,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            fontFeatureSettings = "tnum",
                        ),
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "New Pin",
                            color = palette.blue,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.clickable(role = Role.Button, onClick = onDropPinAtCenter),
                        )
                        if (waypoints.isNotEmpty()) {
                            Text(
                                text = "Share GPX",
                                color = palette.blue,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .clickable(role = Role.Button, onClick = onExportAndShareWaypoints)
                                    .semantics { contentDescription = "Export and share waypoints GPX" },
                            )
                        }
                    }
                }

                if (waypoints.size > 1 || hasWaypointFilter) {
                    DrawerFilterInput(
                        value = waypointQuery,
                        onValueChange = { waypointQuery = it },
                        placeholder = "Filter pins by name or note…",
                        accessibilityDescription = "Filter saved waypoints",
                        palette = palette,
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .padding(horizontal = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        val allSelected = waypointCategory == null
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(if (allSelected) palette.blueTint else palette.groupedCard)
                                .border(
                                    width = 0.75.dp,
                                    color = if (allSelected) palette.blue else palette.glassBorder,
                                    shape = RoundedCornerShape(999.dp),
                                )
                                .selectable(selected = allSelected, role = Role.RadioButton) {
                                    waypointCategoryName = null
                                }
                                .padding(horizontal = 11.dp, vertical = 6.dp),
                        ) {
                            Text(
                                text = "All (${waypoints.size})",
                                style = TextStyle(
                                    color = if (allSelected) palette.blue else palette.label,
                                    fontSize = 12.sp,
                                    fontWeight = if (allSelected) FontWeight.SemiBold else FontWeight.Medium,
                                    fontFeatureSettings = "tnum",
                                ),
                            )
                        }
                        for (option in WaypointCategory.entries) {
                            val count = categoryCounts[option] ?: 0
                            if (count == 0 && option != waypointCategory) continue
                            val selected = option == waypointCategory
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(if (selected) palette.blueTint else palette.groupedCard)
                                    .border(
                                        width = 0.75.dp,
                                        color = if (selected) palette.blue else palette.glassBorder,
                                        shape = RoundedCornerShape(999.dp),
                                    )
                                    .selectable(selected = selected, role = Role.RadioButton) {
                                        waypointCategoryName = if (selected) null else option.name
                                    }
                                    .padding(horizontal = 11.dp, vertical = 6.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(7.dp)
                                        .clip(CircleShape)
                                        .background(categoryColor(option)),
                                )
                                Text(
                                    text = "${option.label} ($count)",
                                    style = TextStyle(
                                        color = if (selected) palette.blue else palette.label,
                                        fontSize = 12.sp,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                        fontFeatureSettings = "tnum",
                                    ),
                                )
                            }
                        }
                    }
                }

                LazyColumn(
                    modifier = Modifier
                        .padding(horizontal = 16.dp)
                        .fillMaxWidth()
                        .heightIn(max = 300.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(palette.groupedCard),
                ) {
                    if (waypoints.isEmpty()) {
                        item {
                            Text(
                                text = "Long-press anywhere on the map or tap + Pin in search results to save an offline waypoint.",
                                color = palette.secondaryLabel,
                                fontSize = 14.sp,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 16.dp),
                            )
                        }
                    } else if (filteredWaypoints.isEmpty()) {
                        item {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "No waypoints match your filter.",
                                    color = palette.secondaryLabel,
                                    fontSize = 14.sp,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = "Clear filter",
                                    color = palette.blue,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier
                                        .clickable(role = Role.Button) {
                                            waypointQuery = ""
                                            waypointCategoryName = null
                                        }
                                        .padding(start = 12.dp, top = 4.dp, bottom = 4.dp),
                                )
                            }
                        }
                    } else {
                        itemsIndexed(
                            items = filteredWaypoints,
                            key = { _, wp -> wp.id },
                        ) { index, wp ->
                            if (index > 0) {
                                HorizontalDivider(
                                    modifier = Modifier.padding(start = 16.dp),
                                    thickness = 0.5.dp,
                                    color = palette.separator,
                                )
                            }
                            val isTarget = wp.id == activeWaypointId
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(if (isTarget) palette.blueTint else Color.Transparent)
                                    .padding(horizontal = 16.dp, vertical = 12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(2.dp),
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .size(8.dp)
                                                .clip(CircleShape)
                                                .background(categoryColor(wp.category)),
                                        )
                                        Text(
                                            text = wp.name,
                                            color = palette.label,
                                            fontSize = 15.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            letterSpacing = (-0.2).sp,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    val detail = remember(gpsFix, wp.latitude, wp.longitude, wp.category) {
                                        if (gpsFix != null) {
                                            "${wp.category.label} · ${navigationReadout(gpsFix, wp).summary}"
                                        } else {
                                            "${wp.category.label} · ${formatCoordinate(wp.latitude, wp.longitude)}"
                                        }
                                    }
                                    Text(
                                        text = detail,
                                        style = TextStyle(
                                            color = palette.secondaryLabel,
                                            fontSize = 12.sp,
                                            fontFeatureSettings = "tnum",
                                        ),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    if (wp.note.isNotBlank()) {
                                        Text(
                                            text = wp.note,
                                            color = palette.secondaryLabel,
                                            fontSize = 12.sp,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }

                                Row(
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier.padding(start = 10.dp),
                                ) {
                                    Text(
                                        text = if (isTarget) "Active" else "Target",
                                        color = palette.blue,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { onToggleTargetWaypoint(wp) }
                                            .padding(vertical = 4.dp)
                                            .semantics { contentDescription = "${if (isTarget) "Stop navigating to" else "Navigate to"} ${wp.name}" },
                                    )
                                    Text(
                                        text = "Delete",
                                        color = palette.red,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { pendingDelete = DELETE_WAYPOINT + wp.id }
                                            .padding(vertical = 4.dp)
                                            .semantics { contentDescription = "Delete waypoint ${wp.name}" },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            DrawerTab.TRACKS -> {
                val hasTrackFilter = trackQuery.isNotBlank()
                val filteredTracks = remember(savedTracks, trackQuery) {
                    filterSavedTracks(savedTracks, trackQuery)
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (isRecording) {
                            "Recording · $activePointCount pts · ${formatDistance(activeDistanceMeters)}"
                        } else if (hasTrackFilter) {
                            "Saved GPX 1.1 trails (${filteredTracks.size}/${savedTracks.size})"
                        } else {
                            "Saved GPX 1.1 trails"
                        },
                        style = TextStyle(
                            color = if (isRecording) palette.red else palette.secondaryLabel,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            fontFeatureSettings = "tnum",
                        ),
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        text = "Import GPX",
                        color = palette.blue,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .clickable(role = Role.Button, onClick = onImportGpx)
                            .padding(end = 16.dp),
                    )
                    if (!isRecording) {
                        Text(
                            text = "New Track",
                            color = palette.blue,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.clickable(role = Role.Button, onClick = onStartRecording),
                        )
                    } else {
                        Text(
                            text = "Stop & save GPX",
                            color = palette.red,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.clickable(role = Role.Button, onClick = onStopRecording),
                        )
                    }
                }

                if (savedTracks.size > 1 || hasTrackFilter) {
                    DrawerFilterInput(
                        value = trackQuery,
                        onValueChange = { trackQuery = it },
                        placeholder = "Filter saved tracks…",
                        accessibilityDescription = "Filter saved tracks",
                        palette = palette,
                    )
                }

                LazyColumn(
                    modifier = Modifier
                        .padding(horizontal = 16.dp)
                        .fillMaxWidth()
                        .heightIn(max = 360.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(palette.groupedCard),
                ) {
                    if (savedTracks.isEmpty()) {
                        item {
                            Text(
                                text = if (loadingTracks) "Reading saved tracks…" else "No saved GPX tracks yet.",
                                color = palette.secondaryLabel,
                                fontSize = 14.sp,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 16.dp),
                            )
                        }
                    } else if (filteredTracks.isEmpty()) {
                        item {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "No tracks match \"${trackQuery.trim()}\".",
                                    color = palette.secondaryLabel,
                                    fontSize = 14.sp,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = "Clear filter",
                                    color = palette.blue,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier
                                        .clickable(role = Role.Button) { trackQuery = "" }
                                        .padding(start = 12.dp, top = 4.dp, bottom = 4.dp),
                                )
                            }
                        }
                    } else {
                        itemsIndexed(
                            items = filteredTracks,
                            key = { _, track -> track.id },
                        ) { index, track ->
                            if (index > 0) {
                                HorizontalDivider(
                                    modifier = Modifier.padding(start = 16.dp),
                                    thickness = 0.5.dp,
                                    color = palette.separator,
                                )
                            }
                            val isShown = track.id == displayedTrackId
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(if (isShown) palette.blueTint else Color.Transparent)
                                    .padding(horizontal = 16.dp, vertical = 10.dp),
                            ) {
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = track.name,
                                        color = palette.label,
                                        fontSize = 15.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        letterSpacing = (-0.2).sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = track.problem
                                            ?: "${track.pointCount} pts · ${formatDistance(track.distanceMeters)}",
                                        style = TextStyle(
                                            color = palette.secondaryLabel,
                                            fontSize = 12.sp,
                                            fontFeatureSettings = "tnum",
                                        ),
                                    )
                                }
                                FlowRow(horizontalArrangement = Arrangement.spacedBy(24.dp)) {
                                    val isFollowed = track.id == followedTrackId
                                    if (track.problem == null) Text(
                                        text = if (isFollowed) "Stop following" else "Follow",
                                        color = palette.blue,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { if (isFollowed) onStopFollowing() else onFollowTrack(track) }
                                            .padding(vertical = 14.dp)
                                            .semantics { contentDescription = "${if (isFollowed) "Stop following" else "Follow"} track ${track.name}" },
                                    )
                                    if (track.problem == null) Text(
                                        text = if (isShown) "Showing" else "Show",
                                        color = palette.blue,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { onToggleTrackDisplay(track) }
                                            .padding(vertical = 14.dp)
                                            .semantics { contentDescription = "${if (isShown) "Hide" else "Show"} track ${track.name}" },
                                    )
                                    Text(
                                        text = "Share",
                                        color = palette.blue,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { onShareTrack(track) }
                                            .padding(vertical = 14.dp)
                                            .semantics { contentDescription = "Share GPX track ${track.name}" },
                                    )
                                    Text(
                                        text = "Delete",
                                        color = palette.red,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier
                                            .clickable(role = Role.Button) { pendingDelete = DELETE_TRACK + track.id }
                                            .padding(vertical = 14.dp)
                                            .semantics { contentDescription = "Delete track ${track.name}" },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            DrawerTab.RIG_SYNC -> {
                RigTransferInsetContent(
                    address = address,
                    onAddressChange = onAddressChange,
                    onPasteClipboardLink = onPasteClipboardLink,
                    loading = loading,
                    cancelling = cancelling,
                    downloadFailed = downloadFailed,
                    inspecting = inspecting,
                    progress = progress,
                    preview = preview,
                    error = error,
                    palette = palette,
                    insideGroupedSheet = true,
                    onInspect = onInspect,
                    onCancelDownload = onCancelDownload,
                    onDownload = onDownload,
                    onDownloadRigPack = onDownloadRigPack,
                )
            }
        }
    }
}

private const val DELETE_PACK = "pack:"
private const val DELETE_WAYPOINT = "waypoint:"
private const val DELETE_TRACK = "track:"

@Composable
private fun DrawerFilterInput(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    accessibilityDescription: String,
    palette: ApplePalette,
) {
    Row(
        modifier = Modifier
            .padding(horizontal = 16.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(palette.groupedCard)
            .padding(horizontal = 12.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(modifier = Modifier.weight(1f)) {
            if (value.isEmpty()) {
                Text(
                    text = placeholder,
                    color = palette.secondaryLabel,
                    fontSize = 14.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            BasicTextField(
                value = value,
                onValueChange = { onValueChange(it.take(80)) },
                singleLine = true,
                textStyle = TextStyle(color = palette.label, fontSize = 14.sp),
                cursorBrush = SolidColor(palette.blue),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                modifier = Modifier
                    .fillMaxWidth()
                    .semantics { contentDescription = accessibilityDescription },
            )
        }
        if (value.isNotEmpty()) {
            Text(
                text = "Clear",
                color = palette.blue,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier
                    .clickable(role = Role.Button) { onValueChange("") }
                    .padding(vertical = 2.dp),
            )
        }
    }
}

@Composable
private fun PendingDeleteDialog(
    pendingDelete: String?,
    packs: List<InstalledPack>,
    activePackId: String?,
    waypoints: List<Waypoint>,
    savedTracks: List<SavedTrack>,
    palette: ApplePalette,
    onDeletePack: (String) -> Unit,
    onDeleteWaypoint: (String) -> Unit,
    onDeleteTrack: (String) -> Unit,
    onClose: () -> Unit,
) {
    if (pendingDelete == null) return
    val id = pendingDelete.substringAfter(':')
    val pack = packs.firstOrNull { pendingDelete == DELETE_PACK + it.id }
    val waypoint = waypoints.firstOrNull { pendingDelete == DELETE_WAYPOINT + it.id }
    val track = savedTracks.firstOrNull { pendingDelete == DELETE_TRACK + it.id }
    when {
        pack != null -> ConfirmDeleteDialog(
            title = "Delete ${pack.manifest.title}?",
            message = buildString {
                append("This removes ${formatBytes(pack.diskBytes)} of offline maps. ")
                if (pack.id == activePackId) append("It is the map you are using now. ")
                append("You need the rig to download it again.")
            },
            palette = palette,
            onConfirm = {
                onClose()
                onDeletePack(id)
            },
            onDismiss = onClose,
        )
        waypoint != null -> ConfirmDeleteDialog(
            title = "Delete ${waypoint.name}?",
            message = "This waypoint and its note can't be recovered.",
            palette = palette,
            onConfirm = {
                onClose()
                onDeleteWaypoint(id)
            },
            onDismiss = onClose,
        )
        track != null -> ConfirmDeleteDialog(
            title = "Delete ${track.name}?",
            message = (if (track.problem == null) "This ${formatDistance(track.distanceMeters)} track" else "This file") +
                " can't be recovered. Share it first to keep a copy.",
            palette = palette,
            onConfirm = {
                onClose()
                onDeleteTrack(id)
            },
            onDismiss = onClose,
        )
    }
}

@Suppress("DEPRECATION")
@Composable
internal fun RigTransferInsetContent(
    address: String,
    onAddressChange: (String) -> Unit,
    onPasteClipboardLink: () -> Unit,
    loading: Boolean,
    cancelling: Boolean,
    downloadFailed: Boolean,
    inspecting: Boolean,
    progress: TransferProgress?,
    preview: RemotePackPreview?,
    error: String?,
    palette: ApplePalette,
    insideGroupedSheet: Boolean,
    onInspect: () -> Unit,
    onDownload: () -> Unit,
    onCancelDownload: () -> Unit,
    onDownloadRigPack: (RemoteRigPack) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "Connect to Talus rig",
                color = palette.label,
                fontSize = 17.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = (-0.3).sp,
            )
            Text(
                text = "Paste QR / Link",
                color = palette.blue,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier
                    .clickable(enabled = !loading, role = Role.Button, onClick = onPasteClipboardLink)
                    .semantics { contentDescription = "Paste Talus rig URL or QR payload from clipboard" },
            )
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(if (insideGroupedSheet) palette.groupedCard else palette.secondaryFill)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.secondaryFill)
                    .padding(horizontal = 12.dp, vertical = 11.dp),
            ) {
                if (address.isEmpty()) {
                    Text(
                        text = "talus.local:8090",
                        color = palette.secondaryLabel,
                        fontSize = 14.sp,
                    )
                }
                BasicTextField(
                    value = address,
                    onValueChange = onAddressChange,
                    singleLine = true,
                    textStyle = TextStyle(
                        color = palette.label,
                        fontSize = 14.sp,
                    ),
                    cursorBrush = SolidColor(palette.blue),
                    keyboardOptions = KeyboardOptions(
                        keyboardType = KeyboardType.Uri,
                        imeAction = ImeAction.Done,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics { contentDescription = "Trip pack manifest or rig URL" },
                )
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                    onClick = onInspect,
                    enabled = address.isNotBlank() && !loading && !inspecting,
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = palette.secondaryFill,
                        contentColor = palette.blue,
                    ),
                    elevation = ButtonDefaults.buttonElevation(0.dp, 0.dp, 0.dp),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
                ) {
                    Text(
                        text = if (inspecting) "Inspecting…" else "Inspect pack",
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                Button(
                    onClick = onDownload,
                    enabled = address.isNotBlank() && !loading,
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = palette.blue,
                        contentColor = Color.White,
                    ),
                    elevation = ButtonDefaults.buttonElevation(0.dp, 0.dp, 0.dp),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                ) {
                    Text(
                        text = if (downloadFailed) "Retry download" else "Download trip pack",
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            error?.let { msg ->
                Text(
                    text = msg,
                    color = palette.red,
                    fontSize = 13.sp,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }

            if (loading) {
                if (progress == null || progress.total <= 0L) {
                    LinearProgressIndicator(
                        color = palette.blue,
                        trackColor = palette.secondaryFill,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        text = "Staging offline pack transfer…",
                        color = palette.secondaryLabel,
                        fontSize = 12.sp,
                    )
                } else {
                    LinearProgressIndicator(
                        progress = { (progress.bytes.toDouble() / progress.total).toFloat().coerceIn(0f, 1f) },
                        color = palette.blue,
                        trackColor = palette.secondaryFill,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        text = if (progress.bytes >= progress.total) {
                            "Checking the downloaded pack…"
                        } else {
                            "Staging ${progress.currentAsset} · ${formatBytes(progress.bytes)} / ${formatBytes(progress.total)}"
                        },
                        style = TextStyle(
                            color = palette.secondaryLabel,
                            fontSize = 12.sp,
                            fontFeatureSettings = "tnum",
                        ),
                    )
                }
                Text(
                    text = if (cancelling) "Stopping…" else "Stop download",
                    color = if (cancelling) palette.secondaryLabel else palette.red,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.clickable(
                        enabled = !cancelling,
                        role = Role.Button,
                        onClick = onCancelDownload,
                    ),
                )
            }
        }

        preview?.let { info ->
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(if (insideGroupedSheet) palette.groupedCard else palette.secondaryFill)
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                val m = info.manifest
                val healthText = when (info.rigReady) {
                    true -> " · Rig healthy"
                    false -> " · Rig degraded"
                    null -> ""
                }
                Text(
                    text = "Rig manifest preview$healthText — ${m.title}",
                    color = palette.label,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = "${formatBytes(m.totalBytes)} · ${m.placeCount} places · ${m.bounds.formatSummary()}",
                    style = TextStyle(
                        color = palette.secondaryLabel,
                        fontSize = 12.sp,
                        fontFeatureSettings = "tnum",
                    ),
                )

                if (info.availableRigPacks.isNotEmpty()) {
                    HorizontalDivider(
                        modifier = Modifier.padding(vertical = 4.dp),
                        thickness = 0.5.dp,
                        color = palette.separator,
                    )
                    Text(
                        text = "Rig multi-pack catalog (${info.availableRigPacks.size})",
                        style = TextStyle(
                            color = palette.label,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            fontFeatureSettings = "tnum",
                        ),
                    )
                    for (rigPack in info.availableRigPacks) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 5.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "${rigPack.name} · ${formatBytes(rigPack.bytes)} · ${rigPack.placeCount} places",
                                style = TextStyle(
                                    color = palette.secondaryLabel,
                                    fontSize = 12.sp,
                                    fontFeatureSettings = "tnum",
                                ),
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                text = "Install",
                                color = palette.blue,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .padding(start = 12.dp)
                                    .clickable(enabled = !loading, role = Role.Button) {
                                        onDownloadRigPack(rigPack)
                                    }
                                    .semantics { contentDescription = "Install ${rigPack.name}" },
                            )
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AppleLayersSheet(
    settings: MapLayerSettings,
    availableOverlays: List<LocalOverlayLayer>,
    palette: ApplePalette,
    onDismiss: () -> Unit,
    onSelectTheme: (MapTheme) -> Unit,
    onToggleBasemap: () -> Unit,
    onToggleGpsAndTracks: () -> Unit,
    onToggleOverlay: (OverlayRole) -> Unit,
) {
    val installedByRole = remember(availableOverlays) { availableOverlays.associateBy { it.role } }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = palette.sheetCanvas,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(
                text = "Map layers & cockpit theme",
                color = palette.label,
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = (-0.35).sp,
                modifier = Modifier.padding(horizontal = 4.dp),
            )

            AppleSegmentedControl(
                options = MapTheme.entries,
                selected = settings.theme,
                palette = palette,
                labelFor = { it.label },
                onSelect = onSelectTheme,
            )

            // Primary Map Layers Inset Grouped Card
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(palette.groupedCard),
            ) {
                AppleInsetSwitchRow(
                    title = "Apple Maps Topo basemap",
                    subtitle = "Landcover · Water · Roads · Buildings · POIs",
                    checked = settings.showBasemap,
                    enabled = true,
                    palette = palette,
                    onToggle = onToggleBasemap,
                )
                HorizontalDivider(
                    modifier = Modifier.padding(start = 16.dp),
                    thickness = 0.5.dp,
                    color = palette.separator,
                )
                AppleInsetSwitchRow(
                    title = "GPS location & GPX trails",
                    subtitle = "Live blue location puck and breadcrumb polylines",
                    checked = settings.showGpsAndTracks,
                    enabled = true,
                    palette = palette,
                    onToggle = onToggleGpsAndTracks,
                )
            }

            Text(
                text = "Regional overlays",
                color = palette.secondaryLabel,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier.padding(horizontal = 4.dp),
            )

            // Optional Regional Overlays Inset Grouped Card
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(palette.groupedCard),
            ) {
                for ((index, role) in OverlayRole.entries.withIndex()) {
                    if (index > 0) {
                        HorizontalDivider(
                            modifier = Modifier.padding(start = 16.dp),
                            thickness = 0.5.dp,
                            color = palette.separator,
                        )
                    }
                    val localLayer = installedByRole[role]
                    val subtitle = if (localLayer != null) {
                        "${localLayer.file.name} · ${formatBytes(localLayer.file.length())}"
                    } else {
                        "Not bundled in active pack"
                    }
                    AppleInsetSwitchRow(
                        title = role.label,
                        subtitle = subtitle,
                        checked = localLayer != null && role in settings.enabledOverlays,
                        enabled = localLayer != null,
                        palette = palette,
                        onToggle = { onToggleOverlay(role) },
                    )
                }
            }
        }
    }
}

@Composable
private fun <T> AppleSegmentedControl(
    options: List<T>,
    selected: T,
    palette: ApplePalette,
    labelFor: (T) -> String,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(9.dp))
            .background(palette.secondaryFill)
            .padding(2.dp),
    ) {
        for (option in options) {
            val isActive = option == selected
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(7.dp))
                    .background(if (isActive) palette.segmentedActive else Color.Transparent)
                    .selectable(selected = isActive, role = Role.Tab) { onSelect(option) }
                    .padding(vertical = 7.dp),
            ) {
                Text(
                    text = labelFor(option),
                    style = TextStyle(
                        color = if (isActive) palette.label else palette.secondaryLabel,
                        fontSize = 13.sp,
                        fontWeight = if (isActive) FontWeight.SemiBold else FontWeight.Medium,
                        fontFeatureSettings = "tnum",
                    ),
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
internal fun AppleInsetSwitchRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    enabled: Boolean,
    palette: ApplePalette,
    onToggle: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            // One labelled switch for TalkBack, and the whole row is tappable.
            .toggleable(value = checked, enabled = enabled, role = Role.Switch) { onToggle() }
            .heightIn(min = 68.dp)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                color = if (enabled) palette.label else palette.secondaryLabel,
                fontSize = 15.sp,
                fontWeight = FontWeight.Medium,
                letterSpacing = (-0.2).sp,
            )
            Text(
                text = subtitle,
                color = palette.secondaryLabel,
                fontSize = 12.sp,
            )
        }
        Switch(
            checked = checked,
            onCheckedChange = null,
            enabled = enabled,
            colors = SwitchDefaults.colors(
                checkedThumbColor = Color.White,
                checkedTrackColor = palette.green,
                uncheckedThumbColor = Color.White,
                uncheckedTrackColor = palette.tertiaryFill,
                uncheckedBorderColor = Color.Transparent,
            ),
        )
    }
}

@Suppress("DEPRECATION")
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AppleWaypointComposerSheet(
    draft: WaypointDraft,
    palette: ApplePalette,
    saving: Boolean,
    error: String?,
    onDismiss: () -> Unit,
    onSave: (name: String, category: WaypointCategory, note: String) -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = palette.sheetCanvas,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
    ) {
        AppleWaypointComposerContent(
            draft = draft,
            palette = palette,
            saving = saving,
            error = error,
            onSave = onSave,
        )
    }
}

@Suppress("DEPRECATION")
@Composable
internal fun AppleWaypointComposerContent(
    draft: WaypointDraft,
    palette: ApplePalette,
    saving: Boolean,
    error: String?,
    onSave: (name: String, category: WaypointCategory, note: String) -> Unit,
) {
    var name by rememberSaveable(draft.latitude, draft.longitude, draft.suggestedName) {
        mutableStateOf(draft.suggestedName)
    }
    var category by rememberSaveable(draft.latitude, draft.longitude, draft.suggestedCategory) {
        mutableStateOf(draft.suggestedCategory)
    }
    var note by rememberSaveable(draft.latitude, draft.longitude) {
        mutableStateOf("")
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp)
            .padding(bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "Pin offline waypoint",
                color = palette.label,
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = (-0.35).sp,
            )
            Text(
                text = formatCoordinate(draft.latitude, draft.longitude),
                style = TextStyle(
                    color = palette.secondaryLabel,
                    fontSize = 12.sp,
                    fontFeatureSettings = "tnum",
                ),
            )
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            for (option in WaypointCategory.entries) {
                val selected = option == category
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(if (selected) palette.blueTint else palette.groupedCard)
                        .border(
                            width = 0.75.dp,
                            color = if (selected) palette.blue else palette.glassBorder,
                            shape = RoundedCornerShape(999.dp),
                        )
                        .selectable(selected = selected, role = Role.RadioButton) { category = option }
                        .padding(horizontal = 12.dp, vertical = 7.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(categoryColor(option)),
                    )
                    Text(
                        text = option.label,
                        color = if (selected) palette.blue else palette.label,
                        fontSize = 13.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                    )
                }
            }
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(palette.groupedCard)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.secondaryFill)
                    .padding(horizontal = 12.dp, vertical = 11.dp),
            ) {
                if (name.isEmpty()) {
                    Text(
                        text = "Waypoint name (optional — e.g. ${category.label} 1)",
                        color = palette.secondaryLabel,
                        fontSize = 14.sp,
                    )
                }
                BasicTextField(
                    value = name,
                    onValueChange = { name = it.take(MAX_WAYPOINT_NAME) },
                    singleLine = true,
                    textStyle = TextStyle(color = palette.label, fontSize = 14.sp),
                    cursorBrush = SolidColor(palette.blue),
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics { contentDescription = "Waypoint name" },
                )
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.secondaryFill)
                    .padding(horizontal = 12.dp, vertical = 11.dp),
            ) {
                if (note.isEmpty()) {
                    Text(
                        text = "Field note (water status, gate code, hazard…)",
                        color = palette.secondaryLabel,
                        fontSize = 14.sp,
                    )
                }
                BasicTextField(
                    value = note,
                    onValueChange = { note = it.take(MAX_WAYPOINT_NOTE) },
                    singleLine = false,
                    textStyle = TextStyle(color = palette.label, fontSize = 14.sp),
                    cursorBrush = SolidColor(palette.blue),
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics { contentDescription = "Waypoint note" },
                )
            }

            error?.let { message ->
                Text(
                    text = message,
                    color = palette.red,
                    fontSize = 13.sp,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }

            Button(
                onClick = { onSave(name, category, note) },
                enabled = !saving,
                shape = RoundedCornerShape(10.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = palette.blue,
                    contentColor = Color.White,
                ),
                elevation = ButtonDefaults.buttonElevation(0.dp, 0.dp, 0.dp),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 11.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = if (saving) "Saving…" else "Save Waypoint",
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
    }
}
