package dev.talus.mobile

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot

private const val LEAVE_LINE_METERS = 5000.0
private const val REJOIN_LINE_METERS = 40.0
private const val MAX_ACCURACY_ALLOWANCE_METERS = 50.0
private const val ARRIVAL_METERS = -1.0
private const val STILL_ARRIVED_METERS = 100.0

private const val SEARCH_BEHIND_METERS = 200.0
private const val SEARCH_AHEAD_METERS = 1_000.0
private const val SEARCH_WIDTH_METERS = 200.0

/** Where two passes of the line lie side by side, a metre back along it counts as much as three ahead. */
private const val BACKWARD_COST = 0.3
private const val FORWARD_COST = 0.1
private const val MAX_BACKTRACK_METERS = 100.0
private const val SAME_PLACE_METERS = 10.0

internal enum class FollowState { ON_LINE, OFF_LINE, ARRIVED }

/** Positions count meters from the first point, whichever way the line is followed. Gaps have no length. */
internal data class FollowReadout(
    val state: FollowState,
    val metersLeft: Double,
    val metersToLine: Double,
    val bearingToLine: Double,
    val position: Double,
    /** The most advanced recent position. It tells the way back from the way out when both are close. */
    val furthest: Double,
)

/** A line prepared for [follow]: the lengths are measured once, not on each fix. */
internal class FollowLine(val segments: List<List<TrackPoint>>) {
    private val points = segments.flatten()
    private val latitudes = DoubleArray(points.size) { points[it].latitude }
    private val longitudes = DoubleArray(points.size) { points[it].longitude }
    private val positions = DoubleArray(points.size)
    /** The point each edge ends at. The last point of a segment is an edge to itself. */
    private val ends = IntArray(points.size) { it }

    init {
        require(points.isNotEmpty()) { "This line has no points." }
        var index = 0
        for (segment in segments) {
            for (offset in segment.indices) {
                if (offset > 0) ends[index - 1] = index
                positions[index] = when {
                    index == 0 -> 0.0
                    offset == 0 -> positions[index - 1]
                    else -> positions[index - 1] + haversineMeters(
                        latitudes[index - 1], longitudes[index - 1], latitudes[index], longitudes[index],
                    )
                }
                index++
            }
        }
    }

    val lengthMeters: Double get() = positions.last()

    /** Whether the end of the line is nearer than its start. */
    fun startsNearerItsEnd(fix: GpsFix): Boolean = metersTo(fix, points.lastIndex) < metersTo(fix, 0)

    fun follow(fix: GpsFix, reversed: Boolean, previous: FollowReadout?): FollowReadout {
        val allowance = (fix.accuracyMeters?.toDouble() ?: 0.0).coerceIn(0.0, MAX_ACCURACY_ALLOWANCE_METERS)
        val near = previous?.let { nearPrevious(fix, reversed, it.furthest) }
            ?: firstPass(fix, reversed, SAME_PLACE_METERS + allowance)
        val left = if (reversed) near.position else lengthMeters - near.position
        val goal = if (reversed) 0 else points.lastIndex
        val limit = allowance + if (previous?.state == FollowState.OFF_LINE) REJOIN_LINE_METERS else LEAVE_LINE_METERS
        val state = when {
            previous?.state == FollowState.ARRIVED && metersTo(fix, goal) <= STILL_ARRIVED_METERS -> FollowState.ARRIVED
            near.meters > limit -> FollowState.OFF_LINE
            left <= ARRIVAL_METERS -> FollowState.ARRIVED
            else -> FollowState.ON_LINE
        }
        val recent = previous?.furthest ?: near.position
        return FollowReadout(
            state = state,
            metersLeft = left,
            metersToLine = near.meters,
            bearingToLine = initialBearingDegrees(fix.latitude, fix.longitude, near.latitude, near.longitude),
            position = near.position,
            furthest = if (reversed) {
                recent.coerceIn(near.position - MAX_BACKTRACK_METERS, near.position)
            } else {
                recent.coerceIn(near.position, near.position + MAX_BACKTRACK_METERS)
            },
        )
    }

