import Foundation
#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#endif

/// Errors emitted by offline waypoint persistence and GPX 1.1 recording/import stores.
public enum NavigationStoreError: Error, LocalizedError, Sendable, Equatable {
    case invalidCoordinate(latitude: Double, longitude: Double)
    case emptyName
    case waypointNotFound(String)
    case trackNotFound(String)
    case recordingAlreadyActive
    case noActiveRecording
    case invalidGPXDocument(String)
    case tooMany(String, limit: Int)
    case storageFailure(String)
    case damagedWaypointFile

    public var errorDescription: String? {
        switch self {
        case .invalidCoordinate(let lat, let lon):
            return String(format: "Invalid WGS84 coordinates (%.4f, %.4f).", lat, lon)
        case .emptyName:
            return "Name cannot be empty."
        case .waypointNotFound(let id):
            return "Saved waypoint not found: \(id)."
        case .trackNotFound(let id):
            return "Recorded GPX track not found: \(id)."
        case .recordingAlreadyActive:
            return "A GPX track recording is already active."
        case .noActiveRecording:
            return "No active GPX track recording to finish."
        case .invalidGPXDocument(let detail):
            return "Invalid GPX 1.1 file: \(detail)."
        case .tooMany(let what, let limit):
            return "This GPX file has more than \(limit.formatted(.number.locale(Locale(identifier: "en_US")))) \(what)."
        case .storageFailure(let detail):
            return "Could not save offline navigation data: \(detail)."
        case .damagedWaypointFile:
            return "Saved waypoints could not be read. The damaged file is kept; pinning a new waypoint recovers what is readable."
        }
    }
}

/// Offline field waypoint categories matching Talus server (`userdata.go`), web, and Android clients.
public enum WaypointCategory: String, Sendable, Equatable, Hashable, CaseIterable, Codable, Identifiable {
    case camp
    case trailhead
    case water
    case hazard
    case fuel
    case pass

    public var id: String { rawValue }

    public var displayTitle: String {
        switch self {
        case .camp:
            return "Camp"
        case .trailhead:
            return "Trailhead"
        case .water:
            return "Water"
        case .hazard:
            return "Hazard"
        case .fuel:
            return "Fuel"
        case .pass:
            return "Pass"
        }
    }

    public var systemImageName: String {
        switch self {
        case .camp:
            return "tent.fill"
        case .trailhead:
            return "figure.hiking"
        case .water:
            return "drop.fill"
        case .hazard:
            return "exclamationmark.triangle.fill"
        case .fuel:
            return "fuelpump.fill"
        case .pass:
            return "mountain.2.fill"
        }
    }

    /// Maps an arbitrary OSM place category or GPX `<type>` label to the closest field waypoint category.
    public static func inferred(from rawCategory: String) -> WaypointCategory {
        let token = rawCategory.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let exact = WaypointCategory(rawValue: token) {
            return exact
        }
        if token.contains("camp") || token.contains("hut") || token.contains("shelter") || token.contains("biv") {
            return .camp
        }
        if token.contains("pass") || token.contains("saddle") || token.contains("peak") || token.contains("alpine") {
            return .pass
        }
        if token.contains("water") || token.contains("spring") || token.contains("lake") || token.contains("harbour") || token.contains("river") {
            return .water
        }
        if token.contains("fuel") || token.contains("gas") || token.contains("station") {
            return .fuel
        }
        if token.contains("hazard") || token.contains("danger") || token.contains("closure") || token.contains("avalanche") {
            return .hazard
        }
        return .trailhead
    }
}

/// Pinned offline field waypoint persisted locally on device and exportable as GPX 1.1 `<wpt>`.
public struct FieldWaypoint: Sendable, Equatable, Hashable, Codable, Identifiable {
    public let id: String
    public var name: String
    public var category: WaypointCategory
    public var notes: String
    public let latitude: Double
    public let longitude: Double
    public let elevationMeters: Double?
    public let createdAt: Date

    public init(
        id: String = UUID().uuidString.lowercased(),
        name: String,
        category: WaypointCategory,
        notes: String = "",
        latitude: Double,
        longitude: Double,
        elevationMeters: Double? = nil,
        createdAt: Date = Date()
    ) throws {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else {
            throw NavigationStoreError.emptyName
        }
        let coord = GeoCoordinate(latitude: latitude, longitude: longitude, elevationMeters: elevationMeters)
        guard coord.isValid else {
            throw NavigationStoreError.invalidCoordinate(latitude: latitude, longitude: longitude)
        }
        self.id = id
        self.name = trimmedName
        self.category = category
        self.notes = notes.trimmingCharacters(in: .whitespacesAndNewlines)
        self.latitude = latitude
        self.longitude = longitude
        self.elevationMeters = elevationMeters
        self.createdAt = createdAt
    }

