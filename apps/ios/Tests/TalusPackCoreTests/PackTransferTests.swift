import Foundation
import Testing
@testable import TalusPackCore

@Suite("Resumable HTTP Range Pack Transfer & Atomic Publish Tests")
struct PackTransferTests {
    private let mapPayload = Data("PMTiles-regional-vector-payload-for-leadville".utf8)
    private let searchPayload = Data("SQLite-search-index-payload-for-leadville".utf8)

    @Test("Interrupted download leaves no destination, resumes via HTTP Range, and publishes atomically")
    func resumeInterruptedTransferAndPublishAtomically() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let server = MockTripPackTransport(
            mapPayload: mapPayload,
            searchPayload: searchPayload,
            interruptFirstMapAtByte: 12
        )
        let downloader = PackDownloader(transport: server)
        let destination = tempDir.appendingPathComponent("leadville-trip", isDirectory: true)
        let partial = tempDir.appendingPathComponent("leadville-trip.partial", isDirectory: true)

        await #expect(throws: (any Error).self) {
            try await downloader.fetchPack(
                from: "http://talus.local:8090/trip-pack/manifest.json",
                to: destination
            )
        }

        #expect(!FileManager.default.fileExists(atPath: destination.path))
        #expect(FileManager.default.fileExists(atPath: partial.path))

        let manifest = try await downloader.fetchPack(
            from: "http://talus.local:8090/trip-pack/manifest.json",
            to: destination
        )

        #expect(manifest.map.title == "Leadville, Colorado")
        #expect(FileManager.default.fileExists(atPath: destination.path))
        #expect(!FileManager.default.fileExists(atPath: partial.path))

        let recordedRanges = server.recordedMapRangeHeaders()
        #expect(recordedRanges == [nil, "bytes=12-"])

        let verified = try PackVerifier.verify(directoryURL: destination)
        #expect(verified == manifest)
        #expect(try Data(contentsOf: destination.appendingPathComponent("map.pmtiles")) == mapPayload)
        #expect(try Data(contentsOf: destination.appendingPathComponent("search.sqlite")) == searchPayload)
    }

    @Test("Corrupted bytes failing SHA-256 verification are rejected inline before requesting remaining files")
    func rejectCorruptAssetBeforePublish() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let searchRequested = LockedBox(false)
        let corruptMap = Data(repeating: UInt8(ascii: "x"), count: mapPayload.count)
        let server = MockTripPackTransport(
            mapPayload: mapPayload,
            searchPayload: searchPayload,
            overrideServedMapBytes: corruptMap,
            onSearchRequested: {
                searchRequested.withLock { $0 = true }
            }
        )
        let downloader = PackDownloader(transport: server)
        let destination = tempDir.appendingPathComponent("damaged-pack", isDirectory: true)
        let partialMap = tempDir
            .appendingPathComponent("damaged-pack.partial", isDirectory: true)
            .appendingPathComponent("map.pmtiles", isDirectory: false)

        await #expect(throws: PackError.checksumMismatch(
            fileName: "map.pmtiles",
            expectedBytes: Int64(mapPayload.count),
            actualBytes: Int64(corruptMap.count),
            expectedSHA256: SHA256Digest.hex(for: mapPayload),
            actualSHA256: SHA256Digest.hex(for: corruptMap)
        )) {
            try await downloader.fetchPack(
                from: "http://talus.local:8090/trip-pack/manifest.json",
                to: destination
            )
        }
        #expect(!FileManager.default.fileExists(atPath: destination.path))
        // Inline SHA-256 catches corruption immediately without downloading search.sqlite and clears bad staged bytes.
        #expect(!searchRequested.withLock { $0 })
        #expect((try? Data(contentsOf: partialMap))?.isEmpty == true)
    }

    @Test("Resumed transfer with corrupted staged prefix is still caught before publish")
    func rejectCorruptPrefixOnResumedTransfer() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let server = MockTripPackTransport(
            mapPayload: mapPayload,
            searchPayload: searchPayload,
            interruptFirstMapAtByte: 12
        )
        let downloader = PackDownloader(transport: server)
        let destination = tempDir.appendingPathComponent("corrupt-resume", isDirectory: true)
        let partialMap = tempDir
            .appendingPathComponent("corrupt-resume.partial", isDirectory: true)
            .appendingPathComponent("map.pmtiles", isDirectory: false)

        await #expect(throws: (any Error).self) {
            try await downloader.fetchPack(
                from: "http://talus.local:8090/trip-pack/manifest.json",
                to: destination
            )
        }

        // Tamper with the staged prefix before resuming with HTTP 206.
        var tampered = try Data(contentsOf: partialMap)
        tampered[0] ^= 0xFF
        try tampered.write(to: partialMap)

        await #expect(throws: PackError.self) {
            try await downloader.fetchPack(
                from: "http://talus.local:8090/trip-pack/manifest.json",
                to: destination
            )
        }
        #expect(!FileManager.default.fileExists(atPath: destination.path))
    }

    @Test("HTTP 200 fallback on resumed transfer rewinds, verifies inline, and publishes cleanly")
    func resumeFallingBackToFullHTTP200VerifiesInline() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let server = MockTripPackTransport(
            mapPayload: mapPayload,
            searchPayload: searchPayload,
            interruptFirstMapAtByte: 12,
            ignoreRangeOnRetry: true
        )
        let downloader = PackDownloader(transport: server)
        let destination = tempDir.appendingPathComponent("http200-fallback", isDirectory: true)

        await #expect(throws: (any Error).self) {
            try await downloader.fetchPack(
                from: "http://talus.local:8090/trip-pack/manifest.json",
                to: destination
            )
        }

        let manifest = try await downloader.fetchPack(
            from: "http://talus.local:8090/trip-pack/manifest.json",
            to: destination
        )
        #expect(try PackVerifier.verify(directoryURL: destination) == manifest)
        #expect(try Data(contentsOf: destination.appendingPathComponent("map.pmtiles")) == mapPayload)
    }

    @Test("Destination created mid-transfer aborts publish without touching existing directory")
    func destinationClaimedDuringTransferAbortsCleanly() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let claimed = tempDir.appendingPathComponent("claimed-pack", isDirectory: true)
        let server = MockTripPackTransport(
            mapPayload: mapPayload,
            searchPayload: searchPayload,
            onSearchRequested: {
                try FileManager.default.createDirectory(at: claimed, withIntermediateDirectories: true)
            }
        )
        let downloader = PackDownloader(transport: server)

        await #expect(throws: PackError.destinationAlreadyExists(claimed.standardizedFileURL.path)) {
            try await downloader.fetchPack(
                from: "http://talus.local:8090/trip-pack/manifest.json",
                to: claimed
            )
        }
        let contents = try FileManager.default.contentsOfDirectory(atPath: claimed.path)
        #expect(contents.isEmpty)
    }

    @Test("PackStore preserves active verified pack when a subsequent pack update fails verification")
    func packStorePreservesActivePackAcrossFailedUpdate() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let server = MockTripPackTransport(mapPayload: mapPayload, searchPayload: searchPayload)
        let store = PackStore(rootDirectoryURL: tempDir, transport: server)

        let activeV1 = try await store.fetchAndActivate(
            manifestAddress: "http://talus.local:8090/trip-pack/manifest.json"
        )
        #expect(activeV1.manifest.map.title == "Leadville, Colorado")

        let nextMap = Data("Updated-PMTiles-v2-payload".utf8)
        server.reconfigure(
            title: "Leadville Updated",
            mapPayload: nextMap,
            searchPayload: searchPayload,
            overrideServedMapBytes: Data(repeating: UInt8(ascii: "!"), count: nextMap.count)
        )

        await #expect(throws: PackError.self) {
            try await store.fetchAndActivate(
                manifestAddress: "http://talus.local:8090/trip-pack/manifest.json"
            )
        }

        let stillActive = try await store.installedPack(verifyDigests: true)
        #expect(stillActive == activeV1)
    }

    private func makeTemporaryDirectory() throws -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-ios-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }
}

