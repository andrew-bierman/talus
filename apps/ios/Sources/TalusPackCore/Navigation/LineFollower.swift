import Foundation

public enum FollowState: Sendable, Equatable {
    case onLine, offLine, arrived
}

/// `furthest` counts meters from the first point, whichever way the line is followed. Gaps have no length.
public struct FollowReadout: Sendable, Equatable {
    public let state: FollowState
    public let metersLeft: Double
    public let metersToLine: Double
    public let bearingToLine: Double
    /// The most advanced recent position. It tells the way back from the way out when both are close.
    let furthest: Double
    /// How far poor accuracy widened the line at the fix that showed the person off it.
    let allowance: Double

    /// Where the line begins again the other way. At the end of a loop that is the place just reached.
    func turnedRound() -> FollowReadout {
        FollowReadout(
            state: state == .arrived ? .onLine : state,
            metersLeft: metersLeft,
            metersToLine: metersToLine,
            bearingToLine: bearingToLine,
            furthest: furthest,
            allowance: allowance
        )
    }
}

/// A line prepared for `follow`: the lengths are measured once, not on each fix. Android has the same follower, and
/// `tests/fixtures/follow-cases.json` checks both.
public struct FollowLine: Sendable {
    private static let leaveLineMeters = 50.0
    private static let rejoinLineMeters = 40.0
    private static let maxAccuracyAllowanceMeters = 50.0
    private static let arrivalMeters = 30.0
    private static let stillArrivedMeters = 100.0
    private static let searchBehindMeters = 200.0
    private static let searchAheadMeters = 1_000.0
    private static let searchWidthMeters = 200.0
    /// Where two passes of the line lie side by side, a meter back along it counts as much as three ahead.
    private static let backwardCost = 0.3
    private static let forwardCost = 0.1
    private static let maxBacktrackMeters = 100.0
    private static let samePlaceMeters = 10.0
    private static let samePassMeters = 300.0
    private static let clearlyNearerMeters = 0.01
    private static let metersPerDegree = Double.pi / 180 * GeoMath.earthMeanRadiusMeters

    private let points: [GeoCoordinate]
    private let positions: [Double]
    /// The point each edge ends at. The last point of a segment is an edge to itself.
    private let ends: [Int]

    /// `nil` when there is no point to go to.
    public init?(segments: [[GeoCoordinate]]) {
        var points: [GeoCoordinate] = []
        var positions: [Double] = []
        var ends: [Int] = []
        for segment in segments {
            for (offset, point) in segment.enumerated() {
                let index = points.count
                if offset > 0 {
                    ends[index - 1] = index
                    positions.append(positions[index - 1] + GeoMath.distanceMeters(from: points[index - 1], to: point))
                } else {
                    positions.append(positions.last ?? 0)
                }
                points.append(point)
                ends.append(index)
            }
        }
        guard !points.isEmpty else { return nil }
        self.points = points
        self.positions = positions
        self.ends = ends
    }

    public var lengthMeters: Double { positions[positions.count - 1] }

    /// Whether the end of the line is nearer than its start.
    public func startsNearerItsEnd(from place: GeoCoordinate) -> Bool {
        meters(from: place, toPoint: points.count - 1) < meters(from: place, toPoint: 0)
    }

    /// `resumeAt` is the `furthest` from before a relaunch, when there is no `previous` readout.
    func follow(
        _ place: GeoCoordinate,
        accuracyMeters: Double,
        reversed: Bool,
        previous: FollowReadout?,
        resumeAt: Double? = nil
    ) -> FollowReadout {
        let accuracy = min(max(accuracyMeters, 0), Self.maxAccuracyAllowanceMeters)
        let wasOff = previous?.state == .offLine ? previous : nil
        // A poor fix can keep a person on the line, but it is no proof that they are back on it.
        let limit = wasOff.map { Self.rejoinLineMeters + min(accuracy, $0.allowance) } ?? Self.leaveLineMeters + accuracy
        let progress = previous?.furthest ?? resumeAt
        let near: Nearest
        if let close = previous.flatMap({ nearPrevious(place, reversed: reversed, from: $0.furthest) }) {
            if close.meters <= limit {
                near = close
            } else {
                let other = likelyPass(place, reversed: reversed, tolerance: Self.samePlaceMeters + accuracy, progress: progress)
                near = other.meters <= limit ? other : close
            }
        } else {
            near = likelyPass(place, reversed: reversed, tolerance: Self.samePlaceMeters + accuracy, progress: progress)
        }
        let left = reversed ? near.position : lengthMeters - near.position
        let goal = reversed ? 0 : points.count - 1
        let state: FollowState = if previous?.state == .arrived,
                                    meters(from: place, toPoint: goal) <= Self.stillArrivedMeters {
            .arrived
        } else if near.meters > limit {
            .offLine
        } else if left <= Self.arrivalMeters {
            .arrived
        } else {
            .onLine
        }
        let recent = progress ?? near.position
        return FollowReadout(
            state: state,
            metersLeft: left,
            metersToLine: near.meters,
            bearingToLine: GeoMath.initialBearingDegrees(from: place, to: near.coordinate),
            furthest: reversed
                ? min(max(recent, near.position - Self.maxBacktrackMeters), near.position)
                : min(max(recent, near.position), near.position + Self.maxBacktrackMeters),
            allowance: wasOff?.allowance ?? accuracy
        )
    }

    private struct Nearest {
        let edge: Int
        let meters: Double
        let position: Double
        let coordinate: GeoCoordinate
    }

