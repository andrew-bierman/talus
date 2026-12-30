import Foundation

/// WGS84 geographic coordinate with optional elevation in meters above mean sea level.
public struct GeoCoordinate: Sendable, Equatable, Hashable, Codable {
    public let latitude: Double
    public let longitude: Double
    public let elevationMeters: Double?

    public init(latitude: Double, longitude: Double, elevationMeters: Double? = nil) {
        self.latitude = latitude
        self.longitude = longitude
        self.elevationMeters = elevationMeters
    }

    /// Returns `true` when latitude lies within `[-90, 90]`, longitude within `[-180, 180]`, and optional elevation is finite.
    public var isValid: Bool {
        guard latitude.isFinite, longitude.isFinite,
              latitude >= -90.0, latitude <= 90.0,
              longitude >= -180.0, longitude <= 180.0
        else {
            return false
        }
        if let elevationMeters, !elevationMeters.isFinite {
            return false
        }
        return true
    }
}

/// Display unit system for offline field distance and elevation readouts.
public enum DistanceUnitSystem: String, Sendable, Equatable, Hashable, CaseIterable, Codable, Identifiable {
    case metric
    case imperial

    public var id: String { rawValue }

    public var displayTitle: String {
        switch self {
        case .metric:
            return "Metric (km / m)"
        case .imperial:
            return "Imperial (mi / ft)"
        }
    }
}

/// Eight-wind true compass sector derived from a `[0, 360)` forward azimuth.
public enum CardinalDirection: String, Sendable, Equatable, Hashable, CaseIterable, Codable {
    case north = "N"
    case northeast = "NE"
    case east = "E"
    case southeast = "SE"
    case south = "S"
    case southwest = "SW"
    case west = "W"
    case northwest = "NW"
}

/// Pure WGS84 Haversine distance and forward true azimuth helpers matching Talus web and Android readouts.
public enum GeoMath {
    /// IUGG mean Earth radius in meters (`6371.0088 km`), matching Talus web/E2E navigation math.
    public static let earthMeanRadiusMeters: Double = 6_371_008.8
    public static let metersPerMile: Double = 1_609.344
    public static let feetPerMeter: Double = 3.280839895013123

    private static let degreesToRadians: Double = .pi / 180.0
    private static let radiansToDegrees: Double = 180.0 / .pi
    private static let cardinalLookup: [CardinalDirection] = [
        .north, .northeast, .east, .southeast, .south, .southwest, .west, .northwest,
    ]

    /// Great-circle Haversine distance in meters between two WGS84 coordinates.
    public static func distanceMeters(from origin: GeoCoordinate, to destination: GeoCoordinate) -> Double {
        let lat1 = origin.latitude * degreesToRadians
        let lat2 = destination.latitude * degreesToRadians
        let deltaLat = (destination.latitude - origin.latitude) * degreesToRadians
        let deltaLon = (destination.longitude - origin.longitude) * degreesToRadians

        let sinHalfLat = sin(deltaLat * 0.5)
        let sinHalfLon = sin(deltaLon * 0.5)
        let haversine = sinHalfLat * sinHalfLat
            + cos(lat1) * cos(lat2) * sinHalfLon * sinHalfLon
        let clamped = min(1.0, max(0.0, haversine))
        let centralAngle = 2.0 * atan2(sqrt(clamped), sqrt(1.0 - clamped))
        return earthMeanRadiusMeters * centralAngle
    }

    /// Initial forward true bearing in degrees normalized to `[0.0, 360.0)` (`0°` = North, `90°` = East).
    public static func initialBearingDegrees(from origin: GeoCoordinate, to destination: GeoCoordinate) -> Double {
        if origin.latitude == destination.latitude && origin.longitude == destination.longitude {
            return 0.0
        }
        let lat1 = origin.latitude * degreesToRadians
        let lat2 = destination.latitude * degreesToRadians
        let deltaLon = (destination.longitude - origin.longitude) * degreesToRadians

        let cosLat2 = cos(lat2)
        let y = sin(deltaLon) * cosLat2
        let x = cos(lat1) * sin(lat2) - sin(lat1) * cosLat2 * cos(deltaLon)
        if abs(x) < 1e-15 && abs(y) < 1e-15 {
            return 0.0
        }
        let rawDegrees = atan2(y, x) * radiansToDegrees
        let normalized = (rawDegrees + 360.0).truncatingRemainder(dividingBy: 360.0)
        return normalized >= 360.0 ? 0.0 : normalized
    }

    /// Maps a true bearing in degrees to its nearest 8-wind cardinal compass direction.
    public static func cardinalDirection(forBearingDegrees degrees: Double) -> CardinalDirection {
        guard degrees.isFinite else { return .north }
        let normalized = ((degrees.truncatingRemainder(dividingBy: 360.0)) + 360.0)
            .truncatingRemainder(dividingBy: 360.0)
        let sector = Int(((normalized + 22.5) / 45.0).rounded(.down)) % 8
        return cardinalLookup[sector]
    }

