import Foundation
#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#elseif canImport(Musl)
import Musl
#endif

/// Byte-level transfer progress emitted during `PackDownloader.fetchPack` and `PackStore.fetch`.
public struct TransferProgress: Sendable, Equatable {
    public let completedBytes: Int64
    public let totalBytes: Int64
    public let currentFile: String

    public init(completedBytes: Int64, totalBytes: Int64, currentFile: String) {
        self.completedBytes = completedBytes
        self.totalBytes = totalBytes
        self.currentFile = currentFile
    }

    public var fractionCompleted: Double {
        guard totalBytes > 0 else { return 0 }
        return min(max(Double(completedBytes) / Double(totalBytes), 0), 1)
    }
}

/// Resumable HTTP Range downloader with sibling `.partial` staging, `flock` locking, `fsync`,
/// SHA-256 verification, and atomic rename matching Talus `transfer.go`.
public struct PackDownloader: Sendable {
    private let transport: any HTTPTransport

    public init(transport: any HTTPTransport = URLSessionHTTPTransport()) {
        self.transport = transport
    }

    @discardableResult
    public func fetchPack(
        from manifestAddress: String,
        to destinationURL: URL,
        onProgress: @Sendable (TransferProgress) -> Void = { _ in }
    ) async throws -> TripPackManifest {
        guard let manifestURL = TalusURLValidator.validatedWebURL(manifestAddress) else {
            throw PackError.invalidManifestURL(manifestAddress)
        }
        return try await fetchPack(from: manifestURL, to: destinationURL, onProgress: onProgress)
    }

    @discardableResult
    public func fetchPack(
        from manifestURL: URL,
        to destinationURL: URL,
        onProgress: @Sendable (TransferProgress) -> Void = { _ in }
    ) async throws -> TripPackManifest {
        guard let validatedManifestURL = TalusURLValidator.validatedWebURL(manifestURL.absoluteString) else {
            throw PackError.invalidManifestURL(manifestURL.absoluteString)
        }
        let cleanDestination = destinationURL.standardizedFileURL
        try Self.ensureDestinationDoesNotExist(cleanDestination)

        let manifest = try await downloadManifest(from: validatedManifestURL)
        try await fetchPack(
            manifest: manifest,
            manifestURL: validatedManifestURL,
            to: cleanDestination,
            onProgress: onProgress
        )
        return manifest
    }

    /// Downloads the files of an already-fetched manifest, so the published directory always holds that exact pack.
    func fetchPack(
        manifest: TripPackManifest,
        manifestURL: URL,
        to destinationURL: URL,
        onProgress: @Sendable (TransferProgress) -> Void
    ) async throws {
        let cleanDestination = destinationURL.standardizedFileURL
        try Self.ensureDestinationDoesNotExist(cleanDestination)
        let canonicalManifestBytes = try manifest.canonicalJSONData()

        let parentDirectory = cleanDestination.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: parentDirectory, withIntermediateDirectories: true)

        let stageURL = parentDirectory.appendingPathComponent(
            cleanDestination.lastPathComponent + ".partial",
            isDirectory: true
        )
        try Self.createStagingDirectoryIfNeeded(at: stageURL)

        let lock = try DirectoryLock(directoryURL: stageURL)
        defer { lock.close() }

        try Self.ensureDestinationDoesNotExist(cleanDestination)
        try Self.ensureConsistentStageManifest(
            stageURL: stageURL,
            canonicalManifestBytes: canonicalManifestBytes
        )
        try Self.ensureCapacity(
            for: manifest,
            stageURL: stageURL,
            availableBytes: Self.availableCapacity(at: stageURL)
        )

