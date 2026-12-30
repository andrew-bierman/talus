import Foundation
#if canImport(FoundationNetworking)
@preconcurrency import FoundationNetworking
#endif

/// Outbound HTTP request descriptor used by `TalusAPIClient` and `PackDownloader`.
public struct HTTPRequest: Sendable, Equatable {
    public var url: URL
    public var method: String
    public var headers: [String: String]

    public init(url: URL, method: String = "GET", headers: [String: String] = [:]) {
        self.url = url
        self.method = method
        self.headers = headers
    }
}

/// Normalized HTTP response headers and status metadata.
public struct HTTPResponseMeta: Sendable, Equatable {
    public let statusCode: Int
    public let headers: [String: String]
    public let expectedContentLength: Int64

    public init(statusCode: Int, headers: [String: String] = [:], expectedContentLength: Int64 = -1) {
        self.statusCode = statusCode
        var normalized: [String: String] = [:]
        normalized.reserveCapacity(headers.count)
        for (key, value) in headers {
            normalized[Self.lowercaseHeaderKey(key)] = value
        }
        self.headers = normalized
        self.expectedContentLength = expectedContentLength
    }

    init(statusCode: Int, normalizedHeaders: [String: String], expectedContentLength: Int64) {
        self.statusCode = statusCode
        self.headers = normalizedHeaders
        self.expectedContentLength = expectedContentLength
    }

    public func value(forHeader name: String) -> String? {
        headers[Self.lowercaseHeaderKey(name)]
    }

    fileprivate static func lowercaseHeaderKey(_ key: String) -> String {
        var needsLowercase = false
        for byte in key.utf8 {
            if byte >= 0x80 {
                return key.lowercased()
            }
            if byte >= 0x41 && byte <= 0x5A {
                needsLowercase = true
            }
        }
        guard needsLowercase else { return key }
        var bytes = [UInt8]()
        bytes.reserveCapacity(key.utf8.count)
        for byte in key.utf8 {
            bytes.append((byte >= 0x41 && byte <= 0x5A) ? (byte &+ 0x20) : byte)
        }
        return String(decoding: bytes, as: UTF8.self)
    }
}

/// Transport abstraction enabling real `URLSession` networking and deterministic offline/interruption tests.
public protocol HTTPTransport: Sendable {
    func data(for request: HTTPRequest) async throws -> (Data, HTTPResponseMeta)
    func downloadStream(
        for request: HTTPRequest,
        onResponse: @Sendable (HTTPResponseMeta) throws -> Void,
        onChunk: @Sendable (Data) throws -> Void
    ) async throws
}

/// Production `URLSession` transport that disables automatic redirect following to match Talus `transfer.go`.
public final class URLSessionHTTPTransport: HTTPTransport, @unchecked Sendable {
    private let session: URLSession
    private let delegate: SessionStreamDelegate

