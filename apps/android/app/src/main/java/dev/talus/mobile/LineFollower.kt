package dev.talus.mobile

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot

private const val LEAVE_LINE_METERS = 50.0
private const val REJOIN_LINE_METERS = 40.0
private const val MAX_ACCURACY_ALLOWANCE_METERS = 50.0
private const val ARRIVAL_METERS = 30.0
private const val STILL_ARRIVED_METERS = 100.0

private const val SEARCH_BEHIND_METERS = 200.0
private const val SEARCH_AHEAD_METERS = 1_000.0
private const val SEARCH_WIDTH_METERS = 200.0

/** Where two passes of the line lie side by side, a metre back along it counts as much as three ahead. */
private const val BACKWARD_COST = 0.3
private const val FORWARD_COST = 0.1
private const val MAX_BACKTRACK_METERS = 100.0
private const val SAME_PLACE_METERS = 10.0
private const val SAME_PASS_METERS = 300.0
private const val CLEARLY_NEARER_METERS = 0.01
private val METERS_PER_DEGREE = Math.toRadians(1.0) * EARTH_RADIUS_METERS

internal enum class FollowState { ON_LINE, OFF_LINE, ARRIVED }

/** [furthest] counts meters from the first point, whichever way the line is followed. Gaps have no length. */
internal data class FollowReadout(
    val state: FollowState,
    val metersLeft: Double,
    val metersToLine: Double,
    val bearingToLine: Double,
    /** The most advanced recent position. It tells the way back from the way out when both are close. */
    val furthest: Double,
    /** How far poor accuracy widened the line at the fix that showed the person off it. */
    val allowance: Double,
) {
    /** Where the line begins again the other way. At the end of a loop that is the place just reached. */
    fun turnedRound(): FollowReadout = if (state == FollowState.ARRIVED) copy(state = FollowState.ON_LINE) else this
}

/** A line prepared for [follow]: the lengths are measured once, not on each fix. */
internal class FollowLine(val segments: List<List<TrackPoint>>) {
    private val pointCount = segments.sumOf { it.size }
    private val latitudes = DoubleArray(pointCount)
    private val longitudes = DoubleArray(pointCount)
    private val positions = DoubleArray(pointCount)
    /** The point each edge ends at. The last point of a segment is an edge to itself. */
    private val ends = IntArray(pointCount) { it }

