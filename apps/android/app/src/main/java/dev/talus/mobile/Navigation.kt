package dev.talus.mobile

import java.util.Locale
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin

private val COMPASS_POINTS = listOf(
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
)

/**
 * Initial great-circle (true) bearing from point 1 to point 2 in degrees, `[0, 360)`.
 */
internal fun initialBearingDegrees(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
    val phi1 = Math.toRadians(lat1)
    val phi2 = Math.toRadians(lat2)
    val dLon = Math.toRadians(lon2 - lon1)
    val y = sin(dLon) * cos(phi2)
    val x = cos(phi1) * sin(phi2) - sin(phi1) * cos(phi2) * cos(dLon)
    return (Math.toDegrees(atan2(y, x)) + 360.0) % 360.0
}

/** 16-wind compass point (`N`, `NNE`, ... `NNW`) for a bearing in degrees. */
internal fun compassPoint(bearingDegrees: Double): String {
    val normalized = ((bearingDegrees % 360.0) + 360.0) % 360.0
    return COMPASS_POINTS[((normalized / 22.5) + 0.5).toInt() % COMPASS_POINTS.size]
}

/** Formats a bearing as a zero-padded whole degree with its compass point, e.g. `302° NW`. */
internal fun formatBearing(bearingDegrees: Double): String {
    val whole = Math.round(((bearingDegrees % 360.0) + 360.0) % 360.0).toInt() % 360
    return String.format(Locale.US, "%03d° %s", whole, compassPoint(whole.toDouble()))
}

internal data class NavigationReadout(
    val distanceMeters: Double,
    val bearingDegrees: Double,
) {
    val summary: String get() = "${formatDistance(distanceMeters)} · ${formatBearing(bearingDegrees)}"
}

/** Straight-line distance and true bearing from the current GPS fix to a saved waypoint. */
internal fun navigationReadout(from: GpsFix, to: Waypoint): NavigationReadout = NavigationReadout(
    distanceMeters = haversineMeters(from.latitude, from.longitude, to.latitude, to.longitude),
    bearingDegrees = initialBearingDegrees(from.latitude, from.longitude, to.latitude, to.longitude),
)