private final class MockTripPackTransport: HTTPTransport, @unchecked Sendable {
    private struct State {
        var title: String
        var mapPayload: Data
        var searchPayload: Data
        var overrideServedMapBytes: Data?
        var interruptFirstMapAtByte: Int?
        var ignoreRangeOnRetry = false
        var didInterrupt = false
        var mapRangeHeaders: [String?] = []
        var onSearchRequested: (@Sendable () throws -> Void)?
    }

    private let state: LockedBox<State>

    init(
        title: String = "Leadville, Colorado",
        mapPayload: Data,
        searchPayload: Data,
        overrideServedMapBytes: Data? = nil,
        interruptFirstMapAtByte: Int? = nil,
        ignoreRangeOnRetry: Bool = false,
        onSearchRequested: (@Sendable () throws -> Void)? = nil
    ) {
        self.state = LockedBox(
            State(
                title: title,
                mapPayload: mapPayload,
                searchPayload: searchPayload,
                overrideServedMapBytes: overrideServedMapBytes,
                interruptFirstMapAtByte: interruptFirstMapAtByte,
                ignoreRangeOnRetry: ignoreRangeOnRetry,
                onSearchRequested: onSearchRequested
            )
        )
    }

    func reconfigure(
        title: String,
        mapPayload: Data,
        searchPayload: Data,
        overrideServedMapBytes: Data?
    ) {
        state.withLock { current in
            current.title = title
            current.mapPayload = mapPayload
            current.searchPayload = searchPayload
            current.overrideServedMapBytes = overrideServedMapBytes
        }
    }

