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
            normalized[key.lowercased()] = value
        }
        self.headers = normalized
        self.expectedContentLength = expectedContentLength
    }

    public func value(forHeader name: String) -> String? {
        headers[name.lowercased()]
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
        onResponse: @Sendable @escaping (HTTPResponseMeta) throws -> Void,
        onChunk: @Sendable @escaping (Data) throws -> Void
    ) async throws {
        try Task.checkCancellation()
        let urlRequest = makeURLRequest(from: request)
        let taskBox = LockedBox<URLSessionDataTask?>(nil)
        do {
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
                    let task = session.dataTask(with: urlRequest)
                    delegate.register(
                        taskID: task.taskIdentifier,
                        onResponse: onResponse,
                        onChunk: onChunk,
                        continuation: continuation
                    )
                    taskBox.withLock { $0 = task }
                    task.resume()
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
        for (key, value) in http.allHeaderFields {
            headers[String(describing: key).lowercased()] = String(describing: value)
        }
        let contentLength: Int64
        if let rawLength = headers["content-length"], let parsed = Int64(rawLength) {
            contentLength = parsed
        } else {
            contentLength = http.expectedContentLength
        }
        return HTTPResponseMeta(
            statusCode: http.statusCode,
            headers: headers,
            expectedContentLength: contentLength
        )
    }
}

private final class SessionStreamDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private struct Handler {
        let onResponse: @Sendable (HTTPResponseMeta) throws -> Void
        let onChunk: @Sendable (Data) throws -> Void
        let continuation: CheckedContinuation<Void, any Error>
    }

    private let lock = NSLock()
    private var handlers: [Int: Handler] = [:]

    func register(
        taskID: Int,
        onResponse: @Sendable @escaping (HTTPResponseMeta) throws -> Void,
        onChunk: @Sendable @escaping (Data) throws -> Void,
        continuation: CheckedContinuation<Void, any Error>
    ) {
        lock.lock()
        handlers[taskID] = Handler(onResponse: onResponse, onChunk: onChunk, continuation: continuation)
        lock.unlock()
    }

    private func handler(for taskID: Int) -> Handler? {
        lock.lock()
        defer { lock.unlock() }
        return handlers[taskID]
    }

    private func finish(taskID: Int, result: Result<Void, any Error>) {
        lock.lock()
        let handler = handlers.removeValue(forKey: taskID)
        lock.unlock()
        handler?.continuation.resume(with: result)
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
        guard let handler = handler(for: dataTask.taskIdentifier) else {
            completionHandler(.allow)
            return
        }
        do {
            let meta = try URLSessionHTTPTransport.makeResponseMeta(from: response)
            try handler.onResponse(meta)
            completionHandler(.allow)
        } catch {
            completionHandler(.cancel)
            finish(taskID: dataTask.taskIdentifier, result: .failure(error))
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let handler = handler(for: dataTask.taskIdentifier) else { return }
        do {
            try handler.onChunk(data)
        } catch {
            dataTask.cancel()
            finish(taskID: dataTask.taskIdentifier, result: .failure(error))
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        if let error {
            finish(taskID: task.taskIdentifier, result: .failure(error))
        } else {
            finish(taskID: task.taskIdentifier, result: .success(()))
        }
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
            let status = try JSONDecoder().decode(HealthStatus.self, from: data)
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
            return try JSONDecoder().decode(LibraryInventory.self, from: data)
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
            let problem = try? JSONDecoder().decode(ProblemDetails.self, from: data)
            throw TalusAPIError.unexpectedStatus(statusCode: meta.statusCode, problem: problem)
        }
    }
}
