package dev.talus.mobile

import android.content.ClipData
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import java.io.File
import java.util.Locale
import kotlin.math.abs

/**
 * Apple Maps / iOS 18 HIG surface, vibrancy, and semantic color tokens.
 */
internal data class ApplePalette(
    val glassSurface: Color,
    val bottomBarGlass: Color,
    val glassBorder: Color,
    val sheetCanvas: Color,
    val groupedCard: Color,
    val segmentedActive: Color,
    val secondaryFill: Color,
    val tertiaryFill: Color,
    val separator: Color,
    val grabber: Color,
    val label: Color,
    val secondaryLabel: Color,
    val blue: Color,
    val blueTint: Color,
    val green: Color,
    val orange: Color,
    val red: Color,
    val mapGround: Color,
)

internal val AppleLightPalette = ApplePalette(
    glassSurface = Color(0xDBFFFFFF),     // rgba(255, 255, 255, 0.86)
    bottomBarGlass = Color(0xEBFFFFFF),   // rgba(255, 255, 255, 0.92)
    glassBorder = Color(0x14000000),      // rgba(0, 0, 0, 0.08)
    sheetCanvas = Color(0xFFF2F2F7),      // Apple systemGroupedBackground
    groupedCard = Color(0xFFFFFFFF),      // Apple secondarySystemGroupedBackground
    segmentedActive = Color(0xFFFFFFFF),
    secondaryFill = Color(0x1F787880),    // rgba(120, 120, 128, 0.12)
    tertiaryFill = Color(0x33787880),     // rgba(120, 120, 128, 0.20)
    separator = Color(0x223C3C43),        // rgba(60, 60, 67, 0.13)
    grabber = Color(0x3D3C3C43),          // rgba(60, 60, 67, 0.24)
    label = Color(0xFF1D1D1F),
    secondaryLabel = Color(0xAD3C3C43),   // rgba(60, 60, 67, 0.68)
    blue = Color(0xFF007AFF),             // Apple Blue
    blueTint = Color(0x18007AFF),
    green = Color(0xFF34C759),            // Apple Green
    orange = Color(0xFFFF9500),           // Apple Orange
    red = Color(0xFFFF3B30),              // Apple Red
    mapGround = Color(0xFFF5F5F2),
)

internal val AppleDarkPalette = ApplePalette(
    glassSurface = Color(0xD91C1C1E),     // rgba(28, 28, 30, 0.85)
    bottomBarGlass = Color(0xE81C1C1E),   // rgba(28, 28, 30, 0.91)
    glassBorder = Color(0x1FFFFFFF),      // rgba(255, 255, 255, 0.12)
    sheetCanvas = Color(0xFF000000),      // Apple Dark systemGroupedBackground
    groupedCard = Color(0xFF1C1C1E),      // Apple Dark secondarySystemGroupedBackground
    segmentedActive = Color(0xFF2C2C2E),
    secondaryFill = Color(0x3D787880),
    tertiaryFill = Color(0x52787880),
    separator = Color(0x73545458),        // rgba(84, 84, 88, 0.45)
    grabber = Color(0x47EBEBF5),
    label = Color(0xFFF5F5F7),
    secondaryLabel = Color(0x9EEBEBF5),   // rgba(235, 235, 245, 0.62)
    blue = Color(0xFF0A84FF),             // Apple Dark Blue
    blueTint = Color(0x260A84FF),
    green = Color(0xFF30D158),            // Apple Dark Green
    orange = Color(0xFFFF9F0A),           // Apple Dark Orange
    red = Color(0xFFFF453A),              // Apple Dark Red
    mapGround = Color(0xFF0B0E13),
)

internal val AppleLightColorScheme = lightColorScheme(
    primary = Color(0xFF007AFF),
    onPrimary = Color(0xFFFFFFFF),
    secondary = Color(0xFF34C759),
    onSecondary = Color(0xFFFFFFFF),
    surface = Color(0xFFFFFFFF),
    background = Color(0xFFF2F2F7),
    onBackground = Color(0xFF1D1D1F),
    onSurface = Color(0xFF1D1D1F),
    surfaceVariant = Color(0xFFE5E5EA),
    onSurfaceVariant = Color(0xFF636366),
    error = Color(0xFFFF3B30),
)

internal val AppleDarkColorScheme = darkColorScheme(
    primary = Color(0xFF0A84FF),
    onPrimary = Color(0xFFFFFFFF),
    secondary = Color(0xFF30D158),
    onSecondary = Color(0xFF000000),
    surface = Color(0xFF1C1C1E),
    background = Color(0xFF000000),
    onBackground = Color(0xFFF5F5F7),
    onSurface = Color(0xFFF5F5F7),
    surfaceVariant = Color(0xFF2C2C2E),
    onSurfaceVariant = Color(0xFFAEAEB2),
    error = Color(0xFFFF453A),
)

internal enum class DrawerTab {
    PACKS,
    WAYPOINTS,
    TRACKS,
    RIG_SYNC,
}

