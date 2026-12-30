import Foundation
#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#elseif canImport(Musl)
import Musl
#endif

private struct PackManifestIdentity: Equatable, Sendable {
    let dev: UInt64
    let ino: UInt64
    let size: Int64
    let mtimeSec: Int64
    let mtimeNsec: Int64
    let ctimeSec: Int64
    let ctimeNsec: Int64

    static func read(atPath path: String) -> PackManifestIdentity? {
        let fd = open(path, O_RDONLY)
        guard fd >= 0 else { return nil }
        defer { _ = close(fd) }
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
        return PackManifestIdentity(
            dev: UInt64(truncatingIfNeeded: st.st_dev),
            ino: UInt64(truncatingIfNeeded: st.st_ino),
            size: Int64(truncatingIfNeeded: st.st_size),
            mtimeSec: mSec,
            mtimeNsec: mNsec,
            ctimeSec: cSec,
            ctimeNsec: cNsec
        )
    }

    static func regularFileSize(atPath path: String) -> Int64? {
        let fd = open(path, O_RDONLY)
        guard fd >= 0 else { return nil }
        defer { _ = close(fd) }
        var st = stat()
        guard fstat(fd, &st) == 0 else { return nil }
        guard (UInt32(st.st_mode) & UInt32(S_IFMT)) == UInt32(S_IFREG) else { return nil }
        return Int64(truncatingIfNeeded: st.st_size)
    }
}

/// Represents an installed, SHA-256 verified trip pack ready for offline MapLibre and SQLite playback.
public struct InstalledPack: Sendable, Equatable, Identifiable {
    public let versionID: String
    public let directoryURL: URL
    public let manifest: TripPackManifest

    public var id: String { versionID }

    public init(versionID: String, directoryURL: URL, manifest: TripPackManifest) {
        self.versionID = versionID
        self.directoryURL = directoryURL
        self.manifest = manifest
    }

    public var mapFileURL: URL {
        directoryURL.appendingPathComponent(TripPackConstants.mapFileName, isDirectory: false)
    }

    public var searchDatabaseURL: URL {
        directoryURL.appendingPathComponent(TripPackConstants.searchFileName, isDirectory: false)
    }

    /// Style layers in `offlineMapLibreStyleJSON()` that draw from the local PMTiles vector source.
    public static let offlineStyleVectorLayerIDs = ["earth", "landcover", "water", "waterways", "buildings", "roads"]

    /// MapLibre Native vector style JSON backed directly by the local `pmtiles://file://...` archive.
    public func offlineMapLibreStyleJSON() -> String {
        let pmtilesURL = "pmtiles://\(mapFileURL.absoluteString)"
        let needsEscape = pmtilesURL.utf8.contains(0x5C) || pmtilesURL.utf8.contains(0x22)
        let escapedURL = needsEscape
            ? pmtilesURL
                .replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "\"", with: "\\\"")
            : pmtilesURL
        return """
        {
          "version": 8,
          "name": "Talus Offline Field Style",
          "sources": {
            "pack": {
              "type": "vector",
              "url": "\(escapedURL)"
            }
          },
          "layers": [
            { "id": "ground", "type": "background", "paint": { "background-color": "#eee8d8" } },
            { "id": "earth", "type": "fill", "source": "pack", "source-layer": "earth", "filter": ["==", ["geometry-type"], "Polygon"], "paint": { "fill-color": "#eee8d8" } },
            { "id": "landcover", "type": "fill", "source": "pack", "source-layer": "landcover", "filter": ["==", ["geometry-type"], "Polygon"], "paint": { "fill-color": "#b6c4a7", "fill-opacity": 0.65 } },
            { "id": "water", "type": "fill", "source": "pack", "source-layer": "water", "filter": ["==", ["geometry-type"], "Polygon"], "paint": { "fill-color": "#8cb4c0" } },
            { "id": "waterways", "type": "line", "source": "pack", "source-layer": "water", "filter": ["==", ["geometry-type"], "LineString"], "paint": { "line-color": "#8cb4c0", "line-width": 1.2 } },
            { "id": "buildings", "type": "fill", "source": "pack", "source-layer": "buildings", "filter": ["==", ["geometry-type"], "Polygon"], "paint": { "fill-color": "#aea292" } },
            { "id": "roads", "type": "line", "source": "pack", "source-layer": "roads", "paint": { "line-color": "#71523e", "line-width": 1.8 } }
          ]
        }
        """
    }
}

