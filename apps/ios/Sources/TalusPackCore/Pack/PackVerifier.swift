import Dispatch
import Foundation

/// Summary of an on-disk trip pack integrity check.
public struct PackIntegrityReport: Sendable, Equatable {
    public let manifest: TripPackManifest
    public let pmtilesHeader: PMTilesHeader?
    public let sqliteQuickCheckOK: Bool
    public let verifiedByteCount: Int64

    public init(
        manifest: TripPackManifest,
        pmtilesHeader: PMTilesHeader?,
        sqliteQuickCheckOK: Bool,
        verifiedByteCount: Int64
    ) {
        self.manifest = manifest
        self.pmtilesHeader = pmtilesHeader
        self.sqliteQuickCheckOK = sqliteQuickCheckOK
        self.verifiedByteCount = verifiedByteCount
    }
}

private final class IndexedVerificationErrorBox: @unchecked Sendable {
    private let lock = NSLock()
    private var errors: [Int: any Error] = [:]
    private var earliestFailedIndex = Int.max

    func record(_ error: any Error, at index: Int) {
        lock.lock()
        errors[index] = error
        if index < earliestFailedIndex {
            earliestFailedIndex = index
        }
        lock.unlock()
    }

    /// Returns `true` once an earlier manifest entry has already failed, so later
    /// workers can stop hashing without breaking deterministic manifest-order reporting.
    func hasFailureBefore(index: Int) -> Bool {
        lock.lock()
        let failedEarlier = earliestFailedIndex < index
        lock.unlock()
        return failedEarlier
    }

    func firstError(count: Int) -> (any Error)? {
        lock.lock()
        defer { lock.unlock() }
        for index in 0..<count {
            if let error = errors[index] {
                return error
            }
        }
        return nil
    }
}

/// Verifies local trip pack directories matching `verifyPack` and `verifyPackFiles` in Talus `pack.go`.
public enum PackVerifier {
    public static func readManifest(in directoryURL: URL) throws -> TripPackManifest {
        let manifestURL = directoryURL.appendingPathComponent(TripPackConstants.manifestFileName, isDirectory: false)
        let values = try manifestURL.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isSymbolicLink != true, values.isRegularFile == true else {
            throw PackError.nonRegularFile(TripPackConstants.manifestFileName)
        }
        if let size = values.fileSize, size > TripPackConstants.maxManifestBytes {
            throw PackError.manifestTooLarge
        }
        let handle = try FileHandle(forReadingFrom: manifestURL)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: TripPackConstants.maxManifestBytes + 1) ?? Data()
        return try TripPackManifest.decode(from: data)
    }

    @discardableResult
    public static func verify(directoryURL: URL) throws -> TripPackManifest {
        let manifest = try readManifest(in: directoryURL)
        try verifyFiles(in: directoryURL, manifest: manifest)
        return manifest
    }

    public static func verifyFiles(in directoryURL: URL, manifest: TripPackManifest) throws {
        try verifyFiles(in: directoryURL, files: manifest.files)
    }

    static func verifyFiles(in directoryURL: URL, files: [PackFile]) throws {
        if files.count <= 1 {
            for expected in files {
                try verifySingleFile(expected, in: directoryURL)
            }
            return
        }

        // Hash pack artifacts concurrently while preserving deterministic
        // manifest-order error reporting (matching Go pack.go).
        let errorBox = IndexedVerificationErrorBox()
        DispatchQueue.concurrentPerform(iterations: files.count) { index in
            do {
                try verifySingleFile(
                    files[index],
                    in: directoryURL,
                    shouldCancel: { errorBox.hasFailureBefore(index: index) }
                )
            } catch {
                errorBox.record(error, at: index)
            }
        }
        if let firstError = errorBox.firstError(count: files.count) {
            throw firstError
        }
    }

    private static func verifySingleFile(
        _ expected: PackFile,
        in directoryURL: URL,
        shouldCancel: (@Sendable () -> Bool)? = nil
    ) throws {
        let fileURL = directoryURL.appendingPathComponent(expected.name, isDirectory: false)
        _ = try SHA256Digest.verifyRegularFile(
            at: fileURL,
            fileName: expected.name,
            expectedBytes: expected.bytes,
            expectedSHA256: expected.sha256,
            shouldCancel: shouldCancel
        )
    }

    /// Runs full SHA-256 verification plus PMTiles v3 header bounds check and SQLite `PRAGMA quick_check`.
    public static func verifyDeep(directoryURL: URL) throws -> PackIntegrityReport {
        let manifest = try verify(directoryURL: directoryURL)
        let mapURL = directoryURL.appendingPathComponent(TripPackConstants.mapFileName, isDirectory: false)
        let header = try PMTilesHeader.read(from: mapURL)
        if let expectedBounds = manifest.map.bounds, header.bounds != expectedBounds {
            throw PackError.invalidPMTilesArchive("PMTiles header coverage differs from manifest bounds")
        }
        let searchURL = directoryURL.appendingPathComponent(TripPackConstants.searchFileName, isDirectory: false)
        let index = try PlaceSearchIndex(databaseURL: searchURL)
        let quickCheckOK = try index.runQuickCheck()
        guard quickCheckOK else {
            throw PackError.invalidManifest("search.sqlite failed PRAGMA quick_check")
        }
        return PackIntegrityReport(
            manifest: manifest,
            pmtilesHeader: header,
            sqliteQuickCheckOK: quickCheckOK,
            verifiedByteCount: manifest.totalBytes
        )
    }
}