internal data class WaypointDraft(
    val latitude: Double,
    val longitude: Double,
    val suggestedName: String = "",
    val suggestedCategory: WaypointCategory = WaypointCategory.CAMP,
    val elevationMeters: Double? = null,
)

/** Keeps a half-typed pin open across rotation and process death. */
internal val WaypointDraftSaver: Saver<WaypointDraft?, Any> = listSaver(
    save = { draft ->
        if (draft == null) {
            emptyList()
        } else {
            listOf(
                draft.latitude,
                draft.longitude,
                draft.suggestedName,
                draft.suggestedCategory.name,
                draft.elevationMeters,
            )
        }
    },
    restore = { saved ->
        WaypointDraft(
            latitude = saved[0] as Double,
            longitude = saved[1] as Double,
            suggestedName = saved[2] as String,
            suggestedCategory = WaypointCategory.fromText(saved[3] as String),
            elevationMeters = saved[4] as Double?,
        )
    },
)
@Composable
internal fun SearchMagnifierIcon(color: Color) {
    Canvas(modifier = Modifier.size(16.dp)) {
        val stroke = 1.7.dp.toPx()
        val r = size.minDimension * 0.36f
        val center = Offset(size.width * 0.42f, size.height * 0.42f)
        drawCircle(color = color, radius = r, center = center, style = Stroke(width = stroke))
        drawLine(
            color = color,
            start = Offset(center.x + r * 0.72f, center.y + r * 0.72f),
            end = Offset(size.width * 0.90f, size.height * 0.90f),
            strokeWidth = stroke,
            cap = StrokeCap.Round,
        )
    }
}

