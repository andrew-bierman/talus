import Foundation
import Testing
@testable import TalusPackCore

@Suite("RecordingJournal")
struct RecordingJournalTests {
    @Test("Writes header and points, discovers by id, tolerates torn lines, and deletes cleanly")
    func roundTripAndTornLineRecovery() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-journal-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        // Unrelated files are ignored by files(in:).
        try Data("ignore".utf8).write(to: dir.appendingPathComponent("other.gpx"))

        let started = Date(timeIntervalSince1970: 1_700_000_000)
        let track = try GPXTrack(id: "track-42", name: "Ridge Loop", startedAt: started)
        let journal = RecordingJournal(directoryURL: dir, track: track)

        let p1 = try GPXTrackPoint(latitude: 39.25, longitude: -106.29, elevationMeters: 3100, timestamp: started.addingTimeInterval(5))
        let p2 = try GPXTrackPoint(latitude: 39.26, longitude: -106.30, elevationMeters: 3150, timestamp: started.addingTimeInterval(12))
        try journal.append(p1)
        try journal.append(p2)

        let found = try RecordingJournal.files(in: dir)
        #expect(found.count == 1)
        #expect(found.first?.id == "track-42")

        // Simulate a torn trailing line from a crash mid-write.
        let url = RecordingJournal.fileURL(id: "track-42", in: dir)
        let handle = try FileHandle(forWritingTo: url)
        try handle.seekToEnd()
        try handle.write(contentsOf: Data("{\"lat\":39.27,\"lon\":".utf8))
        try handle.close()

        let recovered = try RecordingJournal.read(from: url)
        #expect(recovered.name == "Ridge Loop")
        #expect(recovered.points.count == 2)
        #expect(recovered.points[0].latitude == 39.25)
        #expect(recovered.points[1].elevationMeters == 3150)

        journal.delete()
        #expect(try RecordingJournal.files(in: dir).isEmpty)
    }
}