        var unverifiedFiles: [PackFile] = []
        var completedPriorFiles: Int64 = 0
        for file in manifest.files {
            try Task.checkCancellation()
            guard let assetURL = URL(string: file.name, relativeTo: manifestURL)?.absoluteURL else {
                throw PackError.invalidManifestURL(file.name)
            }
            let verifiedInline = try await fetchPackFile(
                assetURL: assetURL,
                stageURL: stageURL,
                expected: file,
                priorBytes: completedPriorFiles,
                totalPackBytes: manifest.totalBytes,
                onProgress: onProgress
            )
            if !verifiedInline {
                unverifiedFiles.append(file)
            }
            completedPriorFiles += file.bytes
        }

        if !unverifiedFiles.isEmpty {
            try PackVerifier.verifyFiles(in: stageURL, files: unverifiedFiles)
        }
        // Hashing a large pack takes seconds; a pause during it keeps the staged files for the next attempt.
        try Task.checkCancellation()
        try lock.sync()
        try Self.ensureDestinationDoesNotExist(cleanDestination)

        guard rename(stageURL.path, cleanDestination.path) == 0 else {
            let code = errno
            if code == EEXIST || code == ENOTEMPTY {
                throw PackError.destinationAlreadyExists(cleanDestination.path)
            }
            throw PackError.transferFailed("atomic rename failed (errno \(code))")
        }
        try Self.syncDirectory(at: parentDirectory)
    }

    func downloadManifest(from url: URL) async throws -> TripPackManifest {
        let buffer = LockedBox(Data())
        let statusBox = LockedBox(0)

        try await transport.downloadStream(
            for: HTTPRequest(url: url, headers: ["Accept": "application/json"]),
            onResponse: { meta in
                statusBox.withLock { $0 = meta.statusCode }
                guard meta.statusCode == 200 else {
                    throw PackError.transferFailed("manifest request failed (HTTP \(meta.statusCode))")
                }
                if meta.expectedContentLength > Int64(TripPackConstants.maxManifestBytes) {
                    throw PackError.manifestTooLarge
                }
            },
            onChunk: { chunk in
                try buffer.withLock { data in
                    if data.count + chunk.count > TripPackConstants.maxManifestBytes {
                        throw PackError.manifestTooLarge
                    }
                    data.append(chunk)
                }
            }
        )

        let rawData = buffer.withLock { $0 }
        return try TripPackManifest.decode(from: rawData)
    }

    /// Downloads or resumes a single pack file and returns `true` when its full byte length
    /// and SHA-256 digest have already been verified (eliminating a redundant post-transfer disk read).
    private func fetchPackFile(
        assetURL: URL,
        stageURL: URL,
        expected: PackFile,
        priorBytes: Int64,
        totalPackBytes: Int64,
        onProgress: @Sendable (TransferProgress) -> Void
    ) async throws -> Bool {
        let fileURL = stageURL.appendingPathComponent(expected.name, isDirectory: false)
        if !FileManager.default.fileExists(atPath: fileURL.path) {
            let created = FileManager.default.createFile(
                atPath: fileURL.path,
                contents: nil,
                attributes: [.posixPermissions: 0o600]
            )
            guard created else {
                throw PackError.transferFailed("could not create partial file \(expected.name)")
            }
        }

        let values = try fileURL.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        guard values.isSymbolicLink != true, values.isRegularFile == true else {
            throw PackError.nonRegularFile(expected.name)
        }

        let handle = try FileHandle(forUpdating: fileURL)
        defer { try? handle.close() }

        let initialSize = Int64(try handle.seekToEnd())
        if initialSize == expected.bytes {
            let observed = try SHA256Digest.describeRegularFile(at: fileURL)
            if observed.bytes == expected.bytes, observed.sha256 == expected.sha256 {
                try handle.synchronize()
                onProgress(
                    TransferProgress(
                        completedBytes: priorBytes + expected.bytes,
                        totalBytes: totalPackBytes,
                        currentFile: expected.name
                    )
                )
                return true
            }
        }

        let startOffset: Int64
        if initialSize >= expected.bytes {
            try handle.truncate(atOffset: 0)
            startOffset = 0
        } else {
            startOffset = max(0, initialSize)
        }
        try handle.seek(toOffset: UInt64(startOffset))

        var headers: [String: String] = [
            "If-Match": expected.etag,
            "Accept-Encoding": "identity",
        ]
        if startOffset > 0 {
            headers["Range"] = "bytes=\(startOffset)-"
        }

        onProgress(
            TransferProgress(
                completedBytes: priorBytes + startOffset,
                totalBytes: totalPackBytes,
                currentFile: expected.name
            )
        )

        struct TransferState: Sendable {
            var startOffset: Int64
            var expectedRemaining: Int64
            var received: Int64
            var inlineHasher: StreamHasher?
        }

        let transferState = LockedBox(
            TransferState(
                startOffset: startOffset,
                expectedRemaining: expected.bytes - startOffset,
                received: 0,
                inlineHasher: nil
            )
        )
        let handleBox = UncheckedSendableFileHandle(handle)

        try await transport.downloadStream(
            for: HTTPRequest(url: assetURL, headers: headers),
            onResponse: { meta in
                if meta.statusCode == 412 {
                    throw PackError.transferFailed(
                        "\(expected.name): the rig's trip pack changed during the transfer; start the download again"
                    )
                }
                guard (200..<300).contains(meta.statusCode) else {
                    throw PackError.transferFailed(
                        "\(expected.name): asset request failed (HTTP \(meta.statusCode))"
                    )
                }
                guard meta.value(forHeader: "ETag") == expected.etag else {
                    throw PackError.transferFailed(
                        "\(expected.name): asset version mismatch (HTTP \(meta.statusCode))"
                    )
                }
                if let encoding = meta.value(forHeader: "Content-Encoding"),
                   !encoding.isEmpty,
                   encoding.caseInsensitiveCompare("identity") != .orderedSame
                {
                    throw PackError.transferFailed("\(expected.name): unexpected content encoding '\(encoding)'")
                }

                let activeStartOffset: Int64
                let activeExpectedRemaining: Int64
                if startOffset > 0 {
                    if meta.statusCode == 206 {
                        let expectedRange = "bytes \(startOffset)-\(expected.bytes - 1)/\(expected.bytes)"
                        guard meta.value(forHeader: "Content-Range") == expectedRange else {
                            throw PackError.transferFailed(
                                "\(expected.name): server did not return the requested byte range"
                            )
                        }
                        activeStartOffset = startOffset
                        activeExpectedRemaining = expected.bytes - startOffset
                    } else if meta.statusCode == 200 {
                        // A server or proxy may ignore Range and send the whole file: rewind instead of stranding .partial.
                        try handleBox.handle.truncate(atOffset: 0)
                        try handleBox.handle.seek(toOffset: 0)
                        activeStartOffset = 0
                        activeExpectedRemaining = expected.bytes
                    } else {
                        throw PackError.transferFailed(
                            "\(expected.name): server did not return the requested byte range"
                        )
                    }
                } else {
                    guard meta.statusCode == 200 else {
                        throw PackError.transferFailed(
                            "\(expected.name): asset request failed (HTTP \(meta.statusCode))"
                        )
                    }
                    activeStartOffset = 0
                    activeExpectedRemaining = expected.bytes
                }

                if meta.expectedContentLength >= 0, meta.expectedContentLength != activeExpectedRemaining {
                    throw PackError.transferFailed("\(expected.name): unexpected content length")
                }
                transferState.withLock { state in
                    state.startOffset = activeStartOffset
                    state.expectedRemaining = activeExpectedRemaining
                    state.received = 0
                    // Hash fresh HTTP 200 streams inline so we avoid re-reading multi-GB packs from flash.
                    state.inlineHasher = activeStartOffset == 0 ? StreamHasher() : nil
                }
            },
            onChunk: { chunk in
                let totalForFile = try transferState.withLock { state -> Int64 in
                    let updated = state.received + Int64(chunk.count)
                    if updated > state.expectedRemaining {
                        throw PackError.transferFailed(
                            "\(expected.name): asset response exceeded expected byte length"
                        )
                    }
                    try handleBox.handle.write(contentsOf: chunk)
                    state.inlineHasher?.update(chunk)
                    state.received = updated
                    return state.startOffset + updated
                }
                onProgress(
                    TransferProgress(
                        completedBytes: priorBytes + totalForFile,
                        totalBytes: totalPackBytes,
                        currentFile: expected.name
                    )
                )
            }
        )

        let finalState = transferState.withLock { $0 }
        guard finalState.received == finalState.expectedRemaining else {
            throw PackError.transferFailed(
                "\(expected.name): incomplete response (\(finalState.startOffset + finalState.received)/\(expected.bytes) bytes)"
            )
        }
        if var inlineHasher = finalState.inlineHasher {
            let actualSHA256 = inlineHasher.finalizeHex()
            guard actualSHA256 == expected.sha256 else {
                try? handle.truncate(atOffset: 0)
                throw PackError.checksumMismatch(
                    fileName: expected.name,
                    expectedBytes: expected.bytes,
                    actualBytes: finalState.received,
                    expectedSHA256: expected.sha256,
                    actualSHA256: actualSHA256
                )
            }
            try handle.synchronize()
            return true
        }
        try handle.synchronize()
        return false
    }

    /// Space left free after a transfer so waypoints and track checkpoints can still be written.
    static let reservedFreeBytes: Int64 = 16 * 1024 * 1024

    static func ensureCapacity(for manifest: TripPackManifest, stageURL: URL, availableBytes: Int64?) throws {
        guard let availableBytes else { return }
        var remaining: Int64 = 0
        for file in manifest.files {
            let path = stageURL.appendingPathComponent(file.name, isDirectory: false).path
            let attributes = try? FileManager.default.attributesOfItem(atPath: path)
            let staged = (attributes?[.size] as? NSNumber)?.int64Value ?? 0
            remaining += max(0, file.bytes - staged)
        }
        guard remaining == 0 || remaining <= availableBytes - reservedFreeBytes else {
            throw PackError.insufficientStorage(requiredBytes: remaining, availableBytes: max(0, availableBytes))
        }
    }

    private static func availableCapacity(at url: URL) -> Int64? {
        #if canImport(Darwin) && !os(watchOS)
        // Counts space iOS can purge on demand, which the plain free-block count leaves out. Not offered on watchOS.
        if let capacity = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
            .volumeAvailableCapacityForImportantUsage, capacity > 0
        {
            return capacity
        }
        #endif
        let attributes = try? FileManager.default.attributesOfFileSystem(forPath: url.path)
        return (attributes?[.systemFreeSize] as? NSNumber)?.int64Value
    }

    static func ensureDestinationDoesNotExist(_ url: URL) throws {
        var statBuf = stat()
        if lstat(url.path, &statBuf) == 0 {
            throw PackError.destinationAlreadyExists(url.path)
        }
        let code = errno
        if code != ENOENT {
            throw PackError.transferFailed("unable to inspect destination \(url.path) (errno \(code))")
        }
    }

    static func createStagingDirectoryIfNeeded(at stageURL: URL) throws {
        var statBuf = stat()
        if lstat(stageURL.path, &statBuf) == 0 {
            guard (statBuf.st_mode & S_IFMT) == S_IFDIR else {
                throw PackError.nonRegularFile(stageURL.lastPathComponent)
            }
            return
        }
        try FileManager.default.createDirectory(
            at: stageURL,
            withIntermediateDirectories: false,
            attributes: [.posixPermissions: 0o700]
        )
    }

    static func ensureConsistentStageManifest(stageURL: URL, canonicalManifestBytes: Data) throws {
        let manifestURL = stageURL.appendingPathComponent(TripPackConstants.manifestFileName, isDirectory: false)
        if FileManager.default.fileExists(atPath: manifestURL.path) {
            let storedRaw = try Data(contentsOf: manifestURL)
            let storedManifest = try TripPackManifest.decode(from: storedRaw)
            let storedCanonical = try storedManifest.canonicalJSONData()
            guard storedCanonical == canonicalManifestBytes else {
                throw PackError.stagingConflict("partial pack has a different manifest; choose a new destination")
            }
            return
        }
        try writeSyncedFileAtomically(
            data: canonicalManifestBytes,
            pendingName: ".manifest.pending",
            targetURL: manifestURL,
            in: stageURL
        )
    }

    static func writeSyncedFileAtomically(
        data: Data,
        pendingName: String,
        targetURL: URL,
        in directoryURL: URL
    ) throws {
        let pendingURL = directoryURL.appendingPathComponent(pendingName, isDirectory: false)
        try? FileManager.default.removeItem(at: pendingURL)
        guard FileManager.default.createFile(
            atPath: pendingURL.path,
            contents: nil,
            attributes: [.posixPermissions: 0o600]
        ) else {
            throw PackError.transferFailed("could not create temporary file \(pendingName)")
        }
        defer { try? FileManager.default.removeItem(at: pendingURL) }

        let handle = try FileHandle(forWritingTo: pendingURL)
        try handle.write(contentsOf: data)
        try handle.synchronize()
        try handle.close()

        guard rename(pendingURL.path, targetURL.path) == 0 else {
            throw PackError.transferFailed("could not promote \(pendingName) (errno \(errno))")
        }
        try syncDirectory(at: directoryURL)
    }

    static func syncDirectory(at directoryURL: URL) throws {
        let fd = open(directoryURL.path, O_RDONLY)
        guard fd >= 0 else {
            throw PackError.transferFailed("could not open directory \(directoryURL.path) for fsync")
        }
        defer { _ = close(fd) }
        guard fsync(fd) == 0 else {
            throw PackError.transferFailed("directory fsync failed for \(directoryURL.path) (errno \(errno))")
        }
    }
}