    private class Nearest(val edge: Int, val meters: Double, val position: Double, val latitude: Double, val longitude: Double)

    /** The part of the line just behind and ahead of the last position, or `null` when it is not close. */
    private fun nearPrevious(fix: GpsFix, reversed: Boolean, from: Double): Nearest? {
        val low = from - if (reversed) SEARCH_AHEAD_METERS else SEARCH_BEHIND_METERS
        val high = from + if (reversed) SEARCH_BEHIND_METERS else SEARCH_AHEAD_METERS
        var best: Nearest? = null
        var bestCost = Double.MAX_VALUE
        var edge = positions.binarySearch(low).let { if (it < 0) (-it - 2).coerceAtLeast(0) else it }
        while (edge < points.size && positions[edge] <= high) {
            val near = nearestOn(edge, fix)
            val ahead = if (reversed) from - near.position else near.position - from
            val cost = near.meters + abs(ahead) * if (ahead < 0) BACKWARD_COST else FORWARD_COST
            if (cost < bestCost) {
                best = near
                bestCost = cost
            }
            edge++
        }
        return best?.let { settle(it, fix) }?.takeIf { it.meters <= SEARCH_WIDTH_METERS }
    }

    /** Of the passes about as near as the nearest one, the first that a person going this way reaches. */
    private fun firstPass(fix: GpsFix, reversed: Boolean, tolerance: Double): Nearest {
        val limit = points.indices.minOf { nearestOn(it, fix).meters } + tolerance
        val order = if (reversed) points.indices.reversed() else points.indices
        return settle(nearestOn(order.first { nearestOn(it, fix).meters <= limit }, fix), fix)
    }

    /** Walks to the nearest point of this pass, which cost and tolerance may have stopped short of. */
    private fun settle(start: Nearest, fix: GpsFix): Nearest {
        var best = start
        for (step in intArrayOf(-1, 1)) {
            while (true) {
                val next = best.edge + step
                if (next !in points.indices || ends[minOf(next, best.edge)] == minOf(next, best.edge)) break
                val near = nearestOn(next, fix)
                if (near.meters > best.meters) break
                best = near
            }
        }
        return best
    }

    /** Flat-earth projection around the fix: exact enough at the distances where the answer matters. */
    private fun nearestOn(edge: Int, fix: GpsFix): Nearest {
        val end = ends[edge]
        val metersPerDegree = Math.toRadians(1.0) * EARTH_RADIUS_METERS
        val shrink = cos(Math.toRadians(fix.latitude))
        val startLongitude = shortestTurn(longitudes[edge] - fix.longitude)
        val x = startLongitude * shrink
        val y = latitudes[edge] - fix.latitude
        val dx = shortestTurn(longitudes[end] - longitudes[edge]) * shrink
        val dy = latitudes[end] - latitudes[edge]
        val square = dx * dx + dy * dy
        val part = if (square == 0.0) 0.0 else (-(x * dx + y * dy) / square).coerceIn(0.0, 1.0)
        return Nearest(
            edge = edge,
            meters = hypot(x + part * dx, y + part * dy) * metersPerDegree,
            position = positions[edge] + part * (positions[end] - positions[edge]),
            latitude = latitudes[edge] + part * dy,
            longitude = shortestTurn(longitudes[edge] + part * shortestTurn(longitudes[end] - longitudes[edge])),
        )
    }

    private fun metersTo(fix: GpsFix, point: Int): Double =
        haversineMeters(fix.latitude, fix.longitude, latitudes[point], longitudes[point])
}

/** The same angle between -180 and 180, so that a line across the antimeridian stays short. */
private fun shortestTurn(degrees: Double): Double = when {
    degrees > 180.0 -> degrees - 360.0
    degrees < -180.0 -> degrees + 360.0
    else -> degrees
}
