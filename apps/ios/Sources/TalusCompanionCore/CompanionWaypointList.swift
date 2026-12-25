import Foundation
import TalusPackCore

/// A waypoint with its distance and direction from the viewer, when a position is known.
public struct CompanionWaypointRow: Sendable, Equatable, Identifiable {
    public let waypoint: CompanionWaypoint
    public let distanceMeters: Double?
    public let bearingDegrees: Double?
    /// `2.45 km · 048° NE`, `At position`, or the category name when no position is known.
    public let detail: String

    public var id: String { waypoint.id }
}

public enum CompanionWaypointList {
    /// Nearest first when `origin` is known, otherwise in the phone's order.
    public static func rows(
        for waypoints: [CompanionWaypoint],
        from origin: GeoCoordinate?,
        units: DistanceUnitSystem,
        limit: Int = .max
    ) -> [CompanionWaypointRow] {
        guard limit > 0 else { return [] }
        let origin = usableOrigin(origin)
        let rows = waypoints.map { row(for: $0, from: origin, units: units) }
        guard origin != nil else { return Array(rows.prefix(limit)) }
        let sorted = rows.sorted {
            ($0.distanceMeters ?? .infinity, $0.waypoint.name, $0.id) < ($1.distanceMeters ?? .infinity, $1.waypoint.name, $1.id)
        }
        return Array(sorted.prefix(limit))
    }

    public static func row(
        for waypoint: CompanionWaypoint,
        from origin: GeoCoordinate?,
        units: DistanceUnitSystem
    ) -> CompanionWaypointRow {
        guard let origin = usableOrigin(origin), hasValidPosition(waypoint.coordinate) else {
            return CompanionWaypointRow(
                waypoint: waypoint, distanceMeters: nil, bearingDegrees: nil, detail: waypoint.category.displayTitle
            )
        }
        let distance = GeoMath.distanceMeters(from: origin, to: waypoint.coordinate)
        let bearing = GeoMath.initialBearingDegrees(from: origin, to: waypoint.coordinate)
        return CompanionWaypointRow(
            waypoint: waypoint,
            distanceMeters: distance,
            bearingDegrees: bearing,
            detail: distance < 0.5
                ? "At position"
                : GeoMath.formatDistanceAndBearing(from: origin, to: waypoint.coordinate, units: units)
        )
    }

    /// `nil` unless `origin` has a real latitude and longitude, so callers never claim to know where the viewer is.
    static func usableOrigin(_ origin: GeoCoordinate?) -> GeoCoordinate? {
        origin.flatMap { hasValidPosition($0) ? $0 : nil }
    }

    /// Ignores elevation: a fix without a usable altitude still gives distance and bearing.
    private static func hasValidPosition(_ coordinate: GeoCoordinate) -> Bool {
        GeoCoordinate(latitude: coordinate.latitude, longitude: coordinate.longitude).isValid
    }

    /// Rotation in `[0, 360)` for an arrow that points at `bearing` on a device facing `heading`.
    /// Returns 0 when either angle is not a finite number.
    public static func arrowRotation(bearingDegrees: Double, headingDegrees: Double) -> Double {
        let rotation = (bearingDegrees - headingDegrees).truncatingRemainder(dividingBy: 360)
        let positive = rotation < 0 ? rotation + 360 : rotation
        // False for NaN, and for a tiny negative angle that rounds to exactly 360.
        return positive < 360 ? positive : 0
    }
}
