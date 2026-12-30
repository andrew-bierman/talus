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

    @Test("Escapes JSON control characters in track names and carries fractional UTC milliseconds")
    func escapesTrackNamesAndPreservesFractionalTimestamps() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-journal-esc-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let started = Date(timeIntervalSince1970: 1_700_000_000.9996)
        let trickyName = "Rim \"A\" \\ Loop\t#1"
        let track = try GPXTrack(id: "track-esc", name: trickyName, startedAt: started)
        let journal = RecordingJournal(directoryURL: dir, track: track)

        let p1 = try GPXTrackPoint(latitude: 38.5733, longitude: -109.5498, elevationMeters: 1226.5, timestamp: Date(timeIntervalSince1970: 1_700_000_005.25))
        let p2 = try GPXTrackPoint(latitude: 38.5800, longitude: -109.5510, elevationMeters: nil, timestamp: nil)
        try journal.append(p1)
        try journal.append(p1) // duplicate suppressed on read
        try journal.append(p2)

        let url = RecordingJournal.fileURL(id: "track-esc", in: dir)
        let recovered = try RecordingJournal.read(from: url)
        #expect(recovered.name == trickyName)
        #expect(abs(recovered.startedAt.timeIntervalSince1970 - 1_700_000_001.0) < 0.002)
        #expect(recovered.points.count == 2)
        #expect(recovered.points[0].timestamp.map { abs($0.timeIntervalSince1970 - 1_700_000_005.25) < 0.002 } == true)
        #expect(recovered.points[1].elevationMeters == nil)
        #expect(recovered.points[1].timestamp == nil)
    }
}