    public init(
        requestTimeout: TimeInterval = 30,
        resourceTimeout: TimeInterval = 3600
    ) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = requestTimeout
        configuration.timeoutIntervalForResource = resourceTimeout
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.urlCache = nil
        let delegate = SessionStreamDelegate()
        self.delegate = delegate
        self.session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
    }

    deinit {
        session.finishTasksAndInvalidate()
    }

    public func data(for request: HTTPRequest) async throws -> (Data, HTTPResponseMeta) {
        let urlRequest = makeURLRequest(from: request)
        return try await performDataTask(urlRequest)
    }

    public func downloadStream(
        for request: HTTPRequest,
        onResponse: @Sendable (HTTPResponseMeta) throws -> Void,
        onChunk: @Sendable (Data) throws -> Void
    ) async throws {
        try Task.checkCancellation()
        let urlRequest = makeURLRequest(from: request)
        let (stream, continuation) = AsyncThrowingStream<SessionStreamDelegate.Event, any Error>.makeStream()
        let task = session.dataTask(with: urlRequest)
        delegate.register(taskID: task.taskIdentifier, continuation: continuation)
        continuation.onTermination = { [weak task] _ in
            task?.cancel()
        }
        task.resume()
        do {
            for try await event in stream {
                try Task.checkCancellation()
                switch event {
                case .response(let meta):
                    try onResponse(meta)
                case .chunk(let data):
                    try onChunk(data)
                }
            }
            try Task.checkCancellation()
        } catch {
            task.cancel()
            throw Self.normalizedCancellation(error)
        }
    }

    private func makeURLRequest(from request: HTTPRequest) -> URLRequest {
        var urlRequest = URLRequest(url: request.url)
        urlRequest.httpMethod = request.method
        urlRequest.cachePolicy = .reloadIgnoringLocalCacheData
        for (header, value) in request.headers {
            urlRequest.setValue(value, forHTTPHeaderField: header)
        }
        return urlRequest
    }

    private func performDataTask(_ request: URLRequest) async throws -> (Data, HTTPResponseMeta) {
        let taskBox = LockedBox<URLSessionDataTask?>(nil)
        do {
            return try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { continuation in
                    let task = session.dataTask(with: request) { data, response, error in
                        if let error {
                            continuation.resume(throwing: error)
                            return
                        }
                        guard let response else {
                            continuation.resume(throwing: TalusAPIError.invalidResponse("missing URLResponse"))
                            return
                        }
                        do {
                            let meta = try Self.makeResponseMeta(from: response)
                            continuation.resume(returning: (data ?? Data(), meta))
                        } catch {
                            continuation.resume(throwing: error)
                        }
                    }
                    taskBox.withLock { $0 = task }
                    task.resume()
                    // Covers a cancellation that arrived before the handler could see the task.
                    if Task.isCancelled {
                        task.cancel()
                    }
                }
            } onCancel: {
                taskBox.withLock { $0 }?.cancel()
            }
        } catch {
            throw Self.normalizedCancellation(error)
        }
    }

    /// `URLSession` reports a cancelled Swift task as `URLError.cancelled`; callers expect `CancellationError`.
    private static func normalizedCancellation(_ error: any Error) -> any Error {
        if Task.isCancelled, (error as? URLError)?.code == .cancelled {
            return CancellationError()
        }
        return error
    }

    fileprivate static func makeResponseMeta(from response: URLResponse) throws -> HTTPResponseMeta {
        guard let http = response as? HTTPURLResponse else {
            throw TalusAPIError.invalidResponse("expected HTTPURLResponse")
        }
        var headers: [String: String] = [:]
        headers.reserveCapacity(http.allHeaderFields.count)
        for (key, value) in http.allHeaderFields {
            let keyString = (key as? String) ?? String(describing: key)
            let valueString = (value as? String) ?? String(describing: value)
            headers[HTTPResponseMeta.lowercaseHeaderKey(keyString)] = valueString
        }
        let contentLength: Int64
        if let rawLength = headers["content-length"], let parsed = Int64(rawLength) {
            contentLength = parsed
        } else {
            contentLength = http.expectedContentLength
        }
        return HTTPResponseMeta(
            statusCode: http.statusCode,
            normalizedHeaders: headers,
            expectedContentLength: contentLength
        )
    }
}

