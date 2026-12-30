import Foundation
import Testing
@testable import TalusCompanionCore

@Suite("Companion snapshot cache")
struct CompanionSnapshotCacheTests {
    /// Runs `body` with a cache in a folder that does not exist yet.
    private func withCache(_ body: (CompanionSnapshotCache, URL) throws -> Void) throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("companion-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("nested/snapshot.json")
        try body(CompanionSnapshotCache(fileURL: file), file)
    }

    private func snapshot(_ title: String, at offset: TimeInterval) -> CompanionSnapshot {
        makeSnapshot(generatedAt: baseDate.addingTimeInterval(offset), title: title, waypoints: [makeWaypoint(title)])
    }

    @Test("A saved snapshot is there after a relaunch")
    func persists() throws {
        try withCache { cache, file in
            #expect(cache.load() == nil)
            try cache.save(snapshot("first", at: 0))
            #expect(CompanionSnapshotCache(fileURL: file).load() == snapshot("first", at: 0))
            #expect(try FileManager.default.contentsOfDirectory(atPath: file.deletingLastPathComponent().path).count == 1)
        }
    }

    @Test("Late deliveries never replace a newer snapshot")
    func keepsNewest() throws {
        try withCache { cache, _ in
            try cache.save(snapshot("new", at: 60), now: baseDate.addingTimeInterval(60))
            try cache.save(snapshot("old", at: 0), now: baseDate.addingTimeInterval(61))
            #expect(cache.load()?.activePackTitle == "new")
            try cache.save(snapshot("same time", at: 60), now: baseDate.addingTimeInterval(61))
            #expect(cache.load()?.activePackTitle == "same time")
        }
    }

    @Test("A snapshot dated by a wrong clock does not block later ones")
    func futureDate() throws {
        try withCache { cache, _ in
            try cache.save(snapshot("future", at: 86_400 * 365), now: baseDate)
            try cache.save(snapshot("now", at: 0), now: baseDate)
            #expect(cache.load()?.activePackTitle == "now")
        }
    }

    @Test("Damaged, oversized and unsupported files load as nothing and are replaced by the next save")
    func recovers() throws {
        let contents = [
            Data(), Data("{\"schemaVersion\":1".utf8), Data(#"{"schemaVersion":2}"#.utf8),
            Data(repeating: 0x20, count: CompanionCodec.maximumPayloadBytes * 2),
        ]
        for data in contents {
            try withCache { cache, file in
                try FileManager.default.createDirectory(
                    at: file.deletingLastPathComponent(), withIntermediateDirectories: true
                )
                try data.write(to: file)
                #expect(cache.load() == nil)
                try cache.save(snapshot("fresh", at: 0))
                #expect(cache.load()?.activePackTitle == "fresh")
            }
        }
    }

    @Test("A snapshot that could not be read back is refused and the stored one is kept")
    func refusesUnreadable() throws {
        try withCache { cache, _ in
            try cache.save(snapshot("good", at: 0))
            let newer = makeSnapshot(schemaVersion: 2, generatedAt: baseDate.addingTimeInterval(60))
            #expect(throws: CompanionCodecError.unsupportedSchema(2)) { try cache.save(newer) }
            #expect(cache.load()?.activePackTitle == "good")
        }
    }

    @Test("A failed write is reported")
    func reportsWriteFailure() throws {
        try withCache { cache, file in
            // A plain file sits where the cache folder should be.
            let folder = file.deletingLastPathComponent()
            try FileManager.default.createDirectory(
                at: folder.deletingLastPathComponent(), withIntermediateDirectories: true
            )
            try Data("blocker".utf8).write(to: folder)
            #expect(throws: (any Error).self) { try cache.save(snapshot("a", at: 0)) }
        }
    }

    @Test("Simultaneous saves end with the newest snapshot")
    func concurrentSaves() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("companion-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        // Many short rounds, because one round rarely hits the gap between comparing and writing.
        for round in 0..<100 {
            let file = root.appendingPathComponent("\(round).json")
            try await withThrowingTaskGroup(of: Void.self) { group in
                for offset in (0..<8).reversed() {
                    let item = snapshot("\(offset)", at: Double(offset))
                    group.addTask { try CompanionSnapshotCache(fileURL: file).save(item) }
                }
                try await group.waitForAll()
            }
            #expect(CompanionSnapshotCache(fileURL: file).load()?.activePackTitle == "7")
        }
    }

    @Test("Invalidates cached snapshot when the backing file is rewritten externally or deleted")
    func invalidatesOnExternalRewriteAndDelete() throws {
        try withCache { cache, file in
            try cache.save(snapshot("v1", at: 10), now: baseDate.addingTimeInterval(10))
            // Warm cache hit returns v1.
            #expect(cache.load()?.activePackTitle == "v1")

            // External process replaces the file with a different payload.
            let v2Payload = try CompanionCodec.encodeFitting(snapshot("v2-external", at: 20))
            let v2Bytes = try #require(v2Payload[CompanionCodec.snapshotKey])
            try v2Bytes.write(to: file, options: .atomic)
            #expect(cache.load()?.activePackTitle == "v2-external")

            // External deletion returns nil cleanly.
            try FileManager.default.removeItem(at: file)
            #expect(cache.load() == nil)
        }
    }
}
