import Foundation
import Testing
@testable import TalusPackCore

@Suite("GPXTrackStore")
struct GPXTrackStoreTests {
    private func makeTempDir() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("GPXTrackStoreTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    @Test("GPXTrack computes segments, ascent/descent, distance, duration, and bounds")
    func trackMetricsAndSegments() throws {
        #expect(throws: NavigationStoreError.emptyName) {
            _ = try GPXTrack(name: "   \n")
        }
        #expect(throws: NavigationStoreError.invalidCoordinate(latitude: 91, longitude: 0)) {
            _ = try GPXTrackPoint(latitude: 91, longitude: 0)
        }

        let t0 = Date(timeIntervalSince1970: 1_700_000_000)
        let t1 = t0.addingTimeInterval(60)
        let t2 = t0.addingTimeInterval(120)
        let t3 = t0.addingTimeInterval(180)

        let seg1 = [
            try GPXTrackPoint(latitude: 39.0000, longitude: -106.0000, elevationMeters: 3000, timestamp: t0),
            try GPXTrackPoint(latitude: 39.0010, longitude: -106.0000, elevationMeters: 3050, timestamp: t1),
        ]
        // New segment starts at 3020m; gap must not add descent or distance.
        let seg2 = [
            try GPXTrackPoint(latitude: 39.0100, longitude: -106.0100, elevationMeters: 3020, timestamp: t2),
            try GPXTrackPoint(latitude: 39.0110, longitude: -106.0100, elevationMeters: 3005, timestamp: t3),
        ]

        let track = try GPXTrack(id: "trk-1", name: "  Ridge Loop ", startedAt: t0, endedAt: t3, segments: [seg1, seg2])
        #expect(track.name == "Ridge Loop")
        #expect(track.segments.count == 2)
        #expect(track.ascentMeters == 50.0)
        #expect(track.descentMeters == 15.0)
        #expect(track.durationSeconds == 180.0)
        #expect(track.distanceMeters > 200.0 && track.distanceMeters < 250.0)

        let bounds = try #require(track.bounds)
        #expect(bounds.south == 39.0000)
        #expect(bounds.north == 39.0110)
        #expect(bounds.west == -106.0100)
        #expect(bounds.east == -106.0000)

