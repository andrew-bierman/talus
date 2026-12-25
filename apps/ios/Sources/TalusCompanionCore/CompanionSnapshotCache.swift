import Foundation

/// Keeps the last snapshot on disk, so waypoints stay available while the phone is out of range.
public struct CompanionSnapshotCache: Sendable {
    /// Clock difference to accept before a stored date counts as wrong.
    private static let clockTolerance: TimeInterval = 5 * 60
    /// Shared by every instance, so saves from different places cannot interleave their compare and write.
    private static let lock = NSLock()

    private let fileURL: URL

    public init(fileURL: URL) {
        self.fileURL = fileURL
    }

    /// `nil` when nothing is stored, or when the file is damaged or from an unsupported version.
    public func load() -> CompanionSnapshot? {
        guard let handle = try? FileHandle(forReadingFrom: fileURL) else { return nil }
        defer { try? handle.close() }
        // One byte past the limit is enough for the codec to refuse an oversized file.
        guard let data = try? handle.read(upToCount: CompanionCodec.maximumPayloadBytes + 1) else { return nil }
        return try? CompanionCodec.decodeSnapshot([CompanionCodec.snapshotKey: data])
    }

    /// Stores `snapshot` unless a newer one is already stored. Deliveries can arrive out of order.
    public func save(_ snapshot: CompanionSnapshot) throws {
        try save(snapshot, now: Date())
    }

    func save(_ snapshot: CompanionSnapshot, now: Date) throws {
        let payload = try CompanionCodec.encodeFitting(snapshot)
        // Never replace a readable file with one that `load()` would refuse.
        _ = try CompanionCodec.decodeSnapshot(payload)
        guard let data = payload[CompanionCodec.snapshotKey] else { throw CompanionCodecError.missingPayload }

        try Self.lock.withLock {
            // A stored date in the future came from a wrong clock and must not block updates until it passes.
            if let stored = load(),
               stored.generatedAt > snapshot.generatedAt,
               stored.generatedAt <= now.addingTimeInterval(Self.clockTolerance)
            {
                return
            }
            try FileManager.default.createDirectory(
                at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true
            )
            try data.write(to: fileURL, options: .atomic)
        }
    }
}
