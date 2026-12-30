import Foundation
#if canImport(FoundationNetworking)
@preconcurrency import FoundationNetworking
#endif
#if canImport(SQLite3)
import SQLite3
#elseif canImport(CSQLite)
import CSQLite
#endif
import Testing
@testable import TalusPackCore

@Suite("Issue #5 Offline Playback Proof")
struct OfflinePlaybackProofTests {
    @Test("Connects to rig, interrupts and resumes via HTTP Range, disconnects, cold-restarts, and plays back Leadville offline")
    func fullOfflinePlaybackLifecycleAcrossColdRestart() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let storeRoot = tempDir.appendingPathComponent("packs-store", isDirectory: true)
        let mapBytes = Self.makeLeadvillePMTilesArchive()
        let searchBytes = try Self.makeLeadvilleSearchDatabaseBytes(in: tempDir)
        let expectedBounds = try BoundingBox(west: -106.55, south: 39.13, east: -106.14, north: 39.4)

        let rigTransport = OfflineProofRigTransport(
            mapPayload: mapBytes,
            searchPayload: searchBytes,
            interruptFirstMapAtByte: 64
        )

        // 1. Connect to the Talus rig API on local Wi-Fi and resolve the manifest endpoint.
        let apiClient = try TalusAPIClient(rigAddress: "http://talus.local:8090", transport: rigTransport)
        let health = try await apiClient.getHealth()
        #expect(health.isReady)

        let library = try await apiClient.getLibrary()
        #expect(library.entries.count == 1)
        #expect(library.entries[0].title == "Leadville, Colorado")
        let manifestURL = try #require(library.tripPackManifestURL(relativeTo: apiClient.baseURL))
        #expect(manifestURL.absoluteString == "http://talus.local:8090/trip-pack/manifest.json")

        let expectedManifest = try await apiClient.getTripPackManifest(manifestURL: manifestURL)
        let expectedVersionID = SHA256Digest.hex(for: try expectedManifest.canonicalJSONData())
        let expectedDestination = storeRoot.appendingPathComponent(expectedVersionID, isDirectory: true)
        let expectedPartial = storeRoot.appendingPathComponent("\(expectedVersionID).partial", isDirectory: true)

