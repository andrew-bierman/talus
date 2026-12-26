import Foundation

public enum FollowState: Sendable, Equatable {
    case onLine, offLine, arrived
}

/// Positions count meters from the first point, whichever way the line is followed. Gaps have no length.
public struct FollowReadout: Sendable, Equatable {
    public let state: FollowState
    public let metersLeft: Double
    public let metersToLine: Double
    public let bearingToLine: Double
    let position: Double
    /// The most advanced recent position. It tells the way back from the way out when both are close.
    let furthest: Double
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

    public func follow(
        _ place: GeoCoordinate,
        accuracyMeters: Double,
        reversed: Bool,
        previous: FollowReadout?
    ) -> FollowReadout {
        let allowance = min(max(accuracyMeters, 0), Self.maxAccuracyAllowanceMeters)
        let near = previous.flatMap { nearPrevious(place, reversed: reversed, from: $0.furthest) }
            ?? firstPass(place, reversed: reversed, tolerance: Self.samePlaceMeters + allowance)
        let left = reversed ? near.position : lengthMeters - near.position
        let goal = reversed ? 0 : points.count - 1
        let limit = allowance + (previous?.state == .offLine ? Self.rejoinLineMeters : Self.leaveLineMeters)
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
        let recent = previous?.furthest ?? near.position
        return FollowReadout(
            state: state,
            metersLeft: left,
            metersToLine: near.meters,
            bearingToLine: GeoMath.initialBearingDegrees(from: place, to: near.coordinate),
            position: near.position,
            furthest: reversed
                ? min(max(recent, near.position - Self.maxBacktrackMeters), near.position)
                : min(max(recent, near.position), near.position + Self.maxBacktrackMeters)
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
        var best: Nearest?
        var bestCost = Double.infinity
        for edge in lastPoint(before: low)..<points.count {
            guard positions[edge] <= high else { break }
            let near = nearest(onEdge: edge, to: place)
            let ahead = reversed ? from - near.position : near.position - from
            let cost = near.meters + abs(ahead) * (ahead < 0 ? Self.backwardCost : Self.forwardCost)
            if cost < bestCost {
                best = near
                bestCost = cost
            }
        }
        guard let settled = best.map({ settle($0, place) }), settled.meters <= Self.searchWidthMeters else { return nil }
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

    /// Of the passes about as near as the nearest one, the first that a person going this way reaches.
    private func firstPass(_ place: GeoCoordinate, reversed: Bool, tolerance: Double) -> Nearest {
        let all = points.indices.map { nearest(onEdge: $0, to: place) }
        let limit = all.reduce(.infinity) { min($0, $1.meters) } + tolerance
        let isClose: (Nearest) -> Bool = { $0.meters <= limit }
        return settle((reversed ? all.last(where: isClose) : all.first(where: isClose)) ?? all[0], place)
    }

    /// Walks to the nearest point of this pass, which cost and tolerance may have stopped short of.
    private func settle(_ start: Nearest, _ place: GeoCoordinate) -> Nearest {
        var best = start
        for step in [-1, 1] {
            while true {
                let next = best.edge + step
                guard points.indices.contains(next), ends[min(next, best.edge)] != min(next, best.edge) else { break }
                let near = nearest(onEdge: next, to: place)
                guard near.meters <= best.meters else { break }
                best = near
            }
        }
        return best
    }

    /// Flat-earth projection around the fix: exact enough at the distances where the answer matters.
    private func nearest(onEdge edge: Int, to place: GeoCoordinate) -> Nearest {
        let start = points[edge]
        let end = points[ends[edge]]
        let metersPerDegree = Double.pi / 180 * GeoMath.earthMeanRadiusMeters
        let shrink = cos(place.latitude * .pi / 180)
        let turn = Self.shortestTurn(end.longitude - start.longitude)
        let x = Self.shortestTurn(start.longitude - place.longitude) * shrink
        let y = start.latitude - place.latitude
        let dx = turn * shrink
        let dy = end.latitude - start.latitude
        let square = dx * dx + dy * dy
        let part = square == 0 ? 0 : min(max(-(x * dx + y * dy) / square, 0), 1)
        return Nearest(
            edge: edge,
            meters: hypot(x + part * dx, y + part * dy) * metersPerDegree,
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