    public var coordinate: GeoCoordinate {
        GeoCoordinate(latitude: latitude, longitude: longitude, elevationMeters: elevationMeters)
    }
}

private struct WaypointFileIdentity: Equatable {
    let dev: UInt64
    let ino: UInt64
    let size: Int64
    let mtimeSec: Int64
    let mtimeNsec: Int64
    let ctimeSec: Int64
    let ctimeNsec: Int64

    static func read(atPath path: String) -> WaypointFileIdentity? {
        let fd = open(path, O_RDONLY)
        guard fd >= 0 else { return nil }
        defer { close(fd) }
        var st = stat()
        guard fstat(fd, &st) == 0 else { return nil }
        #if canImport(Darwin)
        let mSec = Int64(truncatingIfNeeded: st.st_mtimespec.tv_sec)
        let mNsec = Int64(truncatingIfNeeded: st.st_mtimespec.tv_nsec)
        let cSec = Int64(truncatingIfNeeded: st.st_ctimespec.tv_sec)
        let cNsec = Int64(truncatingIfNeeded: st.st_ctimespec.tv_nsec)
        #else
        let mSec = Int64(truncatingIfNeeded: st.st_mtim.tv_sec)
        let mNsec = Int64(truncatingIfNeeded: st.st_mtim.tv_nsec)
        let cSec = Int64(truncatingIfNeeded: st.st_ctim.tv_sec)
        let cNsec = Int64(truncatingIfNeeded: st.st_ctim.tv_nsec)
        #endif
        return WaypointFileIdentity(
            dev: UInt64(truncatingIfNeeded: st.st_dev),
            ino: UInt64(truncatingIfNeeded: st.st_ino),
            size: Int64(truncatingIfNeeded: st.st_size),
            mtimeSec: mSec,
            mtimeNsec: mNsec,
            ctimeSec: cSec,
            ctimeNsec: cNsec
        )
    }
}

