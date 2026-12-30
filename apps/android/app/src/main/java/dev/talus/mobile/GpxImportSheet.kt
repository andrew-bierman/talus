package dev.talus.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

/** Shows what a GPX file holds. Only its Save button stores anything. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun GpxImportSheet(
    import: GpxImport,
    hasPack: Boolean,
    saving: Boolean,
    error: String?,
    palette: ApplePalette,
    onSave: () -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = palette.sheetCanvas,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Scrolls by itself, so that the buttons stay in reach with large text on a small screen.
            Column(
                modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    text = "Import GPX",
                    color = palette.label,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.semantics { heading() },
                )
                val summaryText = remember(import) { importSummary(import) }
                Text(text = summaryText, color = palette.secondaryLabel, fontSize = 14.sp)
                if (import.lines.isNotEmpty()) {
                    LazyColumn(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 280.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(palette.groupedCard),
                    ) {
                        items(import.lines) { line ->
                            val distanceLabel = remember(line.distanceMeters) { formatDistance(line.distanceMeters) }
                            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 11.dp)) {
                                Text(
                                    text = line.name,
                                    color = palette.label,
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(text = distanceLabel, color = palette.secondaryLabel, fontSize = 12.sp)
                            }
                        }
                    }
                }
                if (import.shortenedWaypoints > 0) {
                    Text(
                        text = "${counted(import.shortenedWaypoints, "waypoint")} will lose the end of a long name or note.",
                        color = palette.secondaryLabel,
                        fontSize = 13.sp,
                    )
                }
                if (!hasPack) {
                    Text(
                        text = "You will see them on the map once a trip pack is installed.",
                        color = palette.secondaryLabel,
                        fontSize = 13.sp,
                    )
                }
                error?.let {
                    Text(
                        text = it,
                        color = palette.red,
                        fontSize = 13.sp,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TextButton(onClick = onDismiss, enabled = !saving, modifier = Modifier.weight(1f)) {
                    Text(text = "Cancel", color = palette.blue, fontSize = 15.sp)
                }
                Button(
                    onClick = onSave,
                    enabled = !saving,
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = palette.blue, contentColor = Color.White),
                    modifier = Modifier.weight(1f),
                ) {
                    Text(text = if (saving) "Saving…" else "Save import", fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

internal fun importSummary(import: GpxImport): String {
    val lineCount = import.lines.size
    val waypointCount = import.waypoints.size
    return when {
        lineCount > 0 && waypointCount > 0 ->
            "${counted(lineCount, "track")} and ${counted(waypointCount, "waypoint")}"
        lineCount > 0 -> counted(lineCount, "track")
        waypointCount > 0 -> counted(waypointCount, "waypoint")
        else -> ""
    }
}

private fun counted(count: Int, noun: String): String {
    val label = if (count == 1) noun else "${noun}s"
    return if (count in 0..999) {
        "$count $label"
    } else {
        String.format(Locale.US, "%,d %s", count, label)
    }
}
