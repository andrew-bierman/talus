package dev.talus.mobile

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

@Composable
internal fun StartupCard(palette: ApplePalette, modifier: Modifier = Modifier) {
    Surface(
        color = palette.glassSurface,
        shape = RoundedCornerShape(20.dp),
        border = BorderStroke(0.5.dp, palette.glassBorder),
        shadowElevation = 12.dp,
        modifier = modifier
            .padding(horizontal = 16.dp)
            .fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                text = "Opening offline maps…",
                color = palette.label,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
            )
            LinearProgressIndicator(
                color = palette.blue,
                trackColor = palette.secondaryFill,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
internal fun MessageBanner(
    message: String,
    palette: ApplePalette,
    modifier: Modifier = Modifier,
    actionLabel: String? = null,
    isError: Boolean = true,
    onAction: () -> Unit = {},
    onDismiss: (() -> Unit)? = null,
) {
    Surface(
        color = palette.glassSurface,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(0.5.dp, if (isError) palette.red.copy(alpha = 0.45f) else palette.glassBorder),
        shadowElevation = 6.dp,
        modifier = modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = message,
                color = if (isError) palette.red else palette.label,
                fontSize = 13.sp,
                modifier = Modifier
                    .weight(1f)
                    .semantics { liveRegion = LiveRegionMode.Polite },
            )
            if (actionLabel != null) {
                Text(
                    text = actionLabel,
                    color = palette.blue,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .padding(start = 12.dp)
                        .clickable(role = Role.Button, onClick = onAction),
                )
            }
            if (onDismiss != null) {
                Text(
                    text = "Dismiss",
                    color = palette.blue,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .padding(start = 12.dp)
                        .clickable(role = Role.Button, onClick = onDismiss),
                )
            }
        }
    }
}

@Composable
internal fun ConfirmDeleteDialog(
    title: String,
    message: String,
    palette: ApplePalette,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = palette.groupedCard,
        titleContentColor = palette.label,
        textContentColor = palette.secondaryLabel,
        title = { Text(text = title, fontSize = 17.sp, fontWeight = FontWeight.Bold) },
        text = { Text(text = message, fontSize = 14.sp) },
        confirmButton = {
            TextButton(onClick = onConfirm) {
                Text(text = "Delete", color = palette.red, fontWeight = FontWeight.SemiBold)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(text = "Cancel", color = palette.blue) }
        },
    )
}

@Composable
internal fun EmptyCartographicBackdrop(palette: ApplePalette) {
    Canvas(modifier = Modifier.fillMaxSize()) {
        val step = 42.dp.toPx()
        var x = 0f
        while (x <= size.width) {
            drawLine(
                color = palette.separator,
                start = Offset(x, 0f),
                end = Offset(x, size.height),
                strokeWidth = 1f,
            )
            x += step
        }
        var y = 0f
        while (y <= size.height) {
            drawLine(
                color = palette.separator,
                start = Offset(0f, y),
                end = Offset(size.width, y),
                strokeWidth = 1f,
            )
            y += step
        }
    }
}