/// Concurrency-safe pack store managing versioned downloads and atomic active-pack switching on device.
///
/// If a transfer or update is interrupted or fails SHA-256 verification, the previously active verified
/// pack remains untouched and immediately usable offline.
public actor PackStore {
    public let rootDirectoryURL: URL
    private let downloader: PackDownloader
    private var manifestCache: [String: (identity: PackManifestIdentity, manifest: TripPackManifest)] = [:]

    private static let activePointerFileName = "active"
    private static let activePendingFileName = ".active.pending"
    private static let manifestCacheMaxEntries = 32

    public init(
        rootDirectoryURL: URL,
        transport: any HTTPTransport = URLSessionHTTPTransport()
    ) {
        self.rootDirectoryURL = rootDirectoryURL.standardizedFileURL
        self.downloader = PackDownloader(transport: transport)
    }

    /// Loads and verifies the currently active pack on disk, returning `nil` if none has been activated yet.
    public func installedPack(verifyDigests: Bool = false) throws -> InstalledPack? {
        guard let versionID = try readActiveVersionID() else {
            return nil
        }
        let packDir = rootDirectoryURL.appendingPathComponent(versionID, isDirectory: true)
        let manifest = try loadValidatedManifest(in: packDir, verifyDigests: verifyDigests)
        return InstalledPack(versionID: versionID, directoryURL: packDir, manifest: manifest)
    }

    /// Lists all complete trip packs installed under `rootDirectoryURL`, ordered by map title and version digest.
    ///
    /// Incomplete `.partial` staging directories and unreadable inactive folders are skipped so an interrupted
    /// background transfer never blocks switching among valid offline packs.
    public func listInstalledPacks(verifyDigests: Bool = false) throws -> [InstalledPack] {
        guard FileManager.default.fileExists(atPath: rootDirectoryURL.path) else {
            return []
        }
        let entries = try FileManager.default.contentsOfDirectory(
            at: rootDirectoryURL,
            includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey],
            options: [.skipsHiddenFiles]
        )
        var packs: [InstalledPack] = []
        for entryURL in entries {
            let versionID = entryURL.lastPathComponent
            guard SHA256Digest.isValidLowercaseHex(versionID) else {
                continue
            }
            let values = try? entryURL.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            guard values?.isDirectory == true, values?.isSymbolicLink != true else {
                continue
            }
            let standardized = entryURL.standardizedFileURL
            if let manifest = try? loadValidatedManifest(in: standardized, verifyDigests: verifyDigests) {
                packs.append(InstalledPack(versionID: versionID, directoryURL: standardized, manifest: manifest))
            }
        }
        packs.sort { lhs, rhs in
            let titleOrder = lhs.manifest.map.title.localizedCaseInsensitiveCompare(rhs.manifest.map.title)
            if titleOrder != .orderedSame {
                return titleOrder == .orderedAscending
            }
            return lhs.versionID < rhs.versionID
        }
        return packs
    }

    /// Copies a trip pack that is already on this device, such as the sample region inside the app, into the
    /// store and activates it. The copy is verified like a download, and the source is left untouched.
    @discardableResult
    public func installPack(from sourceURL: URL) throws -> InstalledPack {
        let manifest = try PackVerifier.readManifest(in: sourceURL)
        let versionID = SHA256Digest.hex(for: try manifest.canonicalJSONData())
        let destinationURL = rootDirectoryURL.appendingPathComponent(versionID, isDirectory: true)
        try FileManager.default.createDirectory(at: rootDirectoryURL, withIntermediateDirectories: true)

        if try !Self.holdsVerifiedPack(at: destinationURL, manifest: manifest) {
            // Hidden, so it is neither listed as a pack nor mistaken for a download that can be resumed.
            let stagingURL = rootDirectoryURL.appendingPathComponent(".\(versionID).install", isDirectory: true)
            try? FileManager.default.removeItem(at: stagingURL)
            defer { try? FileManager.default.removeItem(at: stagingURL) }
            try FileManager.default.createDirectory(at: stagingURL, withIntermediateDirectories: true)
            for name in [TripPackConstants.manifestFileName] + manifest.files.map(\.name) {
                try FileManager.default.copyItem(
                    at: sourceURL.appendingPathComponent(name, isDirectory: false),
                    to: stagingURL.appendingPathComponent(name, isDirectory: false)
                )
            }
            try PackVerifier.verifyFiles(in: stagingURL, manifest: manifest)
            try promoteRepairedPack(from: stagingURL, to: destinationURL)
        }

        try PackDownloader.writeSyncedFileAtomically(
            data: Data(versionID.utf8),
            pendingName: Self.activePendingFileName,
            targetURL: rootDirectoryURL.appendingPathComponent(Self.activePointerFileName, isDirectory: false),
            in: rootDirectoryURL
        )
        return InstalledPack(versionID: versionID, directoryURL: destinationURL, manifest: manifest)
    }

    /// Atomically switches the `active` pack pointer to an already-installed pack after verifying its files.
    @discardableResult
    public func activatePack(versionID: String, verifyDigests: Bool = true) throws -> InstalledPack {
        let normalized = versionID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard SHA256Digest.isValidLowercaseHex(normalized) else {
            throw PackError.packNotFound(versionID)
        }
        let packDir = rootDirectoryURL.appendingPathComponent(normalized, isDirectory: true).standardizedFileURL
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: packDir.path, isDirectory: &isDirectory),
              isDirectory.boolValue
        else {
            throw PackError.packNotFound(normalized)
        }
        let manifest = try loadValidatedManifest(in: packDir, verifyDigests: verifyDigests)
        try PackDownloader.writeSyncedFileAtomically(
            data: Data(normalized.utf8),
            pendingName: Self.activePendingFileName,
            targetURL: rootDirectoryURL.appendingPathComponent(Self.activePointerFileName, isDirectory: false),
            in: rootDirectoryURL
        )
        return InstalledPack(versionID: normalized, directoryURL: packDir, manifest: manifest)
    }

    /// Removes a non-active installed pack directory from disk while refusing to delete the currently active pack.
    public func removePack(versionID: String) throws {
        let normalized = versionID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard SHA256Digest.isValidLowercaseHex(normalized) else {
            throw PackError.packNotFound(versionID)
        }
        if let activeID = try readActiveVersionID(), activeID == normalized {
            throw PackError.cannotRemoveActivePack(normalized)
        }
        let packDir = rootDirectoryURL.appendingPathComponent(normalized, isDirectory: true).standardizedFileURL
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: packDir.path, isDirectory: &isDirectory),
              isDirectory.boolValue
        else {
            throw PackError.packNotFound(normalized)
        }
        try FileManager.default.removeItem(at: packDir)
        manifestCache.removeValue(forKey: packDir.path)
        try PackDownloader.syncDirectory(at: rootDirectoryURL)
    }

    private func cacheManifest(_ manifest: TripPackManifest, identity: PackManifestIdentity, forKey key: String) {
        if manifestCache[key] == nil, manifestCache.count >= Self.manifestCacheMaxEntries {
            manifestCache.removeAll(keepingCapacity: true)
        }
        manifestCache[key] = (identity, manifest)
    }

    private func readActiveVersionID() throws -> String? {
        let activePointerURL = rootDirectoryURL.appendingPathComponent(Self.activePointerFileName, isDirectory: false)
        guard FileManager.default.fileExists(atPath: activePointerURL.path) else {
            return nil
        }
        let versionID = try String(contentsOf: activePointerURL, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard SHA256Digest.isValidLowercaseHex(versionID) else {
            throw PackError.activePackCorrupted("invalid active pack pointer")
        }
        return versionID
    }

    private func loadValidatedManifest(in packDir: URL, verifyDigests: Bool) throws -> TripPackManifest {
        let cacheKey = packDir.standardizedFileURL.path
        let manifestURL = packDir.appendingPathComponent(TripPackConstants.manifestFileName, isDirectory: false)
        if verifyDigests {
            let manifest = try PackVerifier.verify(directoryURL: packDir)
            if let identity = PackManifestIdentity.read(atPath: manifestURL.path) {
                cacheManifest(manifest, identity: identity, forKey: cacheKey)
            }
            return manifest
        }
        let manifest: TripPackManifest
        if let identity = PackManifestIdentity.read(atPath: manifestURL.path),
           let cached = manifestCache[cacheKey],
           cached.identity == identity
        {
            manifest = cached.manifest
        } else {
            let decoded = try PackVerifier.readManifest(in: packDir)
            if let identity = PackManifestIdentity.read(atPath: manifestURL.path) {
                cacheManifest(decoded, identity: identity, forKey: cacheKey)
            }
            manifest = decoded
        }
        for asset in manifest.files {
            let assetURL = packDir.appendingPathComponent(asset.name, isDirectory: false)
            guard let size = PackManifestIdentity.regularFileSize(atPath: assetURL.path),
                  size == asset.bytes
            else {
                throw PackError.activePackCorrupted("incomplete asset \(asset.name)")
            }
        }
        return manifest
    }

    /// Downloads (or resumes) a trip pack from `manifestAddress`, verifies all SHA-256 digests, and
    /// atomically promotes it to the active pack while preserving any previously active pack during staging.
    @discardableResult
    public func fetchAndActivate(
        manifestAddress: String,
        onProgress: @Sendable (TransferProgress) -> Void = { _ in }
    ) async throws -> InstalledPack {
        guard let manifestURL = TalusURLValidator.validatedWebURL(manifestAddress) else {
            throw PackError.invalidManifestURL(manifestAddress)
        }
        try FileManager.default.createDirectory(at: rootDirectoryURL, withIntermediateDirectories: true)

        // One manifest names the directory and drives the transfer, so a rig update between two requests cannot mix packs.
        let manifest = try await downloader.downloadManifest(from: manifestURL)
        let versionID = SHA256Digest.hex(for: try manifest.canonicalJSONData())
        let destinationURL = rootDirectoryURL.appendingPathComponent(versionID, isDirectory: true)

        let repairURL = rootDirectoryURL.appendingPathComponent("\(versionID).repair", isDirectory: true)
        if try !Self.holdsVerifiedPack(at: destinationURL, manifest: manifest) {
            let isDamaged = FileManager.default.fileExists(atPath: destinationURL.path)
            if isDamaged || FileManager.default.fileExists(atPath: repairURL.path) {
                // Fetch the replacement beside the damaged pack, which may still be partly usable offline.
                if try !Self.holdsVerifiedPack(at: repairURL, manifest: manifest) {
                    try? FileManager.default.removeItem(at: repairURL)
                    try await downloader.fetchPack(
                        manifest: manifest,
                        manifestURL: manifestURL,
                        to: repairURL,
                        onProgress: onProgress
                    )
                }
                try promoteRepairedPack(from: repairURL, to: destinationURL)
            } else {
                try await downloader.fetchPack(
                    manifest: manifest,
                    manifestURL: manifestURL,
                    to: destinationURL,
                    onProgress: onProgress
                )
            }
        }
        try Task.checkCancellation()

        try PackDownloader.writeSyncedFileAtomically(
            data: Data(versionID.utf8),
            pendingName: Self.activePendingFileName,
            targetURL: rootDirectoryURL.appendingPathComponent(Self.activePointerFileName, isDirectory: false),
            in: rootDirectoryURL
        )
        removeSupersededPartials(of: manifest)
        return InstalledPack(versionID: versionID, directoryURL: destinationURL, manifest: manifest)
    }

    /// Returns `false` for a missing or damaged pack; other I/O errors (such as a locked device) propagate.
    private static func holdsVerifiedPack(at directoryURL: URL, manifest: TripPackManifest) throws -> Bool {
        guard FileManager.default.fileExists(atPath: directoryURL.path) else { return false }
        do {
            return try PackVerifier.verify(directoryURL: directoryURL) == manifest
        } catch is PackError {
            return false
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            return false
        }
    }

    private func promoteRepairedPack(from repairURL: URL, to destinationURL: URL) throws {
        let damagedURL = rootDirectoryURL.appendingPathComponent(
            "\(destinationURL.lastPathComponent).damaged",
            isDirectory: true
        )
        try? FileManager.default.removeItem(at: damagedURL)
        if FileManager.default.fileExists(atPath: destinationURL.path) {
            try FileManager.default.moveItem(at: destinationURL, to: damagedURL)
        }
        try FileManager.default.moveItem(at: repairURL, to: destinationURL)
        manifestCache.removeValue(forKey: destinationURL.standardizedFileURL.path)
        try PackDownloader.syncDirectory(at: rootDirectoryURL)
        try? FileManager.default.removeItem(at: damagedURL)
    }

    /// Deletes staged leftovers of older builds of the same region, which no later transfer would resume.
    ///
    /// Paused transfers of other regions, and any staging directory another transfer holds locked, are kept.
    private func removeSupersededPartials(of manifest: TripPackManifest) {
        let entries = (try? FileManager.default.contentsOfDirectory(
            at: rootDirectoryURL,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        )) ?? []
        for entryURL in entries where entryURL.pathExtension == "partial" {
            guard let staged = try? PackVerifier.readManifest(in: entryURL),
                  staged.map.title == manifest.map.title,
                  staged.map.bounds == manifest.map.bounds,
                  let lock = try? DirectoryLock(directoryURL: entryURL)
            else {
                continue
            }
            try? FileManager.default.removeItem(at: entryURL)
            lock.close()
        }
    }

    /// Searches the installed pack's local `search.sqlite` index with zero network calls.
    public func search(
        in pack: InstalledPack,
        query: String,
        bounds: BoundingBox? = nil
    ) throws -> [Place] {
        let index = try PlaceSearchIndex(databaseURL: pack.searchDatabaseURL)
        return try index.find(query: query, bounds: bounds)
    }

    /// Concurrently searches all locally installed trip packs, prioritizing the active pack and skipping corrupt siblings.
    public func searchAllInstalled(
        query: String,
        bounds: BoundingBox? = nil,
        limit: Int = MultiPackSearchCoordinator.defaultLimit
    ) async throws -> MultiPackSearchReport {
        let activeID = try? readActiveVersionID()
        let packs = try listInstalledPacks(verifyDigests: false)
        return try await MultiPackSearchCoordinator().search(
            packs: packs,
            activePackID: activeID,
            query: query,
            bounds: bounds,
            limit: limit
        )
    }

    /// Measures on-device disk usage across active packs, inactive packs, and staging leftovers.
    public func auditStorage() throws -> PackStorageAuditReport {
        let activeID = try? readActiveVersionID()
        return try PackStorageAuditor.audit(rootDirectoryURL: rootDirectoryURL, activeVersionID: activeID)
    }

    /// Removes unlocked `.partial`, `.repair`, and `.damaged` staging directories, returning total bytes reclaimed.
    @discardableResult
    public func reclaimStagingStorage() throws -> Int64 {
        let fm = FileManager.default
        guard fm.fileExists(atPath: rootDirectoryURL.path) else { return 0 }
        let entries = try fm.contentsOfDirectory(
            at: rootDirectoryURL,
            includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey],
            options: [.skipsHiddenFiles]
        )
        var reclaimed: Int64 = 0
        for entryURL in entries {
            let values = try? entryURL.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            guard values?.isDirectory == true, values?.isSymbolicLink != true else { continue }
            let kind = PackStorageAuditor.classify(directoryName: entryURL.lastPathComponent, activeVersionID: nil)
            switch kind {
            case .partialStaging:
                guard let lock = try? DirectoryLock(directoryURL: entryURL) else { continue }
                let bytes = PackStorageAuditor.measureDirectoryBytes(at: entryURL)
                do {
                    try fm.removeItem(at: entryURL)
                    reclaimed += bytes
                } catch {
                    lock.close()
                    throw error
                }
                lock.close()
            case .repairStaging, .damagedStaging:
                let bytes = PackStorageAuditor.measureDirectoryBytes(at: entryURL)
                try fm.removeItem(at: entryURL)
                reclaimed += bytes
            case .activePack, .inactivePack, .orphanDirectory:
                continue
            }
        }
        if reclaimed > 0 {
            try? PackDownloader.syncDirectory(at: rootDirectoryURL)
        }
        return reclaimed
    }
}
