package dev.talus.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal const val FOLLOW_WARNING = "Talus does not check closures, legal access or vehicle limits."
internal const val FOLLOW_NEEDS_SCREEN = "Keep Talus on screen. It follows you in the background only while a track records."

/** Where the person is on the line. The buttons stay in place however large the text is. */
@Composable
internal fun FollowPanel(
    following: Following,
    recording: Boolean,
    palette: ApplePalette,
    onReverse: () -> Unit,
    onStop: () -> Unit,
) {
    val readout = following.readout
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(palette.blueTint)
            .padding(start = 18.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Column(
            modifier = Modifier.heightIn(max = 180.dp).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = followTitle(following),
                color = palette.secondaryLabel,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                Box(Modifier.size(10.dp).clip(CircleShape).background(stateColor(readout?.state, palette)))
                // Only the state is announced. The distance changes with every fix.
                Text(
                    text = followState(readout?.state),
                    color = palette.label,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            followDetail(readout)?.let {
                Text(
                    text = it,
                    style = TextStyle(
                        color = palette.label,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium,
                        fontFeatureSettings = "tnum",
                    ),
                )
            }
            if (!recording) Text(text = FOLLOW_NEEDS_SCREEN, color = palette.secondaryLabel, fontSize = 12.sp)
            Text(text = FOLLOW_WARNING, color = palette.secondaryLabel, fontSize = 12.sp)
        }
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            TextButton(
                onClick = onReverse,
                // The first fix chooses the direction, so there is nothing to turn round before it.
                enabled = following.reversed != null,
                modifier = Modifier.weight(1f).heightIn(min = 48.dp),
            ) {
                Text(text = "Reverse", fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            }
            Button(
                onClick = onStop,
                shape = RoundedCornerShape(12.dp),
                // Narrow, so that large text wraps between the words and not inside one.
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp),
                colors = ButtonDefaults.buttonColors(containerColor = palette.blue, contentColor = Color.White),
                modifier = Modifier.weight(1f).heightIn(min = 48.dp),
            ) {
                Text(text = "Stop following", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
            }
        }
    }
}

/** Offers to follow the track on the map, or the way back along the live recording. */
@Composable
internal fun FollowOffer(label: String, action: String, palette: ApplePalette, onFollow: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(start = 18.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            color = palette.label,
            fontSize = 14.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        TextButton(onClick = onFollow, modifier = Modifier.heightIn(min = 48.dp)) {
            Text(text = action, color = palette.blue, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

internal fun followTitle(following: Following): String = when (following.reversed) {
    null -> following.name
    true -> "To the start · ${following.name}"
    false -> "To the end · ${following.name}"
}

internal fun followState(state: FollowState?): String = when (state) {
    null -> "Waiting for GPS"
    FollowState.ON_LINE -> "On the line"
    FollowState.OFF_LINE -> "Off the line"
    FollowState.ARRIVED -> "You have arrived"
}

internal fun followDetail(readout: FollowReadout?): String? = when (readout?.state) {
    null, FollowState.ARRIVED -> null
    FollowState.ON_LINE -> "${formatDistance(readout.metersLeft)} left"
    FollowState.OFF_LINE ->
        "Line is ${formatCompactDistance(readout.metersToLine)} ${compassPoint(readout.bearingToLine)} · " +
            "${formatDistance(readout.metersLeft)} left"
}

private fun stateColor(state: FollowState?, palette: ApplePalette): Color = when (state) {
    null -> palette.secondaryLabel
    FollowState.ON_LINE -> palette.green
    FollowState.OFF_LINE -> palette.orange
    FollowState.ARRIVED -> palette.blue
}
