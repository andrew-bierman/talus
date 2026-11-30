import Foundation

/// Archive or overlay entry matching `components.schemas.Entry` in `talus openapi`.
public struct LibraryEntry: Sendable, Equatable, Hashable, Codable, Identifiable {
    public let format: String?
    public let id: String
    public let title: String
    public let source: String
    public let attribution: String
    public let license: String
    public let bytes: Int64
    public let sha256: String
    public let bounds: BoundingBox?

    public init(
        format: String? = nil,
        id: String,
        title: String,
        source: String,
        attribution: String,
        license: String,
        bytes: Int64,
        sha256: String,
        bounds: BoundingBox?
    ) {
        self.format = format
        self.id = id
        self.title = title
        self.source = source
        self.attribution = attribution
        self.license = license
        self.bytes = bytes
        self.sha256 = sha256
        self.bounds = bounds
    }

    public var isGeoJSONOverlay: Bool {
        format?.lowercased() == "geojson"
    }

    public var isPMTilesArchive: Bool {
        format == nil || format?.isEmpty == true || format?.lowercased() == "pmtiles"
    }
}

/// Library inventory matching `components.schemas.Inventory` (`GET /api/library`).
public struct LibraryInventory: Sendable, Equatable, Codable {
    public let entries: [LibraryEntry]
    public let unavailable: [String]
    public let services: [String: String]

    public init(
        entries: [LibraryEntry] = [],
        unavailable: [String] = [],
        services: [String: String] = [:]
    ) {
        self.entries = entries
        self.unavailable = unavailable
        self.services = services
    }

    enum CodingKeys: String, CodingKey {
        case entries
        case unavailable
        case services
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        guard container.contains(.entries),
              container.contains(.unavailable),
              container.contains(.services)
        else {
            throw DecodingError.dataCorrupted(
                DecodingError.Context(
                    codingPath: decoder.codingPath,
                    debugDescription: "Inventory requires entries, unavailable, and services keys."
                )
            )
        }
        self.entries = try container.decode([LibraryEntry]?.self, forKey: .entries) ?? []
        self.unavailable = try container.decode([String]?.self, forKey: .unavailable) ?? []
        self.services = try container.decode([String: String].self, forKey: .services)
    }

    /// Resolves the advertised `PACK` manifest endpoint (or `/trip-pack/manifest.json` fallback) against `baseURL`.
    public func tripPackManifestURL(relativeTo baseURL: URL) -> URL? {
        let advertised = services["PACK"] ?? "/trip-pack/manifest.json"
        if let absolute = TalusURLValidator.validatedWebURL(advertised) {
            return absolute
        }
        guard let resolved = URL(string: advertised, relativeTo: baseURL)?.absoluteURL else {
            return nil
        }
        return TalusURLValidator.validatedWebURL(resolved.absoluteString)
    }
}

/// Readiness status matching `components.schemas.HealthResponseBody` (`GET /health`).
public struct HealthStatus: Sendable, Equatable, Codable {
    public let status: String

    public init(status: String) {
        self.status = status
    }

    public var isReady: Bool {
        status == "ready"
    }
}

/// Field-level validation error matching `components.schemas.ErrorDetail` in `talus openapi`.
public struct ProblemErrorDetail: Sendable, Equatable, Codable {
    public let location: String?
    public let message: String?
    public let valueDescription: String?

    public init(location: String? = nil, message: String? = nil, valueDescription: String? = nil) {
        self.location = location
        self.message = message
        self.valueDescription = valueDescription
    }

    enum CodingKeys: String, CodingKey {
        case location
        case message
        case value
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.location = try container.decodeIfPresent(String.self, forKey: .location)
        self.message = try container.decodeIfPresent(String.self, forKey: .message)
        if let text = try? container.decodeIfPresent(String.self, forKey: .value) {
            self.valueDescription = text
        } else if let intVal = try? container.decodeIfPresent(Int64.self, forKey: .value) {
            self.valueDescription = String(intVal)
        } else if let doubleVal = try? container.decodeIfPresent(Double.self, forKey: .value) {
            self.valueDescription = String(doubleVal)
        } else if let boolVal = try? container.decodeIfPresent(Bool.self, forKey: .value) {
            self.valueDescription = String(boolVal)
        } else {
            self.valueDescription = nil
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(location, forKey: .location)
        try container.encodeIfPresent(message, forKey: .message)
        try container.encodeIfPresent(valueDescription, forKey: .value)
    }
}

/// RFC 9457 `application/problem+json` response matching `components.schemas.ErrorModel` in `talus openapi`.
public struct ProblemDetails: Sendable, Equatable, Codable {
    public let type: String?
    public let title: String?
    public let status: Int?
    public let detail: String?
    public let instance: String?
    public let errors: [ProblemErrorDetail]?

    public init(
        type: String? = nil,
        title: String? = nil,
        status: Int? = nil,
        detail: String? = nil,
        instance: String? = nil,
        errors: [ProblemErrorDetail]? = nil
    ) {
        self.type = type
        self.title = title
        self.status = status
        self.detail = detail
        self.instance = instance
        self.errors = errors
    }
}
