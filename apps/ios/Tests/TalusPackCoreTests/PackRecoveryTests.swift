import Foundation
import Testing
#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#endif
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import TalusPackCore

@Suite("Pack recovery, rig changes, cancellation & storage limits")
struct PackRecoveryTests {
    private static let address = "http://talus.local:8090/trip-pack/manifest.json"

    @Test("A rig update between requests never installs one pack under another pack's identifier")
    func rigUpdateBetweenRequestsKeepsPackIdentity() async throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let first = RigPack(map: "map-v1", search: "search-v1")
        let second = RigPack(map: "map-v2-longer", search: "search-v2")
        let rig = RigTransport(first)
        rig.afterManifest { $0.pack = second }

        let store = PackStore(rootDirectoryURL: root, transport: rig)
        // The rig now serves v2 assets, so the v1 transfer must stop instead of publishing v2 as v1.
        await #expect(throws: PackError.self) {
            _ = try await store.fetchAndActivate(manifestAddress: Self.address)
        }
        #expect(try await store.listInstalledPacks().isEmpty)

        let installed = try await store.fetchAndActivate(manifestAddress: Self.address)
        #expect(try installed.versionID == second.versionID())
        #expect(try PackVerifier.verify(directoryURL: installed.directoryURL) == installed.manifest)
    }

    @Test("Downloading again repairs a damaged active pack, and a failed repair leaves it in place")
    func damagedActivePackIsRepaired() async throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let rig = RigTransport(RigPack(map: "map-v1", search: "search-v1"))
        let store = PackStore(rootDirectoryURL: root, transport: rig)
        let installed = try await store.fetchAndActivate(manifestAddress: Self.address)

        try Data("MAP-V1".utf8).write(to: installed.mapFileURL)
        rig.update { $0.assetStatus = 503 }
        await #expect(throws: PackError.self) {
            _ = try await store.fetchAndActivate(manifestAddress: Self.address)
        }
        #expect(try Data(contentsOf: installed.mapFileURL) == Data("MAP-V1".utf8))

        rig.update { $0.assetStatus = nil }
        #expect(try await store.fetchAndActivate(manifestAddress: Self.address) == installed)
        #expect(try PackVerifier.verify(directoryURL: installed.directoryURL) == installed.manifest)

        // A removal cut short by a crash leaves a directory with files missing.
        try FileManager.default.removeItem(at: installed.searchDatabaseURL)
        #expect(try await store.fetchAndActivate(manifestAddress: Self.address) == installed)
        #expect(try PackVerifier.verify(directoryURL: installed.directoryURL) == installed.manifest)
        #expect(try visibleNames(in: root) == ["active", installed.versionID].sorted())
    }

    @Test("Installing a rebuilt region clears its stale partial but keeps another region's paused transfer")
    func supersededPartialIsRemoved() async throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let old = RigPack(map: "map-v1", search: "search-v1")
        let other = RigPack(title: "Moab", map: "moab-map", search: "moab-search")
        let rig = RigTransport(old)
        let store = PackStore(rootDirectoryURL: root, transport: rig)
        rig.update { $0.cutAssetAt = 3 }
        for pack in [old, other] {
            rig.update { $0.pack = pack }
            await #expect(throws: URLError.self) {
                _ = try await store.fetchAndActivate(manifestAddress: Self.address)
            }
        }
        let otherPartial = "\(try other.versionID()).partial"
        let oldPartial = "\(try old.versionID()).partial"
        #expect(try visibleNames(in: root) == [oldPartial, otherPartial].sorted())

        rig.update {
            $0.cutAssetAt = nil
            $0.pack = RigPack(map: "map-v2", search: "search-v2")
        }
        let installed = try await store.fetchAndActivate(manifestAddress: Self.address)
        #expect(try visibleNames(in: root) == ["active", installed.versionID, otherPartial].sorted())
    }

    @Test("Pausing while the last file arrives keeps the staged pack without publishing it")
    func pauseBeforePublishKeepsStagedPack() async throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let rig = RigTransport(RigPack(map: "map-v1", search: "search-v1"))
        let store = PackStore(rootDirectoryURL: root, transport: rig)
        rig.update { $0.cancelDuringSearch = true }

        let transfer = Task { try await store.fetchAndActivate(manifestAddress: Self.address) }
        await #expect(throws: CancellationError.self) { _ = try await transfer.value }
        #expect(try await store.installedPack() == nil)
        #expect(try visibleNames(in: root).allSatisfy { $0.hasSuffix(".partial") })

        rig.update { $0.cancelDuringSearch = false }
        let requestsBeforeResume = rig.assetRequestCount()
        _ = try await store.fetchAndActivate(manifestAddress: Self.address)
        #expect(rig.assetRequestCount() == requestsBeforeResume)
    }

    @Test("Cancelling a request to a silent rig ends promptly with CancellationError", .timeLimit(.minutes(1)))
    func cancellingSilentRigRequest() async throws {
        // A listening socket completes the TCP handshake in the kernel but never answers the request.
        let (socketFD, port) = try listenOnLoopback()
        defer { _ = close(socketFD) }
        let transport = URLSessionHTTPTransport(requestTimeout: 20)
        let url = try #require(URL(string: "http://127.0.0.1:\(port)/trip-pack/manifest.json"))
        let request = Task { try await transport.data(for: HTTPRequest(url: url)) }
        try await Task.sleep(for: .milliseconds(300))

        let cancelledAt = ContinuousClock.now
        request.cancel()
        await #expect(throws: CancellationError.self) { _ = try await request.value }
        #expect(ContinuousClock.now - cancelledAt < .seconds(10))
    }

    @Test("Asset failures name the real cause instead of a version mismatch", arguments: [
        (404, "HTTP 404"), (503, "HTTP 503"), (412, "changed during the transfer"),
    ])
    func assetFailureMessages(status: Int, expected: String) async throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let rig = RigTransport(RigPack(map: "map-v1", search: "search-v1"))
        rig.update { $0.assetStatus = status }
        do {
            _ = try await PackStore(rootDirectoryURL: root, transport: rig).fetchAndActivate(manifestAddress: Self.address)
            Issue.record("transfer should fail")
        } catch {
            #expect(error.localizedDescription.contains(expected))
            #expect(!error.localizedDescription.contains("mismatch"))
        }
    }

    @Test("Capacity check counts staged bytes and keeps a reserve for field data")
    func capacityCheck() throws {
        let stage = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: stage) }
        let manifest = try RigPack(map: "0123456789", search: "01234").manifest()
        let reserve = PackDownloader.reservedFreeBytes

        #expect(throws: PackError.insufficientStorage(requiredBytes: 15, availableBytes: reserve + 14)) {
            try PackDownloader.ensureCapacity(for: manifest, stageURL: stage, availableBytes: reserve + 14)
        }
        try PackDownloader.ensureCapacity(for: manifest, stageURL: stage, availableBytes: reserve + 15)

        try Data("0123".utf8).write(to: stage.appendingPathComponent("map.pmtiles"))
        try PackDownloader.ensureCapacity(for: manifest, stageURL: stage, availableBytes: reserve + 11)
    }

    @Test("A pack larger than the disk is refused before any asset is requested")
    func oversizedPackIsRefusedUpFront() async throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        var pack = RigPack(map: "map-v1", search: "search-v1")
        pack.declaredMapBytes = 1 << 60
        let rig = RigTransport(pack)
        do {
            _ = try await PackStore(rootDirectoryURL: root, transport: rig).fetchAndActivate(manifestAddress: Self.address)
            Issue.record("transfer should fail")
        } catch PackError.insufficientStorage {
            #expect(rig.assetRequestCount() == 0)
        }
    }

    @Test("Rejects file sizes whose total overflows instead of trapping")
    func rejectOverflowingSizes() throws {
        var pack = RigPack(map: "map-v1", search: "search-v1")
        pack.declaredMapBytes = .max
        let body = pack.manifestData()
        #expect(throws: PackError.invalidManifest("trip pack file sizes are out of range")) {
            try TripPackManifest.decode(from: body)
        }
    }

    private func visibleNames(in directory: URL) throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: directory.path).filter { !$0.hasPrefix(".") }.sorted()
    }

    private func listenOnLoopback() throws -> (Int32, UInt16) {
        #if canImport(Glibc)
        let fd = socket(AF_INET, Int32(SOCK_STREAM.rawValue), 0)
        #else
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        #endif
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = UInt32(0x7F00_0001).bigEndian
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let ready = withUnsafeMutablePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, length) == 0 && listen(fd, 4) == 0 && getsockname(fd, $0, &length) == 0
            }
        }
        try #require(fd >= 0 && ready)
        return (fd, UInt16(bigEndian: address.sin_port))
    }
}