    private static func formatFixedPositive(_ value: Double, decimals: Int) -> String {
        guard value.isFinite, value >= 0.0, value < 1e14 else {
            return String(format: decimals == 2 ? "%.2f" : "%.1f", value)
        }
        if decimals == 2 {
            let scaled = Int64((value * 100.0).rounded(.toNearestOrEven))
            let whole = scaled / 100
            let frac = scaled % 100
            let d1 = frac / 10
            let d0 = frac % 10
            return "\(whole).\(d1)\(d0)"
        }
        let scaled = Int64((value * 10.0).rounded(.toNearestOrEven))
        let whole = scaled / 10
        let frac = scaled % 10
        return "\(whole).\(frac)"
    }

    /// Formats a signed finite floating-point number with `decimals` (`0...6`) ASCII fractional digits using `.` as separator.
    public static func formatFixed(_ value: Double, decimals: Int) -> String {
        let clampedDecimals = min(max(decimals, 0), 6)
        guard value.isFinite, abs(value) < 1e11 else {
            return String(format: "%.\(clampedDecimals)f", value)
        }
        let intScale: Int64
        switch clampedDecimals {
        case 0: intScale = 1
        case 1: intScale = 10
        case 2: intScale = 100
        case 3: intScale = 1_000
        case 4: intScale = 10_000
        case 5: intScale = 100_000
        default: intScale = 1_000_000
        }
        let scaled = Int64((value * Double(intScale)).rounded(.toNearestOrEven))
        if clampedDecimals == 0 {
            return String(scaled)
        }
        let sign = scaled < 0 ? "-" : ""
        let magnitude = scaled < 0 ? -scaled : scaled
        let whole = magnitude / intScale
        let frac = magnitude % intScale
        var digits = String(frac)
        if digits.count < clampedDecimals {
            digits = String(repeating: "0", count: clampedDecimals - digits.count) + digits
        }
        return "\(sign)\(whole).\(digits)"
    }

    /// Formats a WGS84 latitude/longitude pair using POSIX decimal dots without Objective-C format bridging.
    public static func formatCoordinatePair(latitude: Double, longitude: Double, decimals: Int = 5) -> String {
        "\(formatFixed(latitude, decimals: decimals)), \(formatFixed(longitude, decimals: decimals))"
    }

    /// Formats a distance in meters for compact single-line HUD badges.
    public static func formatDistance(meters: Double, units: DistanceUnitSystem = .metric) -> String {
        let clamped = max(0.0, meters.isFinite ? meters : 0.0)
        switch units {
        case .metric:
            if clamped < 1_000.0 {
                return "\(Int(clamped.rounded())) m"
            }
            let km = clamped / 1_000.0
            return km < 10.0
                ? "\(formatFixedPositive(km, decimals: 2)) km"
                : "\(formatFixedPositive(km, decimals: 1)) km"
        case .imperial:
            let miles = clamped / metersPerMile
            if miles < 0.1 {
                let feet = Int((clamped * feetPerMeter).rounded())
                return "\(feet) ft"
            }
            return miles < 10.0
                ? "\(formatFixedPositive(miles, decimals: 2)) mi"
                : "\(formatFixedPositive(miles, decimals: 1)) mi"
        }
    }

    /// Formats an elevation or ascent value in meters using `m` or `ft`.
    public static func formatElevation(meters: Double, units: DistanceUnitSystem = .metric) -> String {
        // Imported GPX elevations can be any finite number, and integer conversion traps on values out of range.
        // Clamped feet need `Int64`: `Int` is 32 bits on some Apple Watch models.
        let clamped = meters.isFinite ? min(max(meters, -1e9), 1e9) : 0.0
        switch units {
        case .metric:
            return "\(Int64(clamped.rounded())) m"
        case .imperial:
            return "\(Int64((clamped * feetPerMeter).rounded())) ft"
        }
    }

    /// Formats a true bearing as a zero-padded 3-digit azimuth and cardinal sector (e.g. `048° NE`).
    public static func formatBearing(degrees: Double) -> String {
        guard degrees.isFinite else { return "000° N" }
        let normalized = ((degrees.truncatingRemainder(dividingBy: 360.0)) + 360.0)
            .truncatingRemainder(dividingBy: 360.0)
        let roundedDegrees = Int(normalized.rounded()) % 360
        let cardinal = cardinalDirection(forBearingDegrees: Double(roundedDegrees))
        let d2 = roundedDegrees / 100
        let d1 = (roundedDegrees / 10) % 10
        let d0 = roundedDegrees % 10
        return "\(d2)\(d1)\(d0)° \(cardinal.rawValue)"
    }

    /// Formats combined distance and initial true bearing between `origin` and `destination` (e.g. `2.45 km · 048° NE`).
    public static func formatDistanceAndBearing(
        from origin: GeoCoordinate,
        to destination: GeoCoordinate,
        units: DistanceUnitSystem = .metric
    ) -> String {
        let distance = distanceMeters(from: origin, to: destination)
        let bearing = initialBearingDegrees(from: origin, to: destination)
        return "\(formatDistance(meters: distance, units: units)) · \(formatBearing(degrees: bearing))"
    }
}