    /// The part of the line just behind and ahead of the last position, or `nil` when it is not close.
    private func nearPrevious(_ place: GeoCoordinate, reversed: Bool, from: Double) -> Nearest? {
        let low = from - (reversed ? Self.searchAheadMeters : Self.searchBehindMeters)
        let high = from + (reversed ? Self.searchBehindMeters : Self.searchAheadMeters)
        let shrink = cos(place.latitude * .pi / 180)
        var best: Nearest?
        var bestCost = Double.infinity
        for edge in lastPoint(before: low)..<points.count {
            guard positions[edge] <= high else { break }
            let near = nearest(onEdge: edge, to: place, shrink: shrink)
            let ahead = reversed ? from - near.position : near.position - from
            let cost = near.meters + abs(ahead) * (ahead < 0 ? Self.backwardCost : Self.forwardCost)
            if cost < bestCost {
                best = near
                bestCost = cost
            }
        }
        guard let settled = best.map({ settle($0, place, shrink: shrink) }), settled.meters <= Self.searchWidthMeters else {
            return nil
        }
        return settled
    }

    /// The index of the last point before `position`, or the first point.
    private func lastPoint(before position: Double) -> Int {
        var low = 0
        var high = positions.count
        while low < high {
            let middle = (low + high) / 2
            if positions[middle] < position { low = middle + 1 } else { high = middle }
        }
        return max(low - 1, 0)
    }

    /// Of the passes about as near as the nearest one, the closest to `progress` along the line. Without any progress,
    /// the first that a person going this way reaches.
    private func likelyPass(_ place: GeoCoordinate, reversed: Bool, tolerance: Double, progress: Double?) -> Nearest {
        let shrink = cos(place.latitude * .pi / 180)
        var minMeters = Double.infinity
        for edge in 0..<points.count {
            let meters = nearestMeters(onEdge: edge, to: place, shrink: shrink)
            if meters < minMeters {
                minMeters = meters
            }
        }
        let limit = minMeters + tolerance
        var selected: Nearest?
        if let progress {
            var bestProgressDelta = Double.infinity
            for edge in 0..<points.count {
                let meters = nearestMeters(onEdge: edge, to: place, shrink: shrink)
                guard meters <= limit else { continue }
                let candidate = nearest(onEdge: edge, to: place, shrink: shrink)
                let delta = abs(candidate.position - progress)
                if delta < bestProgressDelta {
                    bestProgressDelta = delta
                    selected = candidate
                }
            }
        } else if reversed {
            for edge in stride(from: points.count - 1, through: 0, by: -1) {
                if nearestMeters(onEdge: edge, to: place, shrink: shrink) <= limit {
                    selected = nearest(onEdge: edge, to: place, shrink: shrink)
                    break
                }
            }
        } else {
            for edge in 0..<points.count {
                if nearestMeters(onEdge: edge, to: place, shrink: shrink) <= limit {
                    selected = nearest(onEdge: edge, to: place, shrink: shrink)
                    break
                }
            }
        }
        return settle(selected ?? nearest(onEdge: 0, to: place, shrink: shrink), place, shrink: shrink)
    }

    /// Walks to the nearest point of this pass, which cost and tolerance may have stopped short of.
    private func settle(_ start: Nearest, _ place: GeoCoordinate, shrink: Double) -> Nearest {
        var best = start
        for step in [-1, 1] {
            var last = start
            while true {
                let next = last.edge + step
                guard points.indices.contains(next), ends[min(next, last.edge)] != min(next, last.edge) else { break }
                let near = nearest(onEdge: next, to: place, shrink: shrink)
                guard near.meters <= last.meters, abs(near.position - start.position) <= Self.samePassMeters else { break }
                if near.meters < best.meters - Self.clearlyNearerMeters { best = near }
                last = near
            }
        }
        return best
    }

    /// Distance-only flat-earth projection for zero-allocation scanning in `likelyPass`.
    private func nearestMeters(onEdge edge: Int, to place: GeoCoordinate, shrink: Double) -> Double {
        let start = points[edge]
        let end = points[ends[edge]]
        let turn = Self.shortestTurn(end.longitude - start.longitude)
        let x = Self.shortestTurn(start.longitude - place.longitude) * shrink
        let y = start.latitude - place.latitude
        let dx = turn * shrink
        let dy = end.latitude - start.latitude
        let square = dx * dx + dy * dy
        let part = square == 0 ? 0 : min(max(-(x * dx + y * dy) / square, 0), 1)
        return hypot(x + part * dx, y + part * dy) * Self.metersPerDegree
    }

    /// Flat-earth projection around the fix: exact enough at the distances where the answer matters.
    private func nearest(onEdge edge: Int, to place: GeoCoordinate, shrink: Double) -> Nearest {
        let start = points[edge]
        let end = points[ends[edge]]
        let turn = Self.shortestTurn(end.longitude - start.longitude)
        let x = Self.shortestTurn(start.longitude - place.longitude) * shrink
        let y = start.latitude - place.latitude
        let dx = turn * shrink
        let dy = end.latitude - start.latitude
        let square = dx * dx + dy * dy
        let part = square == 0 ? 0 : min(max(-(x * dx + y * dy) / square, 0), 1)
        return Nearest(
            edge: edge,
            meters: hypot(x + part * dx, y + part * dy) * Self.metersPerDegree,
            position: positions[edge] + part * (positions[ends[edge]] - positions[edge]),
            coordinate: GeoCoordinate(
                latitude: start.latitude + part * dy,
                longitude: Self.shortestTurn(start.longitude + part * turn)
            )
        )
    }

    private func meters(from place: GeoCoordinate, toPoint index: Int) -> Double {
        GeoMath.distanceMeters(from: place, to: points[index])
    }

    /// The same angle between -180 and 180, so that a line across the antimeridian stays short.
    private static func shortestTurn(_ degrees: Double) -> Double {
        degrees > 180 ? degrees - 360 : degrees < -180 ? degrees + 360 : degrees
    }
}