    func recordedMapRangeHeaders() -> [String?] {
        state.withLock { $0.mapRangeHeaders }
    }

    func data(for request: HTTPRequest) async throws -> (Data, HTTPResponseMeta) {
        let box = LockedBox(Data())
        let metaBox = LockedBox(HTTPResponseMeta(statusCode: 500))
        try await downloadStream(
            for: request,
            onResponse: { meta in metaBox.withLock { $0 = meta } },
            onChunk: { chunk in box.withLock { $0.append(chunk) } }
        )
        return (box.withLock { $0 }, metaBox.withLock { $0 })
    }

    func downloadStream(
        for request: HTTPRequest,
        onResponse: @Sendable (HTTPResponseMeta) throws -> Void,
        onChunk: @Sendable (Data) throws -> Void
    ) async throws {
        switch request.url.path {
        case "/trip-pack/manifest.json":
            let body = state.withLock { Self.makeManifestData(for: $0) }
            let meta = HTTPResponseMeta(
                statusCode: 200,
                headers: ["Content-Type": "application/json"],
                expectedContentLength: Int64(body.count)
            )
            try onResponse(meta)
            try onChunk(body)

        case "/trip-pack/map.pmtiles":
            let action = state.withLock { current -> (expectedHash: String, served: Data, range: String?, interruptAt: Int?) in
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
                let effectiveRange = (current.ignoreRangeOnRetry && interruptAt == nil) ? nil : range
                return (expectedHash, served, effectiveRange, interruptAt)
            }
            try serveAsset(
                expectedHash: action.expectedHash,
                payload: action.served,
                rangeHeader: action.range,
                interruptAt: action.interruptAt,
                onResponse: onResponse,
                onChunk: onChunk
            )

        case "/trip-pack/search.sqlite":
            let hook = state.withLock { $0.onSearchRequested }
            try hook?()
            let (hash, payload) = state.withLock {
                (SHA256Digest.hex(for: $0.searchPayload), $0.searchPayload)
            }
            try serveAsset(
                expectedHash: hash,
                payload: payload,
                rangeHeader: request.headers["Range"],
                interruptAt: nil,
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
        onResponse: @Sendable (HTTPResponseMeta) throws -> Void,
        onChunk: @Sendable (Data) throws -> Void
    ) throws {
        let startOffset: Int
        if let rangeHeader,
           rangeHeader.hasPrefix("bytes="),
           rangeHeader.hasSuffix("-"),
           let parsed = Int(rangeHeader.dropFirst("bytes=".count).dropLast())
        {
            startOffset = parsed
        } else {
            startOffset = 0
        }

        let remaining = payload.count - startOffset
        var headers: [String: String] = ["ETag": "\"\(expectedHash)\""]
        let statusCode: Int
        if startOffset > 0 {
            statusCode = 206
            headers["Content-Range"] = "bytes \(startOffset)-\(payload.count - 1)/\(payload.count)"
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
            "count": 2,
            "source": "https://download.geofabrik.de/north-america/us/colorado.html",
            "license": "ODbL-1.0",
            "attribution": "© OpenStreetMap contributors"
          }
        }
        """
        return Data(json.utf8)
    }
}