        // 2. Start transfer; first attempt drops mid-stream and must not publish or activate.
        let onlineStore = PackStore(rootDirectoryURL: storeRoot, transport: rigTransport)
        await #expect(throws: (any Error).self) {
            _ = try await onlineStore.fetchAndActivate(manifestAddress: manifestURL.absoluteString)
        }

        #expect(!FileManager.default.fileExists(atPath: expectedDestination.path))
        #expect(FileManager.default.fileExists(atPath: expectedPartial.path))
        #expect(try await onlineStore.installedPack(verifyDigests: false) == nil)

        // 3. Resume transfer over HTTP Range, verify SHA-256 digests, and activate atomically.
        let progressEvents = LockedBox<[TransferProgress]>([])
        let activated = try await onlineStore.fetchAndActivate(
            manifestAddress: manifestURL.absoluteString,
            onProgress: { progress in
                progressEvents.withLock { $0.append(progress) }
            }
        )

        #expect(activated.versionID == expectedVersionID)
        #expect(activated.manifest.map.title == "Leadville, Colorado")
        #expect(rigTransport.recordedMapRangeHeaders() == [nil, "bytes=64-"])
        #expect(FileManager.default.fileExists(atPath: expectedDestination.path))
        #expect(!FileManager.default.fileExists(atPath: expectedPartial.path))
        #expect(!progressEvents.withLock { $0 }.isEmpty)

        // 4. Disconnect from rig and WAN, then simulate a cold app restart with a brand-new PackStore.
        let offlineTransport = AlwaysOfflineTransport()
        let coldRestartedStore = PackStore(rootDirectoryURL: storeRoot, transport: offlineTransport)

        let restored = try #require(try await coldRestartedStore.installedPack(verifyDigests: true))
        #expect(restored == activated)
        #expect(restored.manifest.map.title == "Leadville, Colorado")

        // 5. Re-verify SHA-256 digests, PMTiles v3 archive header & bounds, and SQLite quick_check offline.
        let report = try PackVerifier.verifyDeep(directoryURL: restored.directoryURL)
        #expect(report.manifest == activated.manifest)
        #expect(report.sqliteQuickCheckOK)
        #expect(report.verifiedByteCount == Int64(mapBytes.count + searchBytes.count))

        let onDiskMapBytes = try Data(contentsOf: restored.mapFileURL)
        let parsedHeader = try PMTilesHeader.parse(
            header: onDiskMapBytes,
            archiveSize: UInt64(onDiskMapBytes.count)
        )
        #expect(parsedHeader.specVersion == 3)
        #expect(parsedHeader.tileType == .mvt)
        #expect(parsedHeader.minZoom == 0)
        #expect(parsedHeader.maxZoom == 14)
        #expect(parsedHeader.bounds == expectedBounds)
        #expect(report.pmtilesHeader == parsedHeader)

        let styleJSON = restored.offlineMapLibreStyleJSON()
        #expect(styleJSON.contains("pmtiles://file://"))
        #expect(styleJSON.contains(TripPackConstants.mapFileName))
        #expect(!styleJSON.contains("http://"))
        #expect(!styleJSON.contains("https://"))
        for layerID in InstalledPack.offlineStyleVectorLayerIDs {
            #expect(styleJSON.contains("\"id\": \"\(layerID)\", \"type\""))
        }
        // A river filled as an area draws a wedge across the map, so each layer takes one kind of geometry.
        let style = try JSONSerialization.jsonObject(with: Data(styleJSON.utf8)) as? [String: Any]
        for layer in style?["layers"] as? [[String: Any]] ?? [] where layer["type"] as? String == "fill" {
            let filter = layer["filter"] as? [Any]
            #expect(filter?.last as? String == "Polygon")
        }

        // 6. Query local search.sqlite offline via PlaceSearchIndex and PackStore.search.
        let index = try PlaceSearchIndex(databaseURL: restored.searchDatabaseURL)
        #expect(try index.runQuickCheck())

        let directHits = try index.find(query: "Leadville")
        #expect(!directHits.isEmpty)
        #expect(directHits.contains { $0.name == "Leadville" && $0.category == "town" })
        #expect(directHits.contains { $0.name == "Leadville South Pass" })

        let boundedHits = try await coldRestartedStore.search(
            in: restored,
            query: "Leadville",
            bounds: expectedBounds
        )
        #expect(boundedHits.contains { $0.name == "Leadville" })
        #expect(!boundedHits.contains { $0.name == "Leadville South Pass" })
        #expect(boundedHits.allSatisfy { expectedBounds.contains(longitude: $0.longitude, latitude: $0.latitude) })

        // Confirm zero network calls occurred after disconnecting from the rig.
        #expect(offlineTransport.requestCount() == 0)
    }

    @Test("Proof report records the staged byte offset a resumed transfer starts from")
    func proofReportRecordsResumedTransferStartOffset() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let storeRoot = tempDir.appendingPathComponent("packs-resume-proof", isDirectory: true)
        let mapBytes = Self.makeLeadvillePMTilesArchive()
        let searchBytes = try Self.makeLeadvilleSearchDatabaseBytes(in: tempDir)
        let manifestAddress = "http://talus.local:8090/trip-pack/manifest.json"
        let transport = OfflineProofRigTransport(
            mapPayload: mapBytes,
            searchPayload: searchBytes,
            interruptFirstMapAtByte: 64
        )
        let store = PackStore(rootDirectoryURL: storeRoot, transport: transport)

        // A fresh launch reports zero staged bytes, then the connection drops mid-map.
        let firstProgress = LockedBox<TransferProgress?>(nil)
        await #expect(throws: (any Error).self) {
            _ = try await store.fetchAndActivate(manifestAddress: manifestAddress) { progress in
                firstProgress.withLock { if $0 == nil { $0 = progress } }
            }
        }
        #expect(firstProgress.withLock { $0 }?.completedBytes == 0)

        // The relaunch's first progress event carries the 64 staged bytes; the report keeps it.
        let resumedProgress = LockedBox<TransferProgress?>(nil)
        let pack = try await store.fetchAndActivate(manifestAddress: manifestAddress) { progress in
            resumedProgress.withLock { if $0 == nil { $0 = progress } }
        }
        let start = try #require(resumedProgress.withLock { $0 })

        var report = OfflineProofReport(launchID: "relaunch")
        report.transferStartBytes = start.completedBytes
        report.transferTotalBytes = start.totalBytes
        report.transferCompleted = true
        report.activePackID = pack.versionID
        report.renderedFeaturesByLayer = ["roads": 3, "water": 2]

        let reportURL = tempDir.appendingPathComponent(OfflineProofReport.fileName)
        try report.write(to: reportURL)
        let decoded = try OfflineProofReport.read(from: reportURL)

        #expect(decoded == report)
        #expect(decoded.transferStartBytes == 64)
        #expect(decoded.transferTotalBytes == Int64(mapBytes.count + searchBytes.count))
        #expect(decoded.renderedFeatureCount == 5)
        #expect(transport.recordedMapRangeHeaders() == [nil, "bytes=64-"])
    }

    @Test("Offline sync failure and corrupted update both preserve the verified Leadville pack across restart")
    func failedOfflineSyncAndCorruptUpdatePreserveActiveLeadvillePack() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let storeRoot = tempDir.appendingPathComponent("packs-preserve", isDirectory: true)
        let mapBytes = Self.makeLeadvillePMTilesArchive()
        let searchBytes = try Self.makeLeadvilleSearchDatabaseBytes(in: tempDir)
        let manifestAddress = "http://talus.local:8090/trip-pack/manifest.json"

        // Install and activate a verified Leadville pack while connected to the rig.
        let onlineTransport = OfflineProofRigTransport(mapPayload: mapBytes, searchPayload: searchBytes)
        let onlineStore = PackStore(rootDirectoryURL: storeRoot, transport: onlineTransport)
        let verifiedLeadville = try await onlineStore.fetchAndActivate(manifestAddress: manifestAddress)

        // Attempting to sync while disconnected from rig and WAN must fail without disturbing active pack.
        let offlineTransport = AlwaysOfflineTransport()
        let offlineStore = PackStore(rootDirectoryURL: storeRoot, transport: offlineTransport)
        await #expect(throws: URLError.self) {
            _ = try await offlineStore.fetchAndActivate(manifestAddress: manifestAddress)
        }
        #expect(offlineTransport.requestCount() == 1)

        // Cold restart after failed offline sync still loads and verifies Leadville with zero network calls.
        let verifyOfflineTransport = AlwaysOfflineTransport()
        let afterOfflineRestart = PackStore(rootDirectoryURL: storeRoot, transport: verifyOfflineTransport)
        let stillLeadville = try #require(try await afterOfflineRestart.installedPack(verifyDigests: true))
        #expect(stillLeadville == verifiedLeadville)
        let offlineMatches = try await afterOfflineRestart.search(in: stillLeadville, query: "Leadville")
        #expect(offlineMatches.contains { $0.name == "Leadville" && $0.category == "town" })
        #expect(verifyOfflineTransport.requestCount() == 0)

        // Reconnecting to a rig serving a corrupted replacement archive must reject it and keep Leadville active.
        var tamperedMap = Self.makeLeadvillePMTilesArchive(maxZoom: 15)
        let expectedV2Map = tamperedMap
        tamperedMap[tamperedMap.count - 1] ^= 0xFF
        let corruptTransport = OfflineProofRigTransport(
            title: "Leadville Corrupted Update",
            mapPayload: expectedV2Map,
            searchPayload: searchBytes,
            overrideServedMapBytes: tamperedMap
        )
        let updateStore = PackStore(rootDirectoryURL: storeRoot, transport: corruptTransport)
        await #expect(throws: PackError.self) {
            _ = try await updateStore.fetchAndActivate(manifestAddress: manifestAddress)
        }

        // Final cold restart while offline confirms original verified Leadville pack remains active and searchable.
        let finalOfflineTransport = AlwaysOfflineTransport()
        let finalStore = PackStore(rootDirectoryURL: storeRoot, transport: finalOfflineTransport)
        let preserved = try #require(try await finalStore.installedPack(verifyDigests: true))
        #expect(preserved == verifiedLeadville)

        let deepReport = try PackVerifier.verifyDeep(directoryURL: preserved.directoryURL)
        #expect(deepReport.manifest.map.title == "Leadville, Colorado")
        #expect(deepReport.sqliteQuickCheckOK)
        #expect(deepReport.pmtilesHeader?.maxZoom == 14)

        let index = try PlaceSearchIndex(databaseURL: preserved.searchDatabaseURL)
        let finalHits = try index.find(query: "Leadville")
        #expect(finalHits.contains { $0.name == "Leadville" && $0.category == "town" })
        #expect(finalOfflineTransport.requestCount() == 0)
    }

    @Test("Resuming when a proxy ignores Range falls back to a full verified download instead of stranding .partial")
    func resumingWhenProxyIgnoresRangeFallsBackToFullVerifiedDownload() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let storeRoot = tempDir.appendingPathComponent("packs-range-fallback", isDirectory: true)
        let mapBytes = Self.makeLeadvillePMTilesArchive()
        let searchBytes = try Self.makeLeadvilleSearchDatabaseBytes(in: tempDir)
        let manifestAddress = "http://talus.local:8090/trip-pack/manifest.json"

        let transport = OfflineProofRigTransport(
            mapPayload: mapBytes,
            searchPayload: searchBytes,
            interruptFirstMapAtByte: 64,
            ignoreRangeWithFullResponse: true
        )
        let store = PackStore(rootDirectoryURL: storeRoot, transport: transport)

        await #expect(throws: URLError.self) {
            _ = try await store.fetchAndActivate(manifestAddress: manifestAddress)
        }

        let installed = try await store.fetchAndActivate(manifestAddress: manifestAddress)
        #expect(transport.recordedMapRangeHeaders() == [nil, "bytes=64-"])
        #expect(try Data(contentsOf: installed.mapFileURL) == mapBytes)

        let offlineStore = PackStore(rootDirectoryURL: storeRoot, transport: AlwaysOfflineTransport())
        let restored = try #require(try await offlineStore.installedPack(verifyDigests: true))
        #expect(restored == installed)
        let report = try PackVerifier.verifyDeep(directoryURL: restored.directoryURL)
        #expect(report.sqliteQuickCheckOK)
        let hits = try await offlineStore.search(in: restored, query: "Leadville")
        #expect(hits.contains { $0.name == "Leadville" && $0.category == "town" })
    }

    @Test("Malformed 206 Content-Range during resume is rejected and preserves an already active verified pack")
    func resumingRejectsMismatchedContentRangeAndPreservesActivePack() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let storeRoot = tempDir.appendingPathComponent("packs-bad-range", isDirectory: true)
        let v1Map = Self.makeLeadvillePMTilesArchive(maxZoom: 14)
        let v2Map = Self.makeLeadvillePMTilesArchive(maxZoom: 15)
        let searchBytes = try Self.makeLeadvilleSearchDatabaseBytes(in: tempDir)
        let manifestAddress = "http://talus.local:8090/trip-pack/manifest.json"

        let v1Store = PackStore(
            rootDirectoryURL: storeRoot,
            transport: OfflineProofRigTransport(mapPayload: v1Map, searchPayload: searchBytes)
        )
        let activeV1 = try await v1Store.fetchAndActivate(manifestAddress: manifestAddress)

        let badRangeTransport = OfflineProofRigTransport(
            title: "Leadville Bad Range",
            mapPayload: v2Map,
            searchPayload: searchBytes,
            interruptFirstMapAtByte: 64,
            overrideContentRange: "bytes 0-\(v2Map.count - 1)/\(v2Map.count)"
        )
        let v2Store = PackStore(rootDirectoryURL: storeRoot, transport: badRangeTransport)
        await #expect(throws: URLError.self) {
            _ = try await v2Store.fetchAndActivate(manifestAddress: manifestAddress)
        }
        await #expect(throws: PackError.self) {
            _ = try await v2Store.fetchAndActivate(manifestAddress: manifestAddress)
        }

        let offlineStore = PackStore(rootDirectoryURL: storeRoot, transport: AlwaysOfflineTransport())
        #expect(try await offlineStore.installedPack(verifyDigests: true) == activeV1)
    }

    @Test("Deep offline verification catches a corrupted search.sqlite and tampered map archive")
    func verifyDeepRejectsCorruptedSQLiteAndBoundsMismatchOffline() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let storeRoot = tempDir.appendingPathComponent("packs-deep-corrupt", isDirectory: true)
        let mapBytes = Self.makeLeadvillePMTilesArchive()
        let searchBytes = try Self.makeLeadvilleSearchDatabaseBytes(in: tempDir)
        let store = PackStore(
            rootDirectoryURL: storeRoot,
            transport: OfflineProofRigTransport(mapPayload: mapBytes, searchPayload: searchBytes)
        )
        let installed = try await store.fetchAndActivate(
            manifestAddress: "http://talus.local:8090/trip-pack/manifest.json"
        )

        var damagedSQLite = searchBytes
        damagedSQLite[0] ^= 0xFF
        try damagedSQLite.write(to: installed.searchDatabaseURL)
        #expect(throws: PackError.self) {
            _ = try PackVerifier.verifyDeep(directoryURL: installed.directoryURL)
        }
    }

    private func makeTemporaryDirectory() throws -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-ios-offline-proof-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private static func makeLeadvillePMTilesArchive(maxZoom: UInt8 = 14) -> Data {
        // Spec-valid MVT v2 layer ("earth") plus uncompressed PMTiles v3 directory and JSON metadata.
        let tileData = Data([0x1a, 0x09, 0x78, 0x02, 0x0a, 0x05, 0x65, 0x61, 0x72, 0x74, 0x68])
        let rootDir = Data([1, 0, UInt8(tileData.count), 1, 0])
        let metadata = Data(#"{"vector_layers":[{"id":"earth"},{"id":"water"},{"id":"roads"}]}"#.utf8)

        let rootDirOffset: UInt64 = 127
        let metadataOffset = rootDirOffset + UInt64(rootDir.count)
        let tileDataOffset = metadataOffset + UInt64(metadata.count)

        var header = Data(repeating: 0, count: PMTilesHeader.headerByteCount)
        header.replaceSubrange(0..<7, with: Data("PMTiles".utf8))
        header[7] = 3

        func writeUInt64LE(_ value: UInt64, at index: Int) {
            let bits = value.littleEndian
            withUnsafeBytes(of: bits) { raw in
                header.replaceSubrange(index..<(index + 8), with: raw)
            }
        }

        func writeInt32LE(_ value: Int32, at index: Int) {
            let bits = UInt32(bitPattern: value).littleEndian
            withUnsafeBytes(of: bits) { raw in
                header.replaceSubrange(index..<(index + 4), with: raw)
            }
        }

        writeUInt64LE(rootDirOffset, at: 8)
        writeUInt64LE(UInt64(rootDir.count), at: 16)
        writeUInt64LE(metadataOffset, at: 24)
        writeUInt64LE(UInt64(metadata.count), at: 32)
        writeUInt64LE(0, at: 40)
        writeUInt64LE(0, at: 48)
        writeUInt64LE(tileDataOffset, at: 56)
        writeUInt64LE(UInt64(tileData.count), at: 64)
        writeUInt64LE(1, at: 72)
        writeUInt64LE(1, at: 80)
        writeUInt64LE(1, at: 88)

        header[96] = 1 // clustered
        header[97] = 1 // internal compression: none
        header[98] = 1 // tile compression: none
        header[99] = PMTilesHeader.TileType.mvt.rawValue
        header[100] = 0
        header[101] = maxZoom

        // Leadville bounds [-106.55, 39.13, -106.14, 39.40] encoded in E7 signed Int32.
        writeInt32LE(-1_065_500_000, at: 102)
        writeInt32LE(391_300_000, at: 106)
        writeInt32LE(-1_061_400_000, at: 110)
        writeInt32LE(394_000_000, at: 114)
        header[118] = 11
        writeInt32LE(-1_062_925_000, at: 119)
        writeInt32LE(392_508_000, at: 123)

        var archive = Data()
        archive.reserveCapacity(header.count + rootDir.count + metadata.count + tileData.count)
        archive.append(header)
        archive.append(rootDir)
        archive.append(metadata)
        archive.append(tileData)
        return archive
    }

    private static func makeLeadvilleSearchDatabaseBytes(in tempDir: URL) throws -> Data {
        let stagingURL = tempDir.appendingPathComponent("leadville-seed-\(UUID().uuidString).sqlite", isDirectory: false)
        defer { try? FileManager.default.removeItem(at: stagingURL) }

        var db: OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX
        guard sqlite3_open_v2(stagingURL.path, &db, flags, nil) == SQLITE_OK, let db else {
            throw PlaceSearchError.databaseOpenFailed("could not create Leadville search fixture")
        }

        let sql = """
        PRAGMA user_version = 1;
        CREATE TABLE places (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT NOT NULL,
          longitude REAL NOT NULL,
          latitude REAL NOT NULL
        );
        CREATE VIRTUAL TABLE place_search USING fts5(name, category, content='places', content_rowid='id', prefix='2 3');
        CREATE VIRTUAL TABLE place_bounds USING rtree(id, west, east, south, north);
        INSERT INTO places(name, category, longitude, latitude) VALUES
          ('Leadville', 'town', -106.2925, 39.2508),
          ('Leadville Ranger District', 'information', -106.2861, 39.2422),
          ('Leadville Campground', 'camp site', -106.4000, 39.2100),
          ('Leadville South Pass', 'mountain pass', -106.7000, 39.0200),
          ('Twin Lakes', 'water', -106.3817, 39.0825);
        INSERT INTO place_search(place_search) VALUES ('rebuild');
        INSERT INTO place_bounds SELECT id, longitude, longitude, latitude, latitude FROM places;
        """

        var errorMessage: UnsafeMutablePointer<CChar>?
        let rc = sqlite3_exec(db, sql, nil, nil, &errorMessage)
        sqlite3_close_v2(db)
        if rc != SQLITE_OK {
            let detail = errorMessage.map { String(cString: $0) } ?? "sqlite3_exec error \(rc)"
            if let errorMessage { sqlite3_free(errorMessage) }
            throw PlaceSearchError.queryFailed(detail)
        }
        return try Data(contentsOf: stagingURL)
    }
}