func makeTemporaryDirectory() throws -> URL {
    let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("talus-recovery-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

private struct RigPack: Sendable {
    var title = "Leadville, Colorado"
    var map: Data
    var search: Data
    var declaredMapBytes: Int64?

    init(title: String = "Leadville, Colorado", map: String, search: String) {
        self.title = title
        self.map = Data(map.utf8)
        self.search = Data(search.utf8)
    }

    func manifest() throws -> TripPackManifest {
        try TripPackManifest.decode(from: manifestData())
    }

    func versionID() throws -> String {
        SHA256Digest.hex(for: try manifest().canonicalJSONData())
    }

    func manifestData() -> Data {
        let mapBytes = declaredMapBytes ?? Int64(map.count)
        let mapSHA = SHA256Digest.hex(for: map)
        return Data("""
        {"version": 1,
         "map": {"id": "\(mapSHA)", "title": "\(title)", "source": "https://example.com/a.pmtiles",
                 "attribution": "OSM", "license": "ODbL-1.0", "bytes": \(mapBytes), "sha256": "\(mapSHA)",
                 "bounds": [-106.55, 39.13, -106.14, 39.4]},
         "files": [{"name": "map.pmtiles", "bytes": \(mapBytes), "sha256": "\(mapSHA)"},
                   {"name": "search.sqlite", "bytes": \(search.count), "sha256": "\(SHA256Digest.hex(for: search))"}],
         "places": {"count": 1, "source": "https://example.com/places"}}
        """.utf8)
    }
}

/// Rig double honouring `If-Match` and `Range` like `http.ServeContent`, with switchable faults.
private final class RigTransport: HTTPTransport, @unchecked Sendable {
    struct State {
        var pack: RigPack
        var assetStatus: Int?
        var cutAssetAt: Int?
        var cancelDuringSearch = false
        var afterManifest: ((inout State) -> Void)?
        var assetRequests = 0
    }

    private let state: LockedBox<State>

    init(_ pack: RigPack) {
        state = LockedBox(State(pack: pack))
    }

    func update(_ body: (inout State) -> Void) {
        state.withLock(body)
    }

    func afterManifest(_ hook: @escaping (inout State) -> Void) {
        state.withLock { $0.afterManifest = hook }
    }

    func assetRequestCount() -> Int {
        state.withLock { $0.assetRequests }
    }

    func data(for request: HTTPRequest) async throws -> (Data, HTTPResponseMeta) {
        let body = LockedBox(Data())
        let meta = LockedBox(HTTPResponseMeta(statusCode: 500))
        try await downloadStream(
            for: request,
            onResponse: { value in meta.withLock { $0 = value } },
            onChunk: { chunk in body.withLock { $0.append(chunk) } }
        )
        return (body.withLock { $0 }, meta.withLock { $0 })
    }

    func downloadStream(
        for request: HTTPRequest,
        onResponse: @Sendable (HTTPResponseMeta) throws -> Void,
        onChunk: @Sendable (Data) throws -> Void
    ) async throws {
        if request.url.lastPathComponent == "manifest.json" {
            let body = state.withLock { current in
                let data = current.pack.manifestData()
                let hook = current.afterManifest
                current.afterManifest = nil
                hook?(&current)
                return data
            }
            try onResponse(HTTPResponseMeta(statusCode: 200, expectedContentLength: Int64(body.count)))
            try onChunk(body)
            return
        }
        let current = state.withLock { value in
            value.assetRequests += 1
            return value
        }
        let isSearch = request.url.lastPathComponent == "search.sqlite"
        let payload = isSearch ? current.pack.search : current.pack.map
        let etag = "\"\(SHA256Digest.hex(for: payload))\""
        if let status = current.assetStatus ?? (request.headers["If-Match"] == etag ? nil : 412) {
            try onResponse(HTTPResponseMeta(statusCode: status))
            return
        }
        let start = request.headers["Range"].flatMap { Int($0.dropFirst("bytes=".count).dropLast()) } ?? 0
        var headers = ["ETag": etag]
        if start > 0 {
            headers["Content-Range"] = "bytes \(start)-\(payload.count - 1)/\(payload.count)"
        }
        try onResponse(HTTPResponseMeta(
            statusCode: start > 0 ? 206 : 200,
            headers: headers,
            expectedContentLength: Int64(payload.count - start)
        ))
        if let cut = current.cutAssetAt {
            try onChunk(payload.subdata(in: start..<cut))
            throw URLError(.networkConnectionLost)
        }
        try onChunk(payload.subdata(in: start..<payload.count))
        if isSearch, current.cancelDuringSearch {
            withUnsafeCurrentTask { $0?.cancel() }
        }
    }
}