    init {
        require(pointCount > 0) { "This line has no points." }
        var index = 0
        for (segment in segments) {
            for (offset in segment.indices) {
                val point = segment[offset]
                latitudes[index] = point.latitude
                longitudes[index] = point.longitude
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

    private val lengthMeters: Double get() = positions[pointCount - 1]

    /** Whether the end of the line is nearer than its start. */
    fun startsNearerItsEnd(fix: GpsFix): Boolean = metersTo(fix, pointCount - 1) < metersTo(fix, 0)

    /** [resumeAt] is the [FollowReadout.furthest] from before a restart, when there is no [previous] readout. */
    fun follow(fix: GpsFix, reversed: Boolean, previous: FollowReadout?, resumeAt: Double? = null): FollowReadout {
        val accuracy = (fix.accuracyMeters?.toDouble() ?: 0.0).coerceIn(0.0, MAX_ACCURACY_ALLOWANCE_METERS)
        val wasOff = previous?.takeIf { it.state == FollowState.OFF_LINE }
        // A poor fix can keep a person on the line, but it is no proof that they are back on it.
        val limit = if (wasOff != null) REJOIN_LINE_METERS + minOf(accuracy, wasOff.allowance) else LEAVE_LINE_METERS + accuracy
        val progress = previous?.furthest ?: resumeAt
        val close = previous?.let { nearPrevious(fix, reversed, it.furthest) }
        val near = if (close != null && close.meters <= limit) {
            close
        } else {
            val other = likelyPass(fix, reversed, SAME_PLACE_METERS + accuracy, progress)
            if (close != null && other.meters > limit) close else other
        }
        val left = if (reversed) near.position else lengthMeters - near.position
        val goal = if (reversed) 0 else pointCount - 1
        val state = when {
            previous?.state == FollowState.ARRIVED && metersTo(fix, goal) <= STILL_ARRIVED_METERS -> FollowState.ARRIVED
            near.meters > limit -> FollowState.OFF_LINE
            left <= ARRIVAL_METERS -> FollowState.ARRIVED
            else -> FollowState.ON_LINE
        }
        val recent = progress ?: near.position
        return FollowReadout(
            state = state,
            metersLeft = left,
            metersToLine = near.meters,
            bearingToLine = initialBearingDegrees(fix.latitude, fix.longitude, near.latitude, near.longitude),
            furthest = if (reversed) {
                recent.coerceIn(near.position - MAX_BACKTRACK_METERS, near.position)
            } else {
                recent.coerceIn(near.position, near.position + MAX_BACKTRACK_METERS)
            },
            allowance = wasOff?.allowance ?: accuracy,
        )
    }

    private class Nearest(val edge: Int, val meters: Double, val position: Double, val latitude: Double, val longitude: Double)

    /** The part of the line just behind and ahead of the last position, or `null` when it is not close. */
    private fun nearPrevious(fix: GpsFix, reversed: Boolean, from: Double): Nearest? {
        val low = from - if (reversed) SEARCH_AHEAD_METERS else SEARCH_BEHIND_METERS
        val high = from + if (reversed) SEARCH_BEHIND_METERS else SEARCH_AHEAD_METERS
        val shrink = cos(Math.toRadians(fix.latitude))
        var bestEdge = -1
        var bestCost = Double.MAX_VALUE
        var edge = positions.binarySearch(low).let { if (it < 0) (-it - 2).coerceAtLeast(0) else it }
        while (edge < pointCount && positions[edge] <= high) {
            val end = ends[edge]
            val startLongitude = shortestTurn(longitudes[edge] - fix.longitude)
            val x = startLongitude * shrink
            val y = latitudes[edge] - fix.latitude
            val dx = shortestTurn(longitudes[end] - longitudes[edge]) * shrink
            val dy = latitudes[end] - latitudes[edge]
            val square = dx * dx + dy * dy
            val part = if (square == 0.0) 0.0 else (-(x * dx + y * dy) / square).coerceIn(0.0, 1.0)
            val meters = hypot(x + part * dx, y + part * dy) * METERS_PER_DEGREE
            val position = positions[edge] + part * (positions[end] - positions[edge])
            val ahead = if (reversed) from - position else position - from
            val cost = meters + abs(ahead) * if (ahead < 0) BACKWARD_COST else FORWARD_COST
            if (cost < bestCost) {
                bestEdge = edge
                bestCost = cost
            }
            edge++
        }
        if (bestEdge < 0) return null
        return settle(nearestOn(bestEdge, fix, shrink), fix, shrink).takeIf { it.meters <= SEARCH_WIDTH_METERS }
    }

    /**
     * Of the passes about as near as the nearest one, the closest to [progress] along the line. Without any progress,
     * the first that a person going this way reaches.
     */
    private fun likelyPass(fix: GpsFix, reversed: Boolean, tolerance: Double, progress: Double?): Nearest {
        val shrink = cos(Math.toRadians(fix.latitude))
        var minMeters = Double.POSITIVE_INFINITY
        for (edge in 0 until pointCount) {
            val meters = nearestMetersOn(edge, fix, shrink)
            if (meters < minMeters) minMeters = meters
        }
        val limit = minMeters + tolerance
        var selected: Nearest? = null
        when {
            progress != null -> {
                var bestEdge = -1
                var bestDelta = Double.POSITIVE_INFINITY
                for (edge in 0 until pointCount) {
                    val end = ends[edge]
                    val startLongitude = shortestTurn(longitudes[edge] - fix.longitude)
                    val x = startLongitude * shrink
                    val y = latitudes[edge] - fix.latitude
                    val dx = shortestTurn(longitudes[end] - longitudes[edge]) * shrink
                    val dy = latitudes[end] - latitudes[edge]
                    val square = dx * dx + dy * dy
                    val part = if (square == 0.0) 0.0 else (-(x * dx + y * dy) / square).coerceIn(0.0, 1.0)
                    val meters = hypot(x + part * dx, y + part * dy) * METERS_PER_DEGREE
                    if (meters <= limit) {
                        val position = positions[edge] + part * (positions[end] - positions[edge])
                        val delta = abs(position - progress)
                        if (delta < bestDelta) {
                            bestDelta = delta
                            bestEdge = edge
                        }
                    }
                }
                if (bestEdge >= 0) selected = nearestOn(bestEdge, fix, shrink)
            }
            reversed -> {
                for (edge in pointCount - 1 downTo 0) {
                    if (nearestMetersOn(edge, fix, shrink) <= limit) {
                        selected = nearestOn(edge, fix, shrink)
                        break
                    }
                }
            }
            else -> {
                for (edge in 0 until pointCount) {
                    if (nearestMetersOn(edge, fix, shrink) <= limit) {
                        selected = nearestOn(edge, fix, shrink)
                        break
                    }
                }
            }
        }
        return settle(selected ?: nearestOn(0, fix, shrink), fix, shrink)
    }

    /** Walks to the nearest point of this pass, which cost and tolerance may have stopped short of. */
    private fun settle(start: Nearest, fix: GpsFix, shrink: Double): Nearest {
        var bestEdge = start.edge
        var bestMeters = start.meters
        for (dir in 0..1) {
            val step = if (dir == 0) -1 else 1
            var lastEdge = start.edge
            var lastMeters = start.meters
            while (true) {
                val next = lastEdge + step
                if (next !in 0 until pointCount || ends[minOf(next, lastEdge)] == minOf(next, lastEdge)) break
                val end = ends[next]
                val startLongitude = shortestTurn(longitudes[next] - fix.longitude)
                val x = startLongitude * shrink
                val y = latitudes[next] - fix.latitude
                val dx = shortestTurn(longitudes[end] - longitudes[next]) * shrink
                val dy = latitudes[end] - latitudes[next]
                val square = dx * dx + dy * dy
                val part = if (square == 0.0) 0.0 else (-(x * dx + y * dy) / square).coerceIn(0.0, 1.0)
                val meters = hypot(x + part * dx, y + part * dy) * METERS_PER_DEGREE
                val position = positions[next] + part * (positions[end] - positions[next])
                if (meters > lastMeters || abs(position - start.position) > SAME_PASS_METERS) break
                if (meters < bestMeters - CLEARLY_NEARER_METERS) {
                    bestEdge = next
                    bestMeters = meters
                }
                lastEdge = next
                lastMeters = meters
            }
        }
        return if (bestEdge == start.edge) start else nearestOn(bestEdge, fix, shrink)
    }

    /** Distance-only flat-earth projection for zero-allocation scanning in [likelyPass]. */
    private fun nearestMetersOn(edge: Int, fix: GpsFix, shrink: Double): Double {
        val end = ends[edge]
        val startLongitude = shortestTurn(longitudes[edge] - fix.longitude)
        val x = startLongitude * shrink
        val y = latitudes[edge] - fix.latitude
        val dx = shortestTurn(longitudes[end] - longitudes[edge]) * shrink
        val dy = latitudes[end] - latitudes[edge]
        val square = dx * dx + dy * dy
        val part = if (square == 0.0) 0.0 else (-(x * dx + y * dy) / square).coerceIn(0.0, 1.0)
        return hypot(x + part * dx, y + part * dy) * METERS_PER_DEGREE
    }

    /** Flat-earth projection around the fix: exact enough at the distances where the answer matters. */
    private fun nearestOn(edge: Int, fix: GpsFix, shrink: Double): Nearest {
        val end = ends[edge]
        val turn = shortestTurn(longitudes[end] - longitudes[edge])
        val startLongitude = shortestTurn(longitudes[edge] - fix.longitude)
        val x = startLongitude * shrink
        val y = latitudes[edge] - fix.latitude
        val dx = turn * shrink
        val dy = latitudes[end] - latitudes[edge]
        val square = dx * dx + dy * dy
        val part = if (square == 0.0) 0.0 else (-(x * dx + y * dy) / square).coerceIn(0.0, 1.0)
        return Nearest(
            edge = edge,
            meters = hypot(x + part * dx, y + part * dy) * METERS_PER_DEGREE,
            position = positions[edge] + part * (positions[end] - positions[edge]),
            latitude = latitudes[edge] + part * dy,
            longitude = shortestTurn(longitudes[edge] + part * turn),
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