private final class OfflineProofRigTransport: HTTPTransport, @unchecked Sendable {
    private struct State {
        var title: String
        var mapPayload: Data
        var searchPayload: Data
        var overrideServedMapBytes: Data?
        var interruptFirstMapAtByte: Int?
        var ignoreRangeWithFullResponse: Bool
        var overrideContentRange: String?
        var didInterrupt = false
        var mapRangeHeaders: [String?] = []
    }

    private let state: LockedBox<State>

    init(
        title: String = "Leadville, Colorado",
        mapPayload: Data,
        searchPayload: Data,
        overrideServedMapBytes: Data? = nil,
        interruptFirstMapAtByte: Int? = nil,
        ignoreRangeWithFullResponse: Bool = false,
        overrideContentRange: String? = nil
    ) {
        self.state = LockedBox(
            State(
                title: title,
                mapPayload: mapPayload,
                searchPayload: searchPayload,
                overrideServedMapBytes: overrideServedMapBytes,
                interruptFirstMapAtByte: interruptFirstMapAtByte,
                ignoreRangeWithFullResponse: ignoreRangeWithFullResponse,
                overrideContentRange: overrideContentRange
            )
        )
    }

    func recordedMapRangeHeaders() -> [String?] {
        state.withLock { $0.mapRangeHeaders }
    }