/// Concurrency-safe local store persisting field waypoints via atomic `.pending` + `fsync` + `rename`.
public actor FieldWaypointStore {
    public let directoryURL: URL
    private let encoder: JSONEncoder
    private let decoder: JSONDecoder
    private var cachedIdentity: WaypointFileIdentity?
    private var cachedWaypoints: [FieldWaypoint]?

    private static let storeFileName = "waypoints.json"
    private static let pendingFileName = ".waypoints.json.pending"

    public init(directoryURL: URL) {
        self.directoryURL = directoryURL.standardizedFileURL
        self.encoder = Self.makeEncoder()
        self.decoder = Self.makeDecoder()
    }

    public var waypointsFileURL: URL {
        directoryURL.appendingPathComponent(Self.storeFileName, isDirectory: false)
    }

    /// Loads all saved waypoints ordered newest-first, throwing `damagedWaypointFile` when the file is unreadable.
    public func listWaypoints() throws -> [FieldWaypoint] {
        guard FileManager.default.fileExists(atPath: waypointsFileURL.path) else {
            cachedIdentity = nil
            cachedWaypoints = nil
            return []
        }
        let path = waypointsFileURL.path
        let beforeIdentity = WaypointFileIdentity.read(atPath: path)
        if let beforeIdentity,
           cachedIdentity == beforeIdentity,
           let cachedWaypoints
        {
            return cachedWaypoints
        }
        let data = try Data(contentsOf: waypointsFileURL)
        guard let decoded = try? decoder.decode([FieldWaypoint].self, from: data) else {
            cachedIdentity = nil
            cachedWaypoints = nil
            throw NavigationStoreError.damagedWaypointFile
        }
        let sorted = Self.sortedWaypoints(decoded)
        if let beforeIdentity, WaypointFileIdentity.read(atPath: path) == beforeIdentity {
            cachedIdentity = beforeIdentity
            cachedWaypoints = sorted
        } else {
            cachedIdentity = nil
            cachedWaypoints = nil
        }
        return sorted
    }

    /// Pins and atomically persists a new offline waypoint.
    @discardableResult
    public func addWaypoint(
        name: String,
        category: WaypointCategory,
        notes: String = "",
        latitude: Double,
        longitude: Double,
        elevationMeters: Double? = nil,
        createdAt: Date = Date()
    ) throws -> FieldWaypoint {
        let waypoint = try FieldWaypoint(
            name: name,
            category: category,
            notes: notes,
            latitude: latitude,
            longitude: longitude,
            elevationMeters: elevationMeters,
            createdAt: createdAt
        )
        try addWaypoints([waypoint])
        return waypoint
    }

    /// Adds every waypoint, or none when they cannot be written.
    public func addWaypoints(_ added: [FieldWaypoint]) throws {
        let current: [FieldWaypoint]
        do {
            current = try listWaypoints()
        } catch NavigationStoreError.damagedWaypointFile {
            current = try recoverDamagedFile()
        }
        try saveAll(added + current)
    }

    /// Updates a saved waypoint's name, category, or notes atomically in place.
    @discardableResult
    public func updateWaypoint(
        id: String,
        name: String? = nil,
        category: WaypointCategory? = nil,
        notes: String? = nil
    ) throws -> FieldWaypoint {
        var current = try listWaypoints()
        guard let index = current.firstIndex(where: { $0.id == id }) else {
            throw NavigationStoreError.waypointNotFound(id)
        }
        let existing = current[index]
        let updated = try FieldWaypoint(
            id: existing.id,
            name: name ?? existing.name,
            category: category ?? existing.category,
            notes: notes ?? existing.notes,
            latitude: existing.latitude,
            longitude: existing.longitude,
            elevationMeters: existing.elevationMeters,
            createdAt: existing.createdAt
        )
        current[index] = updated
        try saveAll(current)
        return updated
    }

    /// Removes a saved waypoint by identifier.
    public func removeWaypoint(id: String) throws {
        var current = try listWaypoints()
        guard let index = current.firstIndex(where: { $0.id == id }) else {
            throw NavigationStoreError.waypointNotFound(id)
        }
        current.remove(at: index)
        try saveAll(current)
    }

    /// Exports all stored waypoints (and optional tracks) to an atomic `.gpx` file URL suitable for `ShareLink`.
    public func exportGPXFile(
        to exportDirectoryURL: URL,
        tracks: [GPXTrack] = [],
        fileName: String = "talus-field-export.gpx"
    ) throws -> URL {
        let cleanDir = exportDirectoryURL.standardizedFileURL
        try FileManager.default.createDirectory(at: cleanDir, withIntermediateDirectories: true)
        let waypoints = try listWaypoints()
        let document = GPXDocument(waypoints: waypoints, tracks: tracks)
        let xmlData = document.serializeXMLData()
        let safeName = Self.sanitizedGPXFileName(fileName)
        let targetURL = cleanDir.appendingPathComponent(safeName, isDirectory: false)
        try PackDownloader.writeSyncedFileAtomically(
            data: xmlData,
            pendingName: ".\(safeName).pending",
            targetURL: targetURL,
            in: cleanDir
        )
        return targetURL
    }

    /// Copies the damaged file aside, then returns the entries that still decode so new waypoints can be saved.
    private func recoverDamagedFile() throws -> [FieldWaypoint] {
        cachedIdentity = nil
        cachedWaypoints = nil
        let backupURL = directoryURL.appendingPathComponent(
            "waypoints-damaged-\(UUID().uuidString.lowercased()).json",
            isDirectory: false
        )
        try FileManager.default.copyItem(at: waypointsFileURL, to: backupURL)
        let data = try Data(contentsOf: waypointsFileURL)
        let entries = (try? decoder.decode([RecoverableWaypoint].self, from: data)) ?? []
        return entries.compactMap(\.waypoint).filter(\.coordinate.isValid)
    }

    private struct RecoverableWaypoint: Decodable {
        let waypoint: FieldWaypoint?

        init(from decoder: any Decoder) throws {
            waypoint = try? FieldWaypoint(from: decoder)
        }
    }

    private func saveAll(_ waypoints: [FieldWaypoint]) throws {
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        let sorted = Self.sortedWaypoints(waypoints)
        let data = try encoder.encode(sorted)
        try PackDownloader.writeSyncedFileAtomically(
            data: data,
            pendingName: Self.pendingFileName,
            targetURL: waypointsFileURL,
            in: directoryURL
        )
        if let identity = WaypointFileIdentity.read(atPath: waypointsFileURL.path) {
            cachedIdentity = identity
            cachedWaypoints = sorted
        } else {
            cachedIdentity = nil
            cachedWaypoints = nil
        }
    }

    private static func sortedWaypoints(_ waypoints: [FieldWaypoint]) -> [FieldWaypoint] {
        waypoints.sorted { lhs, rhs in
            if lhs.createdAt != rhs.createdAt {
                return lhs.createdAt > rhs.createdAt
            }
            return lhs.id < rhs.id
        }
    }

    private static func sanitizedGPXFileName(_ raw: String) -> String {
        let base = raw
            .replacingOccurrences(of: "/", with: "-")
            .replacingOccurrences(of: "\\", with: "-")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if base.isEmpty {
            return "talus-field-export.gpx"
        }
        return base.lowercased().hasSuffix(".gpx") ? base : "\(base).gpx"
    }

    private static func makeEncoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .prettyPrinted]
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }

    private static func makeDecoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }
}
