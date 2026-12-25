import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

/// Minimal Talus rig on 127.0.0.1, which a Simulator app shares with its test runner.
///
/// Serves `/health`, `/api/library`, and the trip pack with ETag and single `Range` support, one response per
/// connection. `stop()` returns only after the port is closed, so later requests are refused.
final class FixtureRigServer: @unchecked Sendable {
    let port: UInt16
    var baseURL: String { "http://127.0.0.1:\(port)" }
    var manifestURL: String { "\(baseURL)/trip-pack/manifest.json" }

    private struct State {
        var isStopping = false
        var stallMapAfterBytes: Int?
        var mapRanges: [String] = []
    }

    private let pack: FixtureTripPack
    private let lock = NSLock()
    private var state = State()
    private let didClose = DispatchSemaphore(value: 0)

    /// - Parameter stallMapAfterBytes: The first basemap response sends this many bytes and then hangs until the
    ///   client disconnects, giving a test time to pause the transfer.
    init(pack: FixtureTripPack, stallMapAfterBytes: Int? = nil) throws {
        self.pack = pack
        state.stallMapAfterBytes = stallMapAfterBytes

        #if canImport(Darwin)
        let listener = socket(AF_INET, SOCK_STREAM, 0)
        #else
        let listener = socket(AF_INET, Int32(SOCK_STREAM.rawValue), 0)
        #endif
        guard listener >= 0 else { throw FixtureError.socket("socket: errno \(errno)") }

        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = 0
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let bound = withUnsafeMutablePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { generic in
                bind(listener, generic, length) == 0
                    && listen(listener, 16) == 0
                    && getsockname(listener, generic, &length) == 0
            }
        }
        guard bound else {
            let code = errno
            close(listener)
            throw FixtureError.socket("bind: errno \(code)")
        }
        port = UInt16(bigEndian: address.sin_port)
        Thread.detachNewThread { [self] in acceptConnections(on: listener) }
    }

    /// `Range` header values received for the basemap.
    var mapRanges: [String] {
        withState { $0.mapRanges }
    }

    func stop() {
        let wasStopping = withState { state in
            defer { state.isStopping = true }
            return state.isStopping
        }
        guard !wasStopping else { return }
        _ = didClose.wait(timeout: .now() + 5)
    }

    private func withState<R>(_ body: (inout State) -> R) -> R {
        lock.lock()
        defer { lock.unlock() }
        return body(&state)
    }

    private var isStopping: Bool {
        withState { $0.isStopping }
    }

    private func acceptConnections(on listener: Int32) {
        while !isStopping {
            guard Self.isReadable(listener, milliseconds: 50) else { continue }
            let connection = accept(listener, nil, nil)
            guard connection >= 0 else { continue }
            #if canImport(Darwin)
            var enabled: Int32 = 1
            setsockopt(connection, SOL_SOCKET, SO_NOSIGPIPE, &enabled, socklen_t(MemoryLayout<Int32>.size))
            #endif
            Thread.detachNewThread { [self] in
                respond(on: connection)
                close(connection)
            }
        }
        close(listener)
        didClose.signal()
    }

    private static func isReadable(_ descriptor: Int32, milliseconds: Int32) -> Bool {
        var entry = pollfd(fd: descriptor, events: Int16(POLLIN), revents: 0)
        return poll(&entry, 1, milliseconds) > 0
    }

    private func respond(on connection: Int32) {
        guard let request = readRequest(on: connection) else { return }
        switch request.path {
        case "/health":
            sendBody(Data(#"{"status":"ready"}"#.utf8), on: connection)
        case "/api/library":
            sendBody(pack.libraryJSON, on: connection)
        case "/trip-pack/manifest.json":
            sendBody(pack.manifestJSON, on: connection)
        case "/trip-pack/map.pmtiles":
            let stall = withState { state -> Int? in
                if let range = request.range { state.mapRanges.append(range) }
                defer { state.stallMapAfterBytes = nil }
                return state.stallMapAfterBytes
            }
            sendAsset(pack.map, range: request.range, stallAfter: stall, on: connection)
        case "/trip-pack/search.sqlite":
            sendAsset(pack.search, range: request.range, stallAfter: nil, on: connection)
        default:
            sendBody(Data("{}".utf8), status: "404 Not Found", on: connection)
        }
    }

    private func readRequest(on connection: Int32) -> (path: String, range: String?)? {
        var received = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while received.range(of: Data("\r\n\r\n".utf8)) == nil {
            guard !isStopping, received.count < 64 * 1024 else { return nil }
            guard Self.isReadable(connection, milliseconds: 100) else { continue }
            let count = recv(connection, &buffer, buffer.count, 0)
            guard count > 0 else { return nil }
            received.append(contentsOf: buffer[0..<count])
        }
        let lines = String(decoding: received, as: UTF8.self).components(separatedBy: "\r\n")
        let requestLine = lines[0].split(separator: " ")
        guard requestLine.count >= 2 else { return nil }
        let range = lines.first { $0.lowercased().hasPrefix("range:") }
            .map { $0.dropFirst("range:".count).trimmingCharacters(in: .whitespaces) }
        return (String(requestLine[1]), range)
    }

    private func sendBody(_ body: Data, status: String = "200 OK", on connection: Int32) {
        sendAll(Self.head(status: status, length: body.count, extra: ["Content-Type: application/json"]) + body, on: connection)
    }

    private func sendAsset(_ asset: Data, range: String?, stallAfter: Int?, on connection: Int32) {
        var offset = 0
        if let range, range.hasPrefix("bytes="), range.hasSuffix("-"),
           let start = Int(range.dropFirst("bytes=".count).dropLast()), (1..<asset.count).contains(start)
        {
            offset = start
        }
        var extra = ["Content-Type: application/octet-stream", "ETag: \"\(FixtureTripPack.sha256(asset))\""]
        if offset > 0 {
            extra.append("Content-Range: bytes \(offset)-\(asset.count - 1)/\(asset.count)")
        }
        let body = asset.subdata(in: offset..<asset.count)
        let status = offset > 0 ? "206 Partial Content" : "200 OK"
        sendAll(Self.head(status: status, length: body.count, extra: extra), on: connection)
        guard let stallAfter, stallAfter < body.count else {
            sendAll(body, on: connection)
            return
        }
        sendAll(body.subdata(in: 0..<stallAfter), on: connection)
        // The client sends nothing more, so the socket turns readable only when it disconnects.
        while !isStopping, !Self.isReadable(connection, milliseconds: 100) {}
    }

    private static func head(status: String, length: Int, extra: [String]) -> Data {
        let lines = ["HTTP/1.1 \(status)", "Content-Length: \(length)", "Connection: close"] + extra
        return Data((lines.joined(separator: "\r\n") + "\r\n\r\n").utf8)
    }

    private func sendAll(_ data: Data, on connection: Int32) {
        #if canImport(Darwin)
        let flags: Int32 = 0
        #else
        let flags = Int32(MSG_NOSIGNAL)
        #endif
        data.withUnsafeBytes { bytes in
            var sent = 0
            while sent < bytes.count, let base = bytes.baseAddress {
                let count = send(connection, base + sent, bytes.count - sent, flags)
                guard count > 0 else { return }
                sent += count
            }
        }
    }
}