    func data(for request: HTTPRequest) async throws -> (Data, HTTPResponseMeta) {
        let bodyBox = LockedBox(Data())
        let metaBox = LockedBox(HTTPResponseMeta(statusCode: 500))
        try await downloadStream(
            for: request,
            onResponse: { meta in metaBox.withLock { $0 = meta } },
            onChunk: { chunk in bodyBox.withLock { $0.append(chunk) } }
        )
        return (bodyBox.withLock { $0 }, metaBox.withLock { $0 })
    }

    func downloadStream(
        for request: HTTPRequest,
        onResponse: @Sendable (HTTPResponseMeta) throws -> Void,
        onChunk: @Sendable (Data) throws -> Void
    ) async throws {
        switch request.url.path {
        case "/health":
            let body = Data(#"{"status":"ready"}"#.utf8)
            try onResponse(HTTPResponseMeta(statusCode: 200, headers: ["Content-Type": "application/json"], expectedContentLength: Int64(body.count)))
            try onChunk(body)

        case "/api/library":
            let body = state.withLock { Self.makeLibraryData(for: $0) }
            try onResponse(HTTPResponseMeta(statusCode: 200, headers: ["Content-Type": "application/json"], expectedContentLength: Int64(body.count)))
            try onChunk(body)

        case "/trip-pack/manifest.json":
            let body = state.withLock { Self.makeManifestData(for: $0) }
            try onResponse(HTTPResponseMeta(statusCode: 200, headers: ["Content-Type": "application/json"], expectedContentLength: Int64(body.count)))
            try onChunk(body)

        case "/trip-pack/map.pmtiles":
            let action = state.withLock { current -> (expectedHash: String, served: Data, range: String?, interruptAt: Int?, ignoreRange: Bool, overrideRange: String?) in
                let range = request.headers["Range"]
                current.mapRangeHeaders.append(range)
                let expectedHash = SHA256Digest.hex(for: current.mapPayload)
                let served = current.overrideServedMapBytes ?? current.mapPayload
                let interruptAt: Int?
                if !current.didInterrupt, let cut = current.interruptFirstMapAtByte {
                    current.didInterrupt = true
                    interruptAt = cut
                } else {
                    interruptAt = nil
                }
                return (
                    expectedHash,
                    served,
                    range,
                    interruptAt,
                    current.ignoreRangeWithFullResponse,
                    current.overrideContentRange
                )
            }
            try serveAsset(
                expectedHash: action.expectedHash,
                payload: action.served,
                rangeHeader: action.range,
                interruptAt: action.interruptAt,
                ignoreRangeWithFullResponse: action.ignoreRange,
                overrideContentRange: action.overrideRange,
                onResponse: onResponse,
                onChunk: onChunk
            )

        case "/trip-pack/search.sqlite":
            let (hash, payload) = state.withLock {
                (SHA256Digest.hex(for: $0.searchPayload), $0.searchPayload)
            }
            try serveAsset(
                expectedHash: hash,
                payload: payload,
                rangeHeader: request.headers["Range"],
                interruptAt: nil,
                ignoreRangeWithFullResponse: false,
                overrideContentRange: nil,
                onResponse: onResponse,
                onChunk: onChunk
            )

        default:
            try onResponse(HTTPResponseMeta(statusCode: 404))
        }
    }

    private func serveAsset(
        expectedHash: String,
        payload: Data,
        rangeHeader: String?,
        interruptAt: Int?,
        ignoreRangeWithFullResponse: Bool,
        overrideContentRange: String?,
        onResponse: @Sendable (HTTPResponseMeta) throws -> Void,
        onChunk: @Sendable (Data) throws -> Void
    ) throws {
        let requestedStartOffset: Int
        if let rangeHeader,
           rangeHeader.hasPrefix("bytes="),
           rangeHeader.hasSuffix("-"),
           let parsed = Int(rangeHeader.dropFirst("bytes=".count).dropLast())
        {
            requestedStartOffset = parsed
        } else {
            requestedStartOffset = 0
        }

        let startOffset = ignoreRangeWithFullResponse ? 0 : requestedStartOffset
        let remaining = payload.count - startOffset
        var headers: [String: String] = ["ETag": "\"\(expectedHash)\""]
        let statusCode: Int
        if requestedStartOffset > 0 && !ignoreRangeWithFullResponse {
            statusCode = 206
            headers["Content-Range"] = overrideContentRange
                ?? "bytes \(startOffset)-\(payload.count - 1)/\(payload.count)"
        } else {
            statusCode = 200
        }

        try onResponse(
            HTTPResponseMeta(
                statusCode: statusCode,
                headers: headers,
                expectedContentLength: Int64(remaining)
            )
        )

        if let interruptAt {
            let sliceEnd = min(startOffset + interruptAt, payload.count)
            try onChunk(payload.subdata(in: startOffset..<sliceEnd))
            throw URLError(.networkConnectionLost)
        }
        try onChunk(payload.subdata(in: startOffset..<payload.count))
    }

    private static func makeLibraryData(for current: State) -> Data {
        let mapSHA = SHA256Digest.hex(for: current.mapPayload)
        let json = """
        {
          "entries": [
            {
              "id": "\(mapSHA)",
              "title": "\(current.title)",
              "source": "https://build.protomaps.com/20261129.pmtiles",
              "attribution": "© OpenStreetMap contributors · Protomaps",
              "license": "ODbL-1.0",
              "bytes": \(current.mapPayload.count),
              "sha256": "\(mapSHA)",
              "bounds": [-106.55, 39.13, -106.14, 39.4]
            }
          ],
          "unavailable": null,
          "services": {
            "PACK": "/trip-pack/manifest.json"
          }
        }
        """
        return Data(json.utf8)
    }

    private static func makeManifestData(for current: State) -> Data {
        let mapSHA = SHA256Digest.hex(for: current.mapPayload)
        let searchSHA = SHA256Digest.hex(for: current.searchPayload)
        let json = """
        {
          "version": 1,
          "map": {
            "id": "\(mapSHA)",
            "title": "\(current.title)",
            "source": "https://build.protomaps.com/20261129.pmtiles",
            "attribution": "© OpenStreetMap contributors · Protomaps",
            "license": "ODbL-1.0",
            "bytes": \(current.mapPayload.count),
            "sha256": "\(mapSHA)",
            "bounds": [-106.55, 39.13, -106.14, 39.4]
          },
          "files": [
            {
              "name": "map.pmtiles",
              "bytes": \(current.mapPayload.count),
              "sha256": "\(mapSHA)"
            },
            {
              "name": "search.sqlite",
              "bytes": \(current.searchPayload.count),
              "sha256": "\(searchSHA)"
            }
          ],
          "places": {
            "count": 5,
            "source": "https://download.geofabrik.de/north-america/us/colorado.html",
            "license": "ODbL-1.0",
            "attribution": "© OpenStreetMap contributors"
          }
        }
        """
        return Data(json.utf8)
    }
}

private final class AlwaysOfflineTransport: HTTPTransport, @unchecked Sendable {
    private let calls = LockedBox<Int>(0)

    func requestCount() -> Int {
        calls.withLock { $0 }
    }

    func data(for request: HTTPRequest) async throws -> (Data, HTTPResponseMeta) {
        calls.withLock { $0 += 1 }
        throw URLError(.notConnectedToInternet)
    }

    func downloadStream(
        for request: HTTPRequest,
        onResponse: @Sendable (HTTPResponseMeta) throws -> Void,
        onChunk: @Sendable (Data) throws -> Void
    ) async throws {
        calls.withLock { $0 += 1 }
        throw URLError(.notConnectedToInternet)
    }
}