@Suppress("DEPRECATION")
@Composable
internal fun AppleSearchCapsule(
    pack: InstalledPack?,
    connectivity: ConnectivityState,
    query: String,
    palette: ApplePalette,
    onQueryChange: (String) -> Unit,
    onSearch: () -> Unit,
    onClearSearch: () -> Unit,
) {
    val shortRegion = remember(pack?.manifest?.title) {
        pack?.manifest?.title
            ?.substringBefore(",")
            ?.removeSuffix(" Basemap")
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
    }

    Surface(
        color = palette.glassSurface,
        shape = RoundedCornerShape(999.dp),
        border = BorderStroke(0.5.dp, palette.glassBorder),
        shadowElevation = 8.dp,
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            SearchMagnifierIcon(color = palette.secondaryLabel)

            Box(
                modifier = Modifier.weight(1f),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (query.isEmpty()) {
                    Text(
                        text = if (shortRegion != null) "Search $shortRegion…" else "Search offline maps…",
                        color = palette.secondaryLabel,
                        fontSize = 15.sp,
                        letterSpacing = (-0.2).sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (pack != null) {
                    BasicTextField(
                        value = query,
                        onValueChange = onQueryChange,
                        singleLine = true,
                        textStyle = TextStyle(
                            color = palette.label,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Normal,
                            letterSpacing = (-0.2).sp,
                        ),
                        cursorBrush = SolidColor(palette.blue),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { onSearch() }),
                        modifier = Modifier
                            .fillMaxWidth()
                            .semantics { contentDescription = "Find a place" },
                    )
                }
            }

            if (pack != null && query.isNotBlank()) {
                // Authentic iOS circular clear icon
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(20.dp)
                        .clip(CircleShape)
                        .background(palette.tertiaryFill)
                        .clickable(role = Role.Button, onClick = onClearSearch)
                        .semantics { contentDescription = "Clear" },
                ) {
                    Canvas(modifier = Modifier.size(8.dp)) {
                        val s = 1.6.dp.toPx()
                        drawLine(palette.secondaryLabel, Offset(0f, 0f), Offset(size.width, size.height), s, StrokeCap.Round)
                        drawLine(palette.secondaryLabel, Offset(size.width, 0f), Offset(0f, size.height), s, StrokeCap.Round)
                    }
                }

                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .height(28.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(palette.blue)
                        .clickable(role = Role.Button, onClick = onSearch)
                        .padding(horizontal = 12.dp),
                ) {
                    Text(
                        text = "Search",
                        color = Color.White,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(palette.secondaryFill)
                    .padding(horizontal = 9.dp, vertical = 5.dp)
                    .semantics(mergeDescendants = true) { contentDescription = connectivity.badgeLabel },
            ) {
                Box(
                    modifier = Modifier
                        .size(6.5.dp)
                        .clip(CircleShape)
                        .background(if (connectivity.isOffline) palette.orange else palette.green),
                )
                Text(
                    text = connectivity.capsuleLabel,
                    color = palette.secondaryLabel,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        }
    }
}

private fun buildHighlightedPlaceName(
    name: String,
    query: String,
    highlightColor: Color,
): AnnotatedString {
    val ranges = findPrefixMatchRanges(name, query)
    if (ranges.isEmpty()) return AnnotatedString(name)
    return buildAnnotatedString {
        append(name)
        val style = SpanStyle(color = highlightColor, fontWeight = FontWeight.Bold)
        for (range in ranges) {
            addStyle(style, range.first, range.last + 1)
        }
    }
}

@Composable
internal fun AppleSearchDropdownCard(
    results: List<Place>,
    searching: Boolean,
    error: String?,
    selected: Place?,
    filterInBounds: Boolean,
    palette: ApplePalette,
    query: String = "",
    gpsFix: GpsFix? = null,
    onRetry: () -> Unit,
    onToggleBounds: () -> Unit,
    onSelectPlace: (Place) -> Unit,
    onPinPlace: (Place) -> Unit,
    onClose: () -> Unit,
) {
    Surface(
        color = palette.glassSurface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(0.5.dp, palette.glassBorder),
        shadowElevation = 10.dp,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = if (searching && results.isEmpty()) "Searching…" else "Matching places (${results.size})",
                    style = TextStyle(
                        color = palette.label,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = (-0.2).sp,
                        fontFeatureSettings = "tnum",
                    ),
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (filterInBounds) "In Bounds ✓" else "All Pack",
                        color = palette.blue,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.clickable(role = Role.Button, onClick = onToggleBounds),
                    )
                    Text(
                        text = "Done",
                        color = palette.blue,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .clickable(role = Role.Button, onClick = onClose)
                            .semantics { contentDescription = "Close" },
                    )
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = palette.separator)

            if (error != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = error,
                        color = palette.red,
                        fontSize = 14.sp,
                        modifier = Modifier
                            .weight(1f)
                            .semantics { liveRegion = LiveRegionMode.Polite },
                    )
                    Text(
                        text = "Retry",
                        color = palette.blue,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .padding(start = 12.dp)
                            .clickable(role = Role.Button, onClick = onRetry),
                    )
                }
            } else if (results.isEmpty() && searching) {
                LinearProgressIndicator(
                    color = palette.blue,
                    trackColor = palette.secondaryFill,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                )
            } else if (results.isEmpty()) {
                Text(
                    text = if (filterInBounds) {
                        "No matching places inside this pack's map area. Tap In Bounds to search the whole pack."
                    } else {
                        "No matching offline places in this pack."
                    },
                    color = palette.secondaryLabel,
                    fontSize = 14.sp,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                )
            } else {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 220.dp),
                ) {
                    itemsIndexed(
                        items = results,
                        // Packs can list the same name and coordinates twice, and a repeated key crashes.
                        key = { index, it -> "$index:${it.name}:${it.longitude}:${it.latitude}" },
                    ) { index, place ->
                        if (index > 0) {
                            HorizontalDivider(
                                modifier = Modifier.padding(start = 16.dp),
                                thickness = 0.5.dp,
                                color = palette.separator,
                            )
                        }
                        val isSelected = selected == place
                        val category = remember(place.category) {
                            place.category.replace('_', ' ').ifBlank { "place" }
                        }
                        val highlightedName = remember(place.name, query, palette.blue) {
                            buildHighlightedPlaceName(place.name, query, palette.blue)
                        }
                        val subtitle = remember(category, gpsFix, place.latitude, place.longitude) {
                            if (gpsFix != null) {
                                "$category · ${formatPlaceDistanceBearing(gpsFix, place)}"
                            } else {
                                category
                            }
                        }
                        val formattedCoordinate = remember(place.latitude, place.longitude) {
                            formatCoordinate(place.latitude, place.longitude)
                        }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(if (isSelected) palette.blueTint else Color.Transparent)
                                .clickable { onSelectPlace(place) }
                                .padding(horizontal = 16.dp, vertical = 11.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = highlightedName,
                                    color = palette.label,
                                    fontSize = 15.sp,
                                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                                    letterSpacing = (-0.2).sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = subtitle,
                                    style = TextStyle(
                                        color = palette.secondaryLabel,
                                        fontSize = 12.sp,
                                        fontFeatureSettings = "tnum",
                                    ),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                modifier = Modifier.padding(start = 10.dp),
                            ) {
                                Text(
                                    text = formattedCoordinate,
                                    style = TextStyle(
                                        color = palette.secondaryLabel,
                                        fontSize = 12.sp,
                                        fontFeatureSettings = "tnum",
                                    ),
                                )
                                Text(
                                    text = "+ Pin",
                                    color = palette.blue,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(palette.secondaryFill)
                                        .clickable(role = Role.Button) { onPinPlace(place) }
                                        .padding(horizontal = 9.dp, vertical = 4.dp)
                                        .semantics { contentDescription = "Pin ${place.name} as waypoint" },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun AppleRightControlPill(
    night: Boolean,
    followGps: Boolean,
    isRecording: Boolean,
    palette: ApplePalette,
    onOpenLayers: () -> Unit,
    onToggleTheme: () -> Unit,
    onToggleFollow: () -> Unit,
    onStartRecording: () -> Unit,
    onStopAndSaveRecording: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        color = palette.glassSurface,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(0.5.dp, palette.glassBorder),
        shadowElevation = 8.dp,
        modifier = modifier.width(44.dp),
    ) {
        Column(modifier = Modifier.width(44.dp)) {
            ApplePillCell(
                description = "Layers",
                activeTint = Color.Transparent,
                onClick = onOpenLayers,
            ) {
                LayersVectorIcon(color = palette.label)
            }

            HorizontalDivider(
                modifier = Modifier.padding(horizontal = 8.dp),
                thickness = 0.5.dp,
                color = palette.separator,
            )

            ApplePillCell(
                description = if (night) "Daylight" else "Night Cabin",
                activeTint = if (night) palette.blueTint else Color.Transparent,
                onClick = onToggleTheme,
            ) {
                ThemeVectorIcon(
                    night = night,
                    color = if (night) palette.blue else palette.label,
                )
            }

            HorizontalDivider(
                modifier = Modifier.padding(horizontal = 8.dp),
                thickness = 0.5.dp,
                color = palette.separator,
            )

            ApplePillCell(
                description = if (followGps) "Following GPS" else "Follow GPS",
                activeTint = if (followGps) palette.blueTint else Color.Transparent,
                onClick = onToggleFollow,
            ) {
                AppleLocateArrowIcon(
                    filled = followGps,
                    color = if (followGps) palette.blue else palette.label,
                )
            }

            HorizontalDivider(
                modifier = Modifier.padding(horizontal = 8.dp),
                thickness = 0.5.dp,
                color = palette.separator,
            )

            if (!isRecording) {
                ApplePillCell(
                    description = "Record track",
                    activeTint = Color.Transparent,
                    onClick = onStartRecording,
                ) {
                    Canvas(modifier = Modifier.size(18.dp)) {
                        drawCircle(
                            color = palette.secondaryLabel.copy(alpha = 0.45f),
                            radius = size.minDimension / 2f,
                            style = Stroke(width = 1.4.dp.toPx()),
                        )
                        drawCircle(
                            color = palette.red,
                            radius = 4.6.dp.toPx(),
                        )
                    }
                }
            } else {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(44.dp)
                        .background(palette.red)
                        .clickable(
                            role = Role.Button,
                            onClick = onStopAndSaveRecording,
                        )
                        .semantics { contentDescription = "Stop & save GPX" },
                ) {
                    Box(
                        modifier = Modifier
                            .size(11.dp)
                            .background(Color.White, RoundedCornerShape(2.dp)),
                    )
                }
            }
        }
    }
}

@Composable
private fun ApplePillCell(
    description: String,
    activeTint: Color,
    onClick: () -> Unit,
    icon: @Composable () -> Unit,
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(44.dp)
            .background(activeTint)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description },
    ) {
        icon()
    }
}

