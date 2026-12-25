import Foundation

public enum TripPackConstants {
    public static let manifestFileName = "manifest.json"
    public static let mapFileName = "map.pmtiles"
    public static let searchFileName = "search.sqlite"
    public static let maxManifestBytes = 64 * 1024
    public static let supportedVersion = 1
}

public enum PackError: Error, LocalizedError, Sendable, Equatable {
    case invalidManifestURL(String)
    case manifestTooLarge
    case invalidManifest(String)
    case invalidBounds([Double])
    case destinationAlreadyExists(String)
    case stagingConflict(String)
    case partialLockBusy(String)
    case nonRegularFile(String)
    case checksumMismatch(fileName: String, expectedBytes: Int64, actualBytes: Int64, expectedSHA256: String, actualSHA256: String)
    case transferFailed(String)
    case invalidPMTilesArchive(String)
    case activePackCorrupted(String)
    case packNotFound(String)
    case cannotRemoveActivePack(String)
    case insufficientStorage(requiredBytes: Int64, availableBytes: Int64)

    public var errorDescription: String? {
        switch self {
        case .invalidManifestURL(let value):
            return "Expected an HTTP(S) trip pack manifest URL, got \(value)."
        case .manifestTooLarge:
            return "Trip pack manifest exceeds 64 KiB."
        case .invalidManifest(let detail):
            return "Invalid trip pack manifest: \(detail)."
        case .invalidBounds:
            return "Bounds must be west,south,east,north in WGS84."
        case .destinationAlreadyExists(let path):
            return "Trip pack destination already exists: \(path)."
        case .stagingConflict(let detail):
            return detail
        case .partialLockBusy(let path):
            return "Partial trip pack is locked by another process: \(path)."
        case .nonRegularFile(let name):
            return "\(name) must be a regular file."
        case .checksumMismatch(let name, _, _, _, _):
            return "Checksum or file size mismatch: \(name)."
        case .transferFailed(let detail):
            return detail
        case .invalidPMTilesArchive(let detail):
            return detail
        case .activePackCorrupted(let detail):
            return "Active trip pack is incomplete or corrupted: \(detail)."
        case .packNotFound(let versionID):
            return "Installed trip pack not found: \(versionID)."
        case .cannotRemoveActivePack:
            return "Switch to another pack before removing the active trip pack."
        case .insufficientStorage(let required, let available):
            return "Not enough free space for this trip pack: \(Self.megabytes(required)) needed, \(Self.megabytes(available)) available."
        }
    }

    private static func megabytes(_ bytes: Int64) -> String {
        String(format: "%.1f MB", Double(bytes) / 1_000_000.0)
    }
}

/// File entry within `manifest.json` (`map.pmtiles` or `search.sqlite`).
public struct PackFile: Sendable, Equatable, Hashable, Codable {
    public let name: String
    public let bytes: Int64
    public let sha256: String

    public init(name: String, bytes: Int64, sha256: String) throws {
        guard !name.isEmpty,
              !name.contains("/"),
              !name.contains("\\"),
              name != ".",
              name != "..",
              bytes > 0,
              SHA256Digest.isValidLowercaseHex(sha256)
        else {
            throw PackError.invalidManifest("invalid trip pack file metadata for \(name)")
        }
        self.name = name
        self.bytes = bytes
        self.sha256 = sha256
    }

    enum CodingKeys: String, CodingKey {
        case name
        case bytes
        case sha256
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let name = try container.decode(String.self, forKey: .name)
        let bytes = try container.decode(Int64.self, forKey: .bytes)
        let sha256 = try container.decode(String.self, forKey: .sha256)
        try self.init(name: name, bytes: bytes, sha256: sha256)
    }

    public var etag: String {
        "\"\(sha256)\""
    }
}

/// Point-of-interest rights and count recorded in `manifest.json`.
public struct PackPlacesMetadata: Sendable, Equatable, Hashable, Codable {
    public let count: Int
    public let source: String
    public let license: String
    public let attribution: String