        let prefixed = track.prefix(3)
        #expect(prefixed.points.count == 3)
        #expect(prefixed.segments.count == 2)
        #expect(prefixed.segments[1].count == 1)
    }

    @Test("GPXDocument escapes XML, round-trips waypoints/tracks, and rejects DOCTYPE")
    func documentSerializationAndXXEGuard() throws {
        let escaped = GPXDocument.escapeXML("A & B <tag> \"q\" 's'\u{0000}\u{0007}")
        #expect(escaped == "A &amp; B &lt;tag&gt; &quot;q&quot; &apos;s&apos;")

        let t0 = Date(timeIntervalSince1970: 1_700_000_000)
        let wp = try FieldWaypoint(
            name: "Spring & Camp",
            category: .water,
            notes: "Cold <stream>",
            latitude: 39.25,
            longitude: -106.29,
            elevationMeters: 3010,
            createdAt: t0
        )
        let track = try GPXTrack(
            id: "loop",
            name: "Pass Loop",
            startedAt: t0,
            endedAt: t0.addingTimeInterval(30),
            points: [
                try GPXTrackPoint(latitude: 39.25, longitude: -106.29, elevationMeters: 3010, timestamp: t0),
                try GPXTrackPoint(latitude: 39.26, longitude: -106.29, elevationMeters: 3040, timestamp: t0.addingTimeInterval(30)),
            ]
        )
        let doc = GPXDocument(waypoints: [wp], tracks: [track])
        let xmlData = doc.serializeXMLData()
        let parsed = try GPXDocument.parse(from: xmlData, defaultTrackID: "loop")
        #expect(parsed.waypoints.count == 1)
        #expect(parsed.waypoints.first?.name == "Spring & Camp")
        #expect(parsed.waypoints.first?.notes == "Cold <stream>")
        #expect(parsed.tracks.count == 1)
        #expect(parsed.tracks.first?.points.count == 2)

        #expect(throws: NavigationStoreError.self) {
            _ = try GPXDocument.parse(from: Data())
        }
        let xxe = #"<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><gpx version="1.1"></gpx>"#
        #expect(throws: NavigationStoreError.invalidGPXDocument("it has a DOCTYPE")) {
            _ = try GPXDocument.parse(from: Data(xxe.utf8))
        }
    }

    @Test("GPXTrackStore records, deduplicates tiny moves, and finishes to .gpx")
    func storeRecordingLifecycle() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = GPXTrackStore(directoryURL: dir)

        await #expect(throws: NavigationStoreError.noActiveRecording) {
            _ = try await store.appendPoint(try GPXTrackPoint(latitude: 39.0, longitude: -106.0))
        }
        await #expect(throws: NavigationStoreError.noActiveRecording) {
            _ = try await store.finishRecording()
        }

        let t0 = Date(timeIntervalSince1970: 1_700_000_000)
        _ = try await store.startRecording(id: "morning/hike", name: "Morning Hike", startedAt: t0)

        await #expect(throws: NavigationStoreError.recordingAlreadyActive) {
            _ = try await store.startRecording(name: "Duplicate")
        }

        let p1 = try GPXTrackPoint(latitude: 39.00000, longitude: -106.00000, timestamp: t0)
        let pTinyMove = try GPXTrackPoint(latitude: 39.000005, longitude: -106.00000, timestamp: t0.addingTimeInterval(2))
        let pFarMove = try GPXTrackPoint(latitude: 39.00100, longitude: -106.00000, timestamp: t0.addingTimeInterval(20))

        _ = try await store.appendPoint(p1)
        let afterTiny = try await store.appendPoint(pTinyMove)
        #expect(afterTiny.points.count == 1)

        let afterForced = try await store.appendPoint(pTinyMove, force: true)
        #expect(afterForced.points.count == 2)

        let afterFar = try await store.appendPoint(pFarMove)
        #expect(afterFar.points.count == 3)

        let finished = try await store.finishRecording(endedAt: t0.addingTimeInterval(60))
        #expect(finished.points.count == 3)
        #expect(await store.activeRecording() == nil)

        let gpxURL = await store.trackFileURL(id: "morning/hike")
        #expect(FileManager.default.fileExists(atPath: gpxURL.path))
        let listed = try await store.listTracks()
        #expect(listed.count == 1)
        #expect(listed.first?.name == "Morning Hike")
    }

    @Test("GPXTrackStore caches parsed .gpx files and invalidates on rewrite or delete")
    func storeCacheInvalidationAndCodableParity() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = GPXTrackStore(directoryURL: dir)

        let t0 = Date(timeIntervalSince1970: 1_700_000_000)
        let t1 = t0.addingTimeInterval(95)
        let original = try GPXTrack(
            id: "cache-track",
            name: "Original Pass",
            startedAt: t0,
            endedAt: nil,
            points: [
                try GPXTrackPoint(latitude: 39.123456, longitude: -106.654321, elevationMeters: 3123.45, timestamp: t0),
                try GPXTrackPoint(latitude: 39.223456, longitude: -106.554321, elevationMeters: 3223.55, timestamp: t1),
            ]
        )
        #expect(original.durationSeconds == 95.0)

        // Codable round-trip preserves O(1) bounds and durationSeconds on legacy/encoded payloads.
        let encoded = try JSONEncoder().encode(original)
        let decoded = try JSONDecoder().decode(GPXTrack.self, from: encoded)
        #expect(decoded == original)
        #expect(decoded.bounds == original.bounds)
        #expect(decoded.durationSeconds == original.durationSeconds)

        try await store.saveTracks([original])
        let firstList = try await store.listTracks()
        let secondList = try await store.listTracks()
        #expect(firstList.count == 1)
        #expect(secondList == firstList)
        #expect(firstList.first?.name == "Original Pass")

        // Overwrite the .gpx file externally; file-identity cache must detect the change.
        let updated = try GPXTrack(
            id: "cache-track",
            name: "Updated Ridge Name",
            startedAt: t0,
            endedAt: t1,
            points: original.points
        )
        let fileURL = await store.trackFileURL(id: "cache-track")
        try GPXDocument(waypoints: [], tracks: [updated]).serializeXMLData().write(to: fileURL, options: .atomic)
        let refreshed = try await store.listTracks()
        #expect(refreshed.count == 1)
        #expect(refreshed.first?.name == "Updated Ridge Name")

        try await store.removeTrack(id: "cache-track")
        #expect(try await store.listTracks().isEmpty)
    }

    @Test("Fast UTC ISO-8601 serializer and parser match ISO8601DateFormatter across leap years and offsets")
    func iso8601FastPathParity() throws {
        let formatter = GPXDocument.makeTimeFormatter()
        let fractional = GPXDocument.makeTimeFormatter(fractionalSeconds: true)
        let timestamps: [TimeInterval] = [
            0, // 1970-01-01T00:00:00Z
            951_782_400, // 2000-02-29T00:00:00Z (century leap day)
            1_700_000_000, // 2023-11-14T22:13:20Z
            1_709_251_199, // 2024-02-29T23:59:59Z (leap day)
            1_893_455_999, // 2029-12-31T23:59:59Z
        ]
        for seconds in timestamps {
            let date = Date(timeIntervalSince1970: seconds)
            var fast = ""
            GPXDocument.appendUTCISO8601(date, to: &fast) { formatter }
            let expected = formatter.string(from: date)
            #expect(fast == expected)
            #expect(GPXDocument.parseFastUTCISO8601(fast) == date)
        }

        // Fractional seconds UTC and non-Z offset fallback in GPXDocument.parse.
        let fracDate = try #require(GPXDocument.parseFastUTCISO8601("2024-02-29T12:34:56.250Z"))
        #expect(fracDate == fractional.date(from: "2024-02-29T12:34:56.250Z"))
        #expect(GPXDocument.parseFastUTCISO8601("2023-02-29T00:00:00Z") == nil)
        #expect(GPXDocument.parseFastUTCISO8601("2024-02-29T12:34:56+02:00") == nil)

        // UTF-16 DOCTYPE rejection still catches NUL-padded wide encodings.
        let utf16XXE = try #require(
            #"<?xml version="1.0"?><!DOCTYPE foo><gpx version="1.1"></gpx>"#.data(using: .utf16LittleEndian)
        )
        #expect(throws: NavigationStoreError.invalidGPXDocument("it has a DOCTYPE")) {
            _ = try GPXDocument.parse(from: utf16XXE)
        }
    }
}