@Composable
internal fun AppleBottomGrabberBar(
    pack: InstalledPack,
    packCount: Int,
    verified: Boolean,
    isOffline: Boolean,
    gpsFix: GpsFix?,
    followGps: Boolean,
    selected: Place?,
    activeWaypoint: Waypoint?,
    waypointCount: Int,
    displayedTrack: SavedTrack?,
    savedTrackCount: Int,
    palette: ApplePalette,
    onExpandPacks: () -> Unit,
    onExpandWaypoints: () -> Unit,
    onExpandTracks: () -> Unit,
    onExpandRigSync: () -> Unit,
    onClearActiveWaypoint: () -> Unit,
    onResetOverview: () -> Unit,
    modifier: Modifier = Modifier,
    following: Following? = null,
    followContent: @Composable () -> Unit = {},
) {
    Surface(
        color = palette.bottomBarGlass,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
        border = BorderStroke(0.5.dp, palette.glassBorder),
        shadowElevation = 12.dp,
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .windowInsetsPadding(
                    WindowInsets.systemBars.union(WindowInsets.displayCutout)
                        .only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal),
                ),
        ) {
            // iOS 36dp × 5dp grabber handle pill
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(role = Role.Button, onClick = onExpandPacks)
                    .padding(top = 8.dp, bottom = 6.dp)
                    .semantics { contentDescription = "Open trip packs" },
            ) {
                Box(
                    modifier = Modifier
                        .width(36.dp)
                        .height(5.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(palette.grabber),
                )
            }

            // Main region title + iOS capsule action buttons
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 18.dp, end = 16.dp, bottom = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .clickable(role = Role.Button, onClick = onExpandPacks),
                    verticalArrangement = Arrangement.spacedBy(1.dp),
                ) {
                    Text(
                        text = pack.manifest.title,
                        color = palette.label,
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = (-0.35).sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val packsWord = if (packCount == 1) "1 pack" else "$packCount packs"
                    val stateWord = if (isOffline) "Offline" else "Ready"
                    Text(
                        text = "${pack.manifest.placeCount} places · $packsWord · $stateWord",
                        style = TextStyle(
                            color = palette.secondaryLabel,
                            fontSize = 13.sp,
                            letterSpacing = (-0.15).sp,
                            fontFeatureSettings = "tnum",
                        ),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(start = 8.dp),
                ) {
                    AppleCapsuleActionButton(
                        label = "Packs",
                        accessibilityLabel = "Packs ($packCount)",
                        palette = palette,
                        onClick = onExpandPacks,
                    )
                    AppleCapsuleActionButton(
                        label = "Pins",
                        accessibilityLabel = "Waypoints ($waypointCount)",
                        palette = palette,
                        onClick = onExpandWaypoints,
                    )
                    AppleCapsuleActionButton(
                        label = "Tracks",
                        accessibilityLabel = "Tracks ($savedTrackCount)",
                        palette = palette,
                        onClick = onExpandTracks,
                    )
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(32.dp)
                            .clip(CircleShape)
                            .background(palette.secondaryFill)
                            .clickable(role = Role.Button, onClick = onExpandRigSync)
                            .semantics { contentDescription = "Rig sync" },
                    ) {
                        RigSyncIcon(color = palette.blue)
                    }
                }
            }

            if (activeWaypoint != null) {
                HorizontalDivider(
                    modifier = Modifier.padding(start = 18.dp, end = 16.dp),
                    thickness = 0.5.dp,
                    color = palette.separator,
                )
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(palette.blueTint)
                        .padding(start = 18.dp, end = 16.dp, top = 7.dp, bottom = 7.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        modifier = Modifier.weight(1f),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(8.dp)
                                .clip(CircleShape)
                                .background(categoryColor(activeWaypoint.category)),
                        )
                        val navText = remember(activeWaypoint, gpsFix) {
                            if (gpsFix != null) {
                                val nav = navigationReadout(gpsFix, activeWaypoint)
                                "→ ${activeWaypoint.name} · ${nav.summary}"
                            } else {
                                "→ ${activeWaypoint.name} (${activeWaypoint.category.label}) · Awaiting GPS fix"
                            }
                        }
                        val navDescription = remember(navText) {
                            "Active waypoint ${navText.removePrefix("→ ")}"
                        }
                        Text(
                            text = navText,
                            style = TextStyle(
                                color = palette.label,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                fontFeatureSettings = "tnum",
                            ),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.semantics { contentDescription = navDescription },
                        )
                    }
                    Text(
                        text = "Clear",
                        color = palette.blue,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .padding(start = 10.dp)
                            .clickable(role = Role.Button, onClick = onClearActiveWaypoint),
                    )
                }
            }

            HorizontalDivider(
                modifier = Modifier.padding(start = 18.dp, end = 16.dp),
                thickness = 0.5.dp,
                color = palette.separator,
            )

            followContent()
            // The follow panel needs the room on a small phone.
            if (following != null) return@Column

            // Full-width tabular telemetry strip (zero truncation)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 18.dp, end = 16.dp, top = 8.dp, bottom = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    modifier = Modifier.weight(1f),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(7.dp)
                            .clip(CircleShape)
                            .background(if (gpsFix != null) palette.blue else palette.green),
                    )
                    val telemetryLine = remember(
                        followGps,
                        gpsFix,
                        displayedTrack,
                        selected,
                        pack.diskBytes,
                        verified,
                    ) {
                        when {
                            followGps && gpsFix == null -> "Waiting for a GPS fix…"
                            gpsFix != null && displayedTrack != null -> buildString {
                                append(formatCoordinate(gpsFix.latitude, gpsFix.longitude))
                                gpsFix.elevationMeters?.let { append(String.format(Locale.US, " · %,.0f m", it)) }
                                append(" · GPX ${formatCompactDistance(displayedTrack.distanceMeters)}")
                            }
                            gpsFix != null -> buildString {
                                append(formatCoordinate(gpsFix.latitude, gpsFix.longitude))
                                gpsFix.elevationMeters?.let { append(String.format(Locale.US, " · %,.0f m", it)) }
                            }
                            displayedTrack != null ->
                                "GPX: ${displayedTrack.name} · ${displayedTrack.pointCount} pts · ${formatCompactDistance(displayedTrack.distanceMeters)}"
                            selected != null ->
                                "${selected.name} · ${formatCoordinate(selected.latitude, selected.longitude)}"
                            else -> buildString {
                                append(formatBytes(pack.diskBytes))
                                append(if (verified) " · SHA-256 verified" else " · Not verified")
                                append(" · Apple Maps Topo")
                            }
                        }
                    }
                    Text(
                        text = telemetryLine,
                        style = TextStyle(
                            color = palette.secondaryLabel,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            fontFeatureSettings = "tnum",
                        ),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                if (selected != null || followGps || displayedTrack != null || activeWaypoint != null) {
                    Text(
                        text = "Overview",
                        color = palette.blue,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .padding(start = 10.dp)
                            .clickable(role = Role.Button, onClick = onResetOverview),
                    )
                }
            }
        }
    }
}

@Composable
private fun AppleCapsuleActionButton(
    label: String,
    accessibilityLabel: String,
    palette: ApplePalette,
    onClick: () -> Unit,
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .height(32.dp)
            .clip(RoundedCornerShape(999.dp))
            .background(palette.secondaryFill)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 11.dp)
            .semantics { contentDescription = accessibilityLabel },
    ) {
        Text(
            text = label,
            color = palette.blue,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = (-0.15).sp,
        )
    }
}