final class DirectoryLock {
    private var fd: Int32

    init(directoryURL: URL) throws {
        #if canImport(Darwin)
        let flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW
        #else
        let flags = O_RDONLY
        #endif
        let opened = open(directoryURL.path, flags)
        guard opened >= 0 else {
            throw PackError.transferFailed("could not open staging directory \(directoryURL.path) (errno \(errno))")
        }
        if flock(opened, LOCK_EX | LOCK_NB) != 0 {
            let code = errno
            _ = DarwinOrGlibcClose(opened)
            throw PackError.partialLockBusy("\(directoryURL.path) (errno \(code))")
        }
        self.fd = opened
    }

    func sync() throws {
        guard fd >= 0, fsync(fd) == 0 else {
            throw PackError.transferFailed("staging directory fsync failed (errno \(errno))")
        }
    }

    func close() {
        if fd >= 0 {
            _ = DarwinOrGlibcClose(fd)
            fd = -1
        }
    }

    deinit {
        close()
    }
}

private func DarwinOrGlibcClose(_ fd: Int32) -> Int32 {
    #if canImport(Darwin)
    return Darwin.close(fd)
    #elseif canImport(Glibc)
    return Glibc.close(fd)
    #elseif canImport(Musl)
    return Musl.close(fd)
    #endif
}

final class LockedBox<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value

    init(_ value: Value) {
        self.value = value
    }

    func withLock<R>(_ body: (inout Value) throws -> R) rethrows -> R {
        lock.lock()
        defer { lock.unlock() }
        return try body(&value)
    }
}

private struct UncheckedSendableFileHandle: @unchecked Sendable {
    let handle: FileHandle

    init(_ handle: FileHandle) {
        self.handle = handle
    }
}
