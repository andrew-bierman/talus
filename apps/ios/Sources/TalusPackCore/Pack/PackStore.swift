import Foundation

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
    public static let offlineStyleVectorLayerIDs = ["earth", "landcover", "water", "buildings", "roads"]

    /// MapLibre Native vector style JSON backed directly by the local `pmtiles://file://...` archive.
    public func offlineMapLibreStyleJSON() -> String {
        let pmtilesURL = "pmtiles://\(mapFileURL.absoluteString)"
        let escapedURL = pmtilesURL
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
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
            { "id": "earth", "type": "fill", "source": "pack", "source-layer": "earth", "paint": { "fill-color": "#eee8d8" } },
            { "id": "landcover", "type": "fill", "source": "pack", "source-layer": "landcover", "paint": { "fill-color": "#b6c4a7", "fill-opacity": 0.65 } },
            { "id": "water", "type": "fill", "source": "pack", "source-layer": "water", "paint": { "fill-color": "#8cb4c0" } },
            { "id": "buildings", "type": "fill", "source": "pack", "source-layer": "buildings", "paint": { "fill-color": "#aea292" } },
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
    private let transport: any HTTPTransport
    private let downloader: PackDownloader

    private static let activePointerFileName = "active"
    private static let activePendingFileName = ".active.pending"

    public init(
        rootDirectoryURL: URL,
        transport: any HTTPTransport = URLSessionHTTPTransport()
    ) {
        self.rootDirectoryURL = rootDirectoryURL.standardizedFileURL
        self.transport = transport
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
        try PackDownloader.syncDirectory(at: rootDirectoryURL)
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
        if verifyDigests {
            return try PackVerifier.verify(directoryURL: packDir)
        }
        let manifest = try PackVerifier.readManifest(in: packDir)
        for asset in manifest.files {
            let assetURL = packDir.appendingPathComponent(asset.name, isDirectory: false)
            let attrs = try FileManager.default.attributesOfItem(atPath: assetURL.path)
            let size = (attrs[.size] as? NSNumber)?.int64Value ?? -1
            guard size == asset.bytes else {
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

        let (manifestData, meta) = try await transport.data(
            for: HTTPRequest(url: manifestURL, headers: ["Accept": "application/json"])
        )
        guard meta.statusCode == 200 else {
            throw PackError.transferFailed("manifest request failed (HTTP \(meta.statusCode))")
        }
        let manifest = try TripPackManifest.decode(from: manifestData)
        let versionID = SHA256Digest.hex(for: try manifest.canonicalJSONData())
        let destinationURL = rootDirectoryURL.appendingPathComponent(versionID, isDirectory: true)

        if FileManager.default.fileExists(atPath: destinationURL.path) {
            try PackVerifier.verify(directoryURL: destinationURL)
        } else {
            try await downloader.fetchPack(
                from: manifestURL,
                to: destinationURL,
                onProgress: onProgress
            )
        }

        try PackDownloader.writeSyncedFileAtomically(
            data: Data(versionID.utf8),
            pendingName: Self.activePendingFileName,
            targetURL: rootDirectoryURL.appendingPathComponent(Self.activePointerFileName, isDirectory: false),
            in: rootDirectoryURL
        )
        return InstalledPack(versionID: versionID, directoryURL: destinationURL, manifest: manifest)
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
}