@Composable
internal fun LayersVectorIcon(color: Color) {
    Canvas(modifier = Modifier.size(18.dp)) {
        val stroke = 1.65.dp.toPx()
        val w = size.width
        val h = size.height
        val top = Path().apply {
            moveTo(w * 0.50f, h * 0.14f)
            lineTo(w * 0.90f, h * 0.38f)
            lineTo(w * 0.50f, h * 0.62f)
            lineTo(w * 0.10f, h * 0.38f)
            close()
        }
        drawPath(top, color = color, style = Stroke(width = stroke, join = StrokeJoin.Round))
        val bottom = Path().apply {
            moveTo(w * 0.12f, h * 0.62f)
            lineTo(w * 0.50f, h * 0.85f)
            lineTo(w * 0.88f, h * 0.62f)
        }
        drawPath(
            bottom,
            color = color,
            style = Stroke(width = stroke, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
    }
}

@Composable
internal fun ThemeVectorIcon(night: Boolean, color: Color) {
    Canvas(modifier = Modifier.size(18.dp)) {
        val stroke = 1.65.dp.toPx()
        val cx = size.width / 2f
        val cy = size.height / 2f
        if (night) {
            val r = size.minDimension * 0.22f
            drawCircle(color = color, radius = r, center = Offset(cx, cy), style = Stroke(width = stroke))
            val inner = size.minDimension * 0.34f
            val outer = size.minDimension * 0.46f
            val dirs = listOf(
                1f to 0f, -1f to 0f, 0f to 1f, 0f to -1f,
                0.707f to 0.707f, -0.707f to 0.707f, 0.707f to -0.707f, -0.707f to -0.707f,
            )
            for ((dx, dy) in dirs) {
                drawLine(
                    color = color,
                    start = Offset(cx + dx * inner, cy + dy * inner),
                    end = Offset(cx + dx * outer, cy + dy * outer),
                    strokeWidth = stroke,
                    cap = StrokeCap.Round,
                )
            }
        } else {
            val w = size.width
            val h = size.height
            val moon = Path().apply {
                moveTo(w * 0.68f, h * 0.15f)
                cubicTo(w * 0.34f, h * 0.18f, w * 0.14f, h * 0.48f, w * 0.24f, h * 0.75f)
                cubicTo(w * 0.34f, h * 0.92f, w * 0.68f, h * 0.90f, w * 0.85f, h * 0.66f)
                cubicTo(w * 0.60f, h * 0.72f, w * 0.42f, h * 0.54f, w * 0.48f, h * 0.30f)
                cubicTo(w * 0.51f, h * 0.22f, w * 0.59f, h * 0.17f, w * 0.68f, h * 0.15f)
                close()
            }
            drawPath(moon, color = color, style = Stroke(width = stroke, join = StrokeJoin.Round))
        }
    }
}

/**
 * Apple Maps iOS `location` / `location.fill` diagonal navigation arrow icon.
 */
@Composable
internal fun AppleLocateArrowIcon(filled: Boolean, color: Color) {
    Canvas(modifier = Modifier.size(18.dp)) {
        val w = size.width
        val h = size.height
        val arrow = Path().apply {
            moveTo(w * 0.84f, h * 0.16f)
            lineTo(w * 0.14f, h * 0.47f)
            lineTo(w * 0.46f, h * 0.54f)
            lineTo(w * 0.53f, h * 0.86f)
            close()
        }
        if (filled) {
            drawPath(arrow, color = color, style = Fill)
        } else {
            drawPath(
                arrow,
                color = color,
                style = Stroke(width = 1.65.dp.toPx(), join = StrokeJoin.Round),
            )
        }
    }
}

@Composable
internal fun RigSyncIcon(color: Color) {
    Canvas(modifier = Modifier.size(15.dp)) {
        val stroke = 1.7.dp.toPx()
        val w = size.width
        val h = size.height
        drawLine(color, Offset(w * 0.50f, h * 0.14f), Offset(w * 0.50f, h * 0.68f), stroke, StrokeCap.Round)
        drawLine(color, Offset(w * 0.28f, h * 0.48f), Offset(w * 0.50f, h * 0.70f), stroke, StrokeCap.Round)
        drawLine(color, Offset(w * 0.72f, h * 0.48f), Offset(w * 0.50f, h * 0.70f), stroke, StrokeCap.Round)
        drawLine(color, Offset(w * 0.20f, h * 0.86f), Offset(w * 0.80f, h * 0.86f), stroke, StrokeCap.Round)
    }
}

/** [name], or the first of `name (2)`, `name (3)`… that is not in [taken]. */
internal fun unusedName(name: String, taken: Set<String>): String {
    if (name !in taken) return name
    var suffix = 2
    while (true) {
        val candidate = "$name ($suffix)"
        if (candidate !in taken) return candidate
        suffix++
    }
}

internal fun formatCompactDistance(meters: Double): String {
    if (!meters.isFinite() || meters < 0.0 || meters >= 1e9) {
        return if (meters >= 1_000.0) {
            String.format(Locale.US, "%.2f km", meters / 1_000.0)
        } else {
            String.format(Locale.US, "%.0f m", meters)
        }
    }
    return if (meters >= 1_000.0) {
        buildString(12) {
            appendFixed2(Math.round((meters / 1_000.0) * 100.0))
            append(" km")
        }
    } else {
        "${Math.round(meters)} m"
    }
}

internal fun formatCoordinate(latitude: Double, longitude: Double): String {
    val latHemi = if (latitude >= 0) 'N' else 'S'
    val lonHemi = if (longitude >= 0) 'E' else 'W'
    val absLat = abs(latitude)
    val absLon = abs(longitude)
    if (!absLat.isFinite() || !absLon.isFinite() || absLat >= 1e6 || absLon >= 1e6) {
        return String.format(Locale.US, "%.4f°%s, %.4f°%s", absLat, latHemi, absLon, lonHemi)
    }
    return buildString(24) {
        appendFixed4(Math.round(absLat * 10_000.0))
        append('°')
        append(latHemi)
        append(", ")
        appendFixed4(Math.round(absLon * 10_000.0))
        append('°')
        append(lonHemi)
    }
}

private fun StringBuilder.appendFixed4(scaled: Long) {
    val whole = scaled / 10_000L
    val frac = scaled % 10_000L
    append(whole)
    append('.')
    append(('0'.code + ((frac / 1_000L) % 10L).toInt()).toChar())
    append(('0'.code + ((frac / 100L) % 10L).toInt()).toChar())
    append(('0'.code + ((frac / 10L) % 10L).toInt()).toChar())
    append(('0'.code + (frac % 10L).toInt()).toChar())
}

internal fun categoryColor(category: WaypointCategory): Color = when (category) {
    WaypointCategory.CAMP -> Color(0xFF34C759)
    WaypointCategory.TRAILHEAD -> Color(0xFFFF9500)
    WaypointCategory.WATER -> Color(0xFF30B0C7)
    WaypointCategory.HAZARD -> Color(0xFFFFCC00)
    WaypointCategory.FUEL -> Color(0xFFA2845E)
    WaypointCategory.PASS -> Color(0xFFAF52DE)
    WaypointCategory.OTHER -> Color(0xFF8E8E93)
}

internal fun inferWaypointCategory(rawPlaceCategory: String): WaypointCategory {
    val lower = rawPlaceCategory.lowercase(Locale.US)
    return when {
        "camp" in lower || "shelter" in lower || "hut" in lower -> WaypointCategory.CAMP
        "trail" in lower || "parking" in lower -> WaypointCategory.TRAILHEAD
        "water" in lower || "spring" in lower || "lake" in lower || "stream" in lower -> WaypointCategory.WATER
        "hazard" in lower || "danger" in lower || "mine" in lower -> WaypointCategory.HAZARD
        "fuel" in lower || "gas" in lower -> WaypointCategory.FUEL
        "pass" in lower || "saddle" in lower || "peak" in lower -> WaypointCategory.PASS
        else -> WaypointCategory.CAMP
    }
}

internal fun shareGpxFile(context: Context, file: File, title: String) {
    require(file.isFile) { "GPX file not found on device storage." }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "application/gpx+xml"
        putExtra(Intent.EXTRA_STREAM, uri)
        putExtra(Intent.EXTRA_SUBJECT, title)
        clipData = ClipData.newRawUri(title, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val chooser = Intent.createChooser(send, title).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        // Talus takes GPX files too, but sharing its own track to itself only makes a copy.
        putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(context, MainActivity::class.java)))
    }
    context.startActivity(chooser)
}