    public init(count: Int, source: String, license: String = "", attribution: String = "") throws {
        guard count > 0, TalusURLValidator.isWebURL(source) else {
            throw PackError.invalidManifest("invalid places metadata")
        }
        self.count = count
        self.source = source
        self.license = license
        self.attribution = attribution
    }

    enum CodingKeys: String, CodingKey {
        case count
        case source
        case license
        case attribution
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let count = try container.decode(Int.self, forKey: .count)
        let source = try container.decode(String.self, forKey: .source)
        let license = try container.decodeIfPresent(String.self, forKey: .license) ?? ""
        let attribution = try container.decodeIfPresent(String.self, forKey: .attribution) ?? ""
        try self.init(count: count, source: source, license: license, attribution: attribution)
    }
}

/// Trip pack v1 manifest matching `packManifest` and `decodePackManifest` in Talus `pack.go` / `transfer.go`.
public struct TripPackManifest: Sendable, Equatable, Codable {
    public let version: Int
    public let map: LibraryEntry
    public let files: [PackFile]
    public let places: PackPlacesMetadata

    public init(
        version: Int = TripPackConstants.supportedVersion,
        map: LibraryEntry,
        files: [PackFile],
        places: PackPlacesMetadata
    ) throws {
        guard version == TripPackConstants.supportedVersion else {
            throw PackError.invalidManifest("unsupported version \(version)")
        }
        guard files.count == 2,
              files[0].name == TripPackConstants.mapFileName,
              files[1].name == TripPackConstants.searchFileName
        else {
            throw PackError.invalidManifest("expected map.pmtiles and search.sqlite")
        }
        guard map.format == nil || map.format?.isEmpty == true else {
            throw PackError.invalidManifest("trip pack basemap must be PMTiles")
        }
        guard map.bytes == files[0].bytes, map.sha256 == files[0].sha256 else {
            throw PackError.invalidManifest("map metadata does not match map.pmtiles")
        }
        guard map.id.isEmpty || map.id == map.sha256 else {
            throw PackError.invalidManifest("map ID does not match map SHA-256")
        }
        guard !map.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw PackError.invalidManifest("map title is required")
        }
        guard map.bounds != nil else {
            throw PackError.invalidManifest("map coverage bounds are required")
        }
        guard SHA256Digest.isValidLowercaseHex(map.sha256), map.bytes > 0 else {
            throw PackError.invalidManifest("invalid map digest or byte count")
        }
        guard !files[0].bytes.addingReportingOverflow(files[1].bytes).overflow else {
            throw PackError.invalidManifest("trip pack file sizes are out of range")
        }
        self.version = version
        self.map = map
        self.files = files
        self.places = places
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let version = try container.decode(Int.self, forKey: .version)
        let map = try container.decode(LibraryEntry.self, forKey: .map)
        let files = try container.decode([PackFile].self, forKey: .files)
        let places = try container.decode(PackPlacesMetadata.self, forKey: .places)
        try self.init(version: version, map: map, files: files, places: places)
    }

    /// Decodes and validates a trip-pack manifest enforcing the 64 KiB limit from `transfer.go`.
    public static func decode(from data: Data) throws -> TripPackManifest {
        guard data.count <= TripPackConstants.maxManifestBytes else {
            throw PackError.manifestTooLarge
        }
        let decoder = JSONDecoder()
        do {
            return try decoder.decode(TripPackManifest.self, from: data)
        } catch let error as PackError {
            throw error
        } catch {
            throw PackError.invalidManifest(error.localizedDescription)
        }
    }

    public func canonicalJSONData() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(self)
    }

    public var mapFile: PackFile {
        files[0]
    }

    public var searchFile: PackFile {
        files[1]
    }

    public var totalBytes: Int64 {
        files.reduce(0) { $0 + $1.bytes }
    }

    public var combinedAttribution: String {
        let mapCredit = map.attribution.trimmingCharacters(in: .whitespacesAndNewlines)
        let placesCredit = places.attribution.trimmingCharacters(in: .whitespacesAndNewlines)
        if mapCredit.isEmpty { return placesCredit }
        if placesCredit.isEmpty || mapCredit.contains(placesCredit) { return mapCredit }
        return "\(mapCredit) · \(placesCredit)"
    }
}
