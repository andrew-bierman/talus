import Foundation
#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#elseif canImport(Musl)
import Musl
#endif

private func posixReadSlice(_ fd: Int32, _ buf: UnsafeMutableRawPointer, _ count: Int) -> Int {
    read(fd, buf, count)
}

private struct CompanionCacheFileIdentity: Equatable, Sendable {
    let dev: UInt64
    let ino: UInt64
    let size: Int64
    let mtimeSec: Int64
    let mtimeNsec: Int64
    let ctimeSec: Int64
    let ctimeNsec: Int64

    static func read(atPath path: String) -> CompanionCacheFileIdentity? {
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
        return CompanionCacheFileIdentity(
            dev: UInt64(truncatingIfNeeded: st.st_dev),
            ino: UInt64(truncatingIfNeeded: st.st_ino),
            size: Int64(truncatingIfNeeded: st.st_size),
            mtimeSec: mSec,
            mtimeNsec: mNsec,
            ctimeSec: cSec,
            ctimeNsec: cNsec
        )
    }
}

private final class CompanionCacheState: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: (identity: CompanionCacheFileIdentity, snapshot: CompanionSnapshot)] = [:]
    private static let maxEntries = 16

    func withLock<R>(_ body: (inout [String: (identity: CompanionCacheFileIdentity, snapshot: CompanionSnapshot)]) throws -> R) rethrows -> R {
        lock.lock()
        defer { lock.unlock() }
        return try body(&entries)
    }

    static func store(
        _ snapshot: CompanionSnapshot,
        identity: CompanionCacheFileIdentity,
        forKey key: String,
        in entries: inout [String: (identity: CompanionCacheFileIdentity, snapshot: CompanionSnapshot)]
    ) {
        if entries[key] == nil, entries.count >= maxEntries {
            entries.removeAll(keepingCapacity: true)
        }
        entries[key] = (identity, snapshot)
    }
}

/// Keeps the last snapshot on disk, so waypoints stay available while the phone is out of range.
public struct CompanionSnapshotCache: Sendable {
    /// Clock difference to accept before a stored date counts as wrong.
    private static let clockTolerance: TimeInterval = 5 * 60
    /// Shared by every instance, so saves from different places cannot interleave their compare and write.
    private static let state = CompanionCacheState()

    private let fileURL: URL
    private let cacheKey: String

    public init(fileURL: URL) {
        self.fileURL = fileURL
        self.cacheKey = fileURL.standardizedFileURL.path
    }

    /// `nil` when nothing is stored, or when the file is damaged or from an unsupported version.
    public func load() -> CompanionSnapshot? {
        guard let before = CompanionCacheFileIdentity.read(atPath: fileURL.path) else {
            Self.state.withLock { _ = $0.removeValue(forKey: cacheKey) }
            return nil
        }
        if let hit = Self.state.withLock({ entries -> CompanionSnapshot? in
            guard let cached = entries[cacheKey], cached.identity == before else { return nil }
            return cached.snapshot
        }) {
            return hit
        }
        guard let decoded = Self.decodeFromDisk(atPath: fileURL.path) else { return nil }
        if CompanionCacheFileIdentity.read(atPath: fileURL.path) == before {
            Self.state.withLock { entries in
                CompanionCacheState.store(decoded, identity: before, forKey: cacheKey, in: &entries)
            }
        }
        return decoded
    }

    /// Stores `snapshot` unless a newer one is already stored. Deliveries can arrive out of order.
    public func save(_ snapshot: CompanionSnapshot) throws {
        try save(snapshot, now: Date())
    }

    func save(_ snapshot: CompanionSnapshot, now: Date) throws {
        let payload = try CompanionCodec.encodeFitting(snapshot)
        // Never replace a readable file with one that `load()` would refuse.
        let persisted = try CompanionCodec.decodeSnapshot(payload)
        guard let data = payload[CompanionCodec.snapshotKey] else { throw CompanionCodecError.missingPayload }

        try Self.state.withLock { entries in
            // A stored date in the future came from a wrong clock and must not block updates until it passes.
            if let stored = Self.loadLocked(atPath: fileURL.path, cacheKey: cacheKey, entries: &entries),
               stored.generatedAt > snapshot.generatedAt,
               stored.generatedAt <= now.addingTimeInterval(Self.clockTolerance)
            {
                return
            }
            let parent = fileURL.deletingLastPathComponent()
            var isDir: ObjCBool = false
            if !(FileManager.default.fileExists(atPath: parent.path, isDirectory: &isDir) && isDir.boolValue) {
                try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
            }
            try data.write(to: fileURL, options: .atomic)
            if let identity = CompanionCacheFileIdentity.read(atPath: fileURL.path) {
                CompanionCacheState.store(persisted, identity: identity, forKey: cacheKey, in: &entries)
            } else {
                entries.removeValue(forKey: cacheKey)
            }
        }
    }

    private static func loadLocked(
        atPath path: String,
        cacheKey: String,
        entries: inout [String: (identity: CompanionCacheFileIdentity, snapshot: CompanionSnapshot)]
    ) -> CompanionSnapshot? {
        guard let identity = CompanionCacheFileIdentity.read(atPath: path) else {
            entries.removeValue(forKey: cacheKey)
            return nil
        }
        if let cached = entries[cacheKey], cached.identity == identity {
            return cached.snapshot
        }
        guard let decoded = decodeFromDisk(atPath: path) else {
            entries.removeValue(forKey: cacheKey)
            return nil
        }
        store(decoded, identity: identity, forKey: cacheKey, in: &entries)
        return decoded
    }

    private static func store(
        _ snapshot: CompanionSnapshot,
        identity: CompanionCacheFileIdentity,
        forKey key: String,
        in entries: inout [String: (identity: CompanionCacheFileIdentity, snapshot: CompanionSnapshot)]
    ) {
        CompanionCacheState.store(snapshot, identity: identity, forKey: key, in: &entries)
    }

    private static func decodeFromDisk(atPath path: String) -> CompanionSnapshot? {
        let fd = open(path, O_RDONLY)
        guard fd >= 0 else { return nil }
        defer { _ = close(fd) }
        // One byte past the limit is enough for the codec to refuse an oversized file.
        let limit = CompanionCodec.maximumPayloadBytes + 1
        var buffer = [UInt8](repeating: 0, count: limit)
        var total = 0
        while total < limit {
            let n = buffer.withUnsafeMutableBytes { raw in
                posixReadSlice(fd, raw.baseAddress!.advanced(by: total), limit - total)
            }
            if n > 0 {
                total += n
            } else if n == 0 {
                break
            } else if errno == EINTR {
                continue
            } else {
                return nil
            }
        }
        let data = Data(buffer.prefix(total))
        return try? CompanionCodec.decodeSnapshot([CompanionCodec.snapshotKey: data])
    }
}