private final class SessionStreamDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    enum Event: Sendable {
        case response(HTTPResponseMeta)
        case chunk(Data)
    }

    private let lock = NSLock()
    private var continuations: [Int: AsyncThrowingStream<Event, any Error>.Continuation] = [:]

    func register(taskID: Int, continuation: AsyncThrowingStream<Event, any Error>.Continuation) {
        lock.lock()
        continuations[taskID] = continuation
        lock.unlock()
    }

    private func continuation(for taskID: Int) -> AsyncThrowingStream<Event, any Error>.Continuation? {
        lock.lock()
        defer { lock.unlock() }
        return continuations[taskID]
    }

    private func finish(taskID: Int, throwing error: (any Error)? = nil) {
        lock.lock()
        let continuation = continuations.removeValue(forKey: taskID)
        lock.unlock()
        continuation?.finish(throwing: error)
    }

    #if canImport(Darwin)
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void
    ) {
        handleResponse(dataTask: dataTask, response: response, completionHandler: completionHandler)
    }
    #else
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        handleResponse(dataTask: dataTask, response: response, completionHandler: completionHandler)
    }
    #endif

    private func handleResponse(
        dataTask: URLSessionDataTask,
        response: URLResponse,
        completionHandler: (URLSession.ResponseDisposition) -> Void
    ) {
        guard let continuation = continuation(for: dataTask.taskIdentifier) else {
            completionHandler(.allow)
            return
        }
        do {
            let meta = try URLSessionHTTPTransport.makeResponseMeta(from: response)
            continuation.yield(.response(meta))
            completionHandler(.allow)
        } catch {
            completionHandler(.cancel)
            finish(taskID: dataTask.taskIdentifier, throwing: error)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let continuation = continuation(for: dataTask.taskIdentifier) else { return }
        if !data.isEmpty {
            continuation.yield(.chunk(data))
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        finish(taskID: task.taskIdentifier, throwing: error)
    }
}

public enum TalusAPIError: Error, LocalizedError, Sendable, Equatable {
    case invalidBaseURL(String)
    case invalidResponse(String)
    case unexpectedStatus(statusCode: Int, problem: ProblemDetails?)
    case decodingFailed(String)

    public var errorDescription: String? {
        switch self {
        case .invalidBaseURL(let url):
            return "Invalid Talus rig URL: \(url)."
        case .invalidResponse(let detail):
            return "Invalid HTTP response from Talus rig: \(detail)."
        case .unexpectedStatus(let statusCode, let problem):
            if let detail = problem?.detail, !detail.isEmpty {
                return "\(detail) (HTTP \(statusCode))."
            }
            if let title = problem?.title, !title.isEmpty {
                return "\(title) (HTTP \(statusCode))."
            }
            return "Talus rig returned HTTP \(statusCode)."
        case .decodingFailed(let detail):
            return "Could not decode Talus API payload: \(detail)."
        }
    }
}

/// Typed Swift 6 OpenAPI client for the Talus Huma v2 server (`GET /health`, `GET /api/library`, `GET /trip-pack/manifest.json`).
public struct TalusAPIClient: Sendable {
    public let baseURL: URL
    private let transport: any HTTPTransport
    private static let sharedDecoder = LockedBox(JSONDecoder())

    public init(baseURL: URL, transport: any HTTPTransport = URLSessionHTTPTransport()) throws {
        guard let validated = TalusURLValidator.validatedWebURL(baseURL.absoluteString) else {
            throw TalusAPIError.invalidBaseURL(baseURL.absoluteString)
        }
        self.baseURL = validated
        self.transport = transport
    }

    public init(rigAddress: String, transport: any HTTPTransport = URLSessionHTTPTransport()) throws {
        let normalized = Self.normalizeRigAddress(rigAddress)
        guard let validated = TalusURLValidator.validatedWebURL(normalized) else {
            throw TalusAPIError.invalidBaseURL(rigAddress)
        }
        self.baseURL = validated
        self.transport = transport
    }

    /// Normalizes a user-entered rig host or manifest URL into the appliance root URL.
    public static func normalizeRigAddress(_ input: String) -> String {
        var trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty, !trimmed.contains("://") {
            trimmed = "http://\(trimmed)"
        }
        guard var components = URLComponents(string: trimmed) else {
            return trimmed
        }
        if components.path == "/trip-pack/manifest.json" {
            components.path = ""
        } else if components.path.hasSuffix("/trip-pack/manifest.json") {
            components.path = String(components.path.dropLast("/trip-pack/manifest.json".count))
        }
        components.query = nil
        components.fragment = nil
        return components.url?.absoluteString ?? trimmed
    }

    /// Operation `getHealth` (`GET /health`).
    public func getHealth() async throws -> HealthStatus {
        let endpoint = try endpointURL(path: "/health")
        let (data, meta) = try await transport.data(
            for: HTTPRequest(url: endpoint, headers: ["Accept": "application/json"])
        )
        try ensureSuccess(data: data, meta: meta)
        do {
            let status = try Self.sharedDecoder.withLock { try $0.decode(HealthStatus.self, from: data) }
            guard status.isReady else {
                throw TalusAPIError.invalidResponse("unexpected health status '\(status.status)'")
            }
            return status
        } catch let error as TalusAPIError {
            throw error
        } catch {
            throw TalusAPIError.decodingFailed(error.localizedDescription)
        }
    }

    /// Operation `getLibrary` (`GET /api/library`).
    public func getLibrary() async throws -> LibraryInventory {
        let endpoint = try endpointURL(path: "/api/library")
        let (data, meta) = try await transport.data(
            for: HTTPRequest(url: endpoint, headers: ["Accept": "application/json"])
        )
        try ensureSuccess(data: data, meta: meta)
        do {
            return try Self.sharedDecoder.withLock { try $0.decode(LibraryInventory.self, from: data) }
        } catch {
            throw TalusAPIError.decodingFailed(error.localizedDescription)
        }
    }

    /// Fetches and validates `/trip-pack/manifest.json` from the rig (or a custom manifest URL).
    public func getTripPackManifest(manifestURL: URL? = nil) async throws -> TripPackManifest {
        let target: URL
        if let manifestURL {
            guard let validated = TalusURLValidator.validatedWebURL(manifestURL.absoluteString) else {
                throw PackError.invalidManifestURL(manifestURL.absoluteString)
            }
            target = validated
        } else {
            target = try endpointURL(path: "/trip-pack/manifest.json")
        }
        let (data, meta) = try await transport.data(
            for: HTTPRequest(url: target, headers: ["Accept": "application/json"])
        )
        try ensureSuccess(data: data, meta: meta)
        return try TripPackManifest.decode(from: data)
    }

    private func endpointURL(path: String) throws -> URL {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw TalusAPIError.invalidBaseURL(baseURL.absoluteString)
        }
        let basePath = components.path.hasSuffix("/")
            ? String(components.path.dropLast())
            : components.path
        components.path = basePath + path
        guard let url = components.url else {
            throw TalusAPIError.invalidBaseURL(baseURL.absoluteString)
        }
        return url
    }

    private func ensureSuccess(data: Data, meta: HTTPResponseMeta) throws {
        guard meta.statusCode == 200 else {
            let problem = try? Self.sharedDecoder.withLock { try $0.decode(ProblemDetails.self, from: data) }
            throw TalusAPIError.unexpectedStatus(statusCode: meta.statusCode, problem: problem)
        }
    }
}
