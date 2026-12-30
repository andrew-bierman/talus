import Foundation

/// A WGS84 geographic bounding box encoded as `[west, south, east, north]`.
public struct BoundingBox: Sendable, Equatable, Hashable, Codable {
    public let west: Double
    public let south: Double
    public let east: Double
    public let north: Double

    public init(west: Double, south: Double, east: Double, north: Double) throws {
        guard west.isFinite, south.isFinite, east.isFinite, north.isFinite,
              west >= -180.0, east <= 180.0,
              south >= -90.0, north <= 90.0,
              west <= east, south <= north
        else {
            throw PackError.invalidBounds([west, south, east, north])
        }
        self.west = west
        self.south = south
        self.east = east
        self.north = north
    }

    public init(coordinates: [Double]) throws {
        guard coordinates.count == 4 else {
            throw PackError.invalidBounds(coordinates)
        }
        try self.init(
            west: coordinates[0],
            south: coordinates[1],
            east: coordinates[2],
            north: coordinates[3]
        )
    }

    /// Parses a comma-delimited `west,south,east,north` string matching `talus pack find -bbox`.
    public static func parse(_ value: String) throws -> BoundingBox {
        let parts = value.split(separator: ",", omittingEmptySubsequences: false)
        guard parts.count == 4 else {
            throw PackError.invalidBounds([])
        }
        var numbers: [Double] = []
        numbers.reserveCapacity(4)
        for part in parts {
            guard let parsed = Double(part) else {
                throw PackError.invalidBounds([])
            }
            numbers.append(parsed)
        }
        return try BoundingBox(coordinates: numbers)
    }

    public var coordinates: [Double] {
        [west, south, east, north]
    }

    public var centerLongitude: Double {
        (west + east) / 2.0
    }

    public var centerLatitude: Double {
        (south + north) / 2.0
    }

    public var longitudeSpan: Double {
        max(east - west, 0.0001)
    }

    public var latitudeSpan: Double {
        max(north - south, 0.0001)
    }

    public var queryValue: String {
        "\(west),\(south),\(east),\(north)"
    }

    public func contains(longitude: Double, latitude: Double) -> Bool {
        longitude >= west && longitude <= east && latitude >= south && latitude <= north
    }

    public func intersects(_ other: BoundingBox) -> Bool {
        west <= other.east && east >= other.west && south <= other.north && north >= other.south
    }

    public init(from decoder: any Decoder) throws {
        var container = try decoder.unkeyedContainer()
        var values: [Double] = []
        values.reserveCapacity(4)
        while !container.isAtEnd {
            if values.count == 4 {
                throw DecodingError.dataCorruptedError(
                    in: container,
                    debugDescription: "Bounds must contain exactly 4 WGS84 numbers."
                )
            }
            values.append(try container.decode(Double.self))
        }
        guard values.count == 4 else {
            throw DecodingError.dataCorruptedError(
                in: container,
                debugDescription: "Bounds must contain exactly 4 WGS84 numbers."
            )
        }
        do {
            try self.init(coordinates: values)
        } catch {
            throw DecodingError.dataCorruptedError(
                in: container,
                debugDescription: "Invalid WGS84 bounds: \(values)"
            )
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.unkeyedContainer()
        try container.encode(west)
        try container.encode(south)
        try container.encode(east)
        try container.encode(north)
    }
}

/// Validates HTTP(S) URLs using the same rules as `webURL` in Talus `main.go`.
public enum TalusURLValidator {
    public static func validatedWebURL(_ rawValue: String) -> URL? {
        let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let components = URLComponents(string: trimmed),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = components.host,
              !host.isEmpty,
              components.user == nil,
              components.password == nil,
              components.fragment == nil,
              let url = components.url
        else {
            return nil
        }
        return url
    }

    public static func isWebURL(_ rawValue: String) -> Bool {
        validatedWebURL(rawValue) != nil
    }
}
