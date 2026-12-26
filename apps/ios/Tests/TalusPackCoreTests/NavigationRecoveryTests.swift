import Foundation
import Testing
@testable import TalusPackCore

@Suite("Waypoint and GPX recovery from damaged or hostile data")
struct NavigationRecoveryTests {
    @Test("A damaged waypoint file is reported, kept aside, and no longer blocks pinning")
    func damagedWaypointFileRecovers() async throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = FieldWaypointStore(directoryURL: directory)
        _ = try await store.addWaypoint(name: "Good camp", category: .camp, latitude: 39.2, longitude: -106.3)
        _ = try await store.addWaypoint(name: "Unknown kind", category: .fuel, latitude: 39.3, longitude: -106.2)
        let fileURL = await store.waypointsFileURL
        let damaged = Data(try String(contentsOf: fileURL, encoding: .utf8)
            .replacingOccurrences(of: "\"fuel\"", with: "\"summit\"").utf8)
        try damaged.write(to: fileURL)

        await #expect(throws: NavigationStoreError.damagedWaypointFile) { _ = try await store.listWaypoints() }
        #expect(try Data(contentsOf: fileURL) == damaged)

        _ = try await store.addWaypoint(name: "New spring", category: .water, latitude: 39.1, longitude: -106.4)
        #expect(try await Set(store.listWaypoints().map(\.name)) == ["Good camp", "New spring"])
        let backup = try #require(FileManager.default.contentsOfDirectory(atPath: directory.path)
            .first { $0.hasPrefix("waypoints-damaged-") })
        #expect(try Data(contentsOf: directory.appendingPathComponent(backup)) == damaged)

        // Nothing readable at all still leaves pinning usable.
        try Data("{\"trunc".utf8).write(to: fileURL)
        _ = try await store.addWaypoint(name: "Only", category: .camp, latitude: 39.1, longitude: -106.4)
        #expect(try await store.listWaypoints().map(\.name) == ["Only"])
    }

    @Test("Names with control characters or combining marks still produce readable GPX")
    func escapesEveryUnsafeScalar() async throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        #expect(GPXDocument.escapeXML("a&\u{301}b<\u{301}c\u{0B}\u{FFFF}\n🏔") == "a&amp;\u{301}b&lt;\u{301}c\n🏔")

        let store = GPXTrackStore(directoryURL: directory)
        _ = try await store.startRecording(name: "Ridge\u{0B} &\u{301} creek")
        _ = try await store.appendPoint(GPXTrackPoint(latitude: 39.2, longitude: -106.3))
        _ = try await store.finishRecording()
        #expect(try await store.listTracks().map(\.name) == ["Ridge &\u{301} creek"])
    }

    @Test("Reads CDATA names and ignores non-numeric elevations from third-party GPX")
    func parsesThirdPartyGPX() throws {
        let gpx = """
        <gpx version="1.1"><wpt lat="39.2" lon="-106.3"><ele>NaN</ele><name><![CDATA[Camp & <creek>]]></name></wpt>
        <trk><name><![CDATA[Hope Pass]]></name><trkseg><trkpt lat="39.2" lon="-106.3"><ele>inf</ele></trkpt></trkseg></trk></gpx>
        """
        let document = try GPXDocument.parse(from: Data(gpx.utf8))
        #expect(document.waypoints.map(\.name) == ["Camp & <creek>"])
        #expect(document.waypoints.first?.elevationMeters == nil)
        #expect(document.tracks.map(\.name) == ["Hope Pass"])
        #expect(document.tracks.first?.points.first?.elevationMeters == nil)
    }

    @Test("A fix the device refuses is kept in memory and written with the next one")
    func refusedFixIsKept() async throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let directory = root.appendingPathComponent("Tracks", isDirectory: true)
        // A plain file where the directory should be makes every write fail, even for root.
        try Data().write(to: directory)
        let store = GPXTrackStore(directoryURL: directory)
        _ = try await store.startRecording(id: "loop", name: "Loop")
        await #expect(throws: (any Error).self) {
            _ = try await store.appendPoint(GPXTrackPoint(latitude: 39.1, longitude: -106.3))
        }
        #expect(await store.activeRecording()?.points.count == 1)
        await #expect(throws: (any Error).self) { _ = try await store.finishRecording() }

        try FileManager.default.removeItem(at: directory)
        _ = try await store.appendPoint(GPXTrackPoint(latitude: 39.2, longitude: -106.3))
        let killed = try await GPXTrackStore(directoryURL: directory).listTracks()
        #expect(killed.map(\.name) == ["Loop"])
        #expect(killed.first?.points.map(\.latitude) == [39.1, 39.2])
        _ = try await store.finishRecording()
        #expect(try await store.listTracks().first?.points.map(\.latitude) == [39.1, 39.2])
    }

    @Test("A killed recording comes back once, with every point, its name and its times")
    func killedRecordingIsRecoveredOnce() async throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let start = Date(timeIntervalSince1970: 1_765_810_000)
        let killed = GPXTrackStore(directoryURL: directory)
        _ = try await killed.startRecording(id: "ridge", name: "Ridge \"loop\"\n🏔", startedAt: start)
        for index in 0..<50 {
            _ = try await killed.appendPoint(GPXTrackPoint(
                latitude: 39 + Double(index) / 1_000,
                longitude: -106.3,
                elevationMeters: index.isMultiple(of: 2) ? 3_000 : nil,
                timestamp: start.addingTimeInterval(Double(index) * 60)
            ))
        }

        let store = GPXTrackStore(directoryURL: directory)
        let listed = try await store.listTracks()
        let recovered = await store.takeRecoveredTrack()
        #expect(listed == [recovered])
        #expect(listed.first?.id == "ridge")
        #expect(listed.first?.name == "Ridge \"loop\"\n🏔")
        #expect(listed.first?.startedAt == start)
        #expect(listed.first?.endedAt == start.addingTimeInterval(49 * 60))
        let recorded = await killed.activeRecording()
        #expect(listed.first?.points == recorded?.points)
        #expect(try files(in: directory) == ["ridge.gpx"])

        let next = GPXTrackStore(directoryURL: directory)
        #expect(try await next.listTracks().map(\.points.count) == [50])
        #expect(await next.takeRecoveredTrack() == nil)
    }

    @Test("A device that tears a line and refuses the next ones gets each of them once, in order, when it has space again")
    func journalRecoversFromTornWrites() throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let points = try (0..<5).map { try GPXTrackPoint(latitude: 39 + Double($0) / 10, longitude: -106.5, timestamp: nil) }
        let track = try GPXTrack(id: "torn", name: "Torn", startedAt: Date(timeIntervalSince1970: 0))
        let url = RecordingJournal.fileURL(id: "torn", in: directory)
        try Data().write(to: url)
        let file = try FileHandle(forWritingTo: url)
        let journal = RecordingJournal(directoryURL: directory, track: track) { _ in file }
        try journal.append(points[0])

        // Writes to a descriptor that is only open for reading fail, as they do on a full device.
        let space = FileHandle(fileDescriptor: dup(file.fileDescriptor), closeOnDealloc: true)
        let full = try FileHandle(forReadingFrom: url)
        func fillDevice(after torn: String) throws {
            try space.write(contentsOf: Data(torn.utf8))
            #expect(dup2(full.fileDescriptor, file.fileDescriptor) >= 0)
        }
        func freeSpace() { #expect(dup2(space.fileDescriptor, file.fileDescriptor) >= 0) }

        try fillDevice(after: #"{"lat":39.1,"lo"#)
        #expect(throws: (any Error).self) { try journal.append(points[1]) }
        #expect(throws: (any Error).self) { try journal.append(points[2]) }
        freeSpace()
        // No new fix comes from someone who has parked.
        journal.syncIfDue(after: .zero)
        #expect(try RecordingJournal.read(from: url).points == Array(points[...2]))

        // This time the line was whole when the write failed.
        try fillDevice(after: #"{"lat":39.3,"lon":-106.5}"#)
        #expect(throws: (any Error).self) { try journal.append(points[3]) }
        freeSpace()
        try journal.append(points[4])
        #expect(try RecordingJournal.read(from: url).points == points)
    }

    @Test("A journal left beside its finished track is removed, and the track stays as it was")
    func leftoverJournalIsRemoved() async throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let start = Date(timeIntervalSince1970: 1_765_810_000)
        let store = GPXTrackStore(directoryURL: directory)
        _ = try await store.startRecording(id: "loop", name: "Loop", startedAt: start)
        _ = try await store.appendPoint(GPXTrackPoint(latitude: 39.1, longitude: -106.3, timestamp: start))
        let journal = directory.appendingPathComponent(".recording-loop.jsonl")
        // As a power cut leaves it: without the last point.
        let leftover = try Data(contentsOf: journal)
        _ = try await store.appendPoint(GPXTrackPoint(
            latitude: 39.2, longitude: -106.3, timestamp: start.addingTimeInterval(60)
        ))
        _ = try await store.finishRecording()
        let finished = try Data(contentsOf: directory.appendingPathComponent("loop.gpx"))
        try leftover.write(to: journal)

        let next = GPXTrackStore(directoryURL: directory)
        let listed = try await next.listTracks()
        #expect(listed.map(\.points.count) == [2])
        #expect(listed.first?.endedAt == start.addingTimeInterval(60))
        #expect(await next.takeRecoveredTrack() == nil)
        #expect(try Data(contentsOf: directory.appendingPathComponent("loop.gpx")) == finished)
        #expect(try files(in: directory) == ["loop.gpx"])
    }

    @Test("A torn last line costs only that point, and an empty recording leaves nothing")
    func tornAndEmptyJournals() async throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        // As Android writes them, with whole seconds; the repeated line was written just before a full disk refused it.
        let journal = """
        {"name":"Creek","startedAt":"2026-12-25T18:00:00Z"}
        {"lat":39.1,"lon":-106.3,"ele":2900,"time":"2026-12-25T18:01:00Z"}
        {"lat":39.2,"lon":-106.3,"time":"2026-12-25T18:02:00Z"}
        {"lat":39.2,"lon":-106.3,"time":"2026-12-25T18:02:00Z"}
        {"lat":999,"lon":-106.3}
        {"lat":39.3,"lon":-1
        """
        try Data(journal.utf8).write(to: directory.appendingPathComponent(".recording-creek.jsonl"))
        try Data(#"{"name":"No signal","startedAt":"2026-12-25T18:00:00Z"}"#.utf8)
            .write(to: directory.appendingPathComponent(".recording-none.jsonl"))
        try Data().write(to: directory.appendingPathComponent(".recording-blank.jsonl"))

        let store = GPXTrackStore(directoryURL: directory)
        let listed = try await store.listTracks()
        #expect(listed.map(\.name) == ["Creek"])
        #expect(listed.first?.points.map(\.latitude) == [39.1, 39.2])
        #expect(listed.first?.endedAt == ISO8601DateFormatter().date(from: "2026-12-25T18:02:00Z"))
        #expect(try files(in: directory) == ["creek.gpx"])
    }

    @Test("A track whose GPX cannot be written yet is still listed, and its journal stays")
    func recoveryWithoutRoom() async throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        try Data(#"{"lat":39.1,"lon":-106.3}"#.utf8).write(to: directory.appendingPathComponent(".recording-creek.jsonl"))
        // A folder with something in it cannot be replaced by a file.
        let blocker = directory.appendingPathComponent("creek.gpx/inside", isDirectory: true)
        try FileManager.default.createDirectory(at: blocker, withIntermediateDirectories: true)

        let store = GPXTrackStore(directoryURL: directory)
        #expect(try await store.listTracks().map(\.id) == ["creek"])
        #expect(await store.takeRecoveredTrack() == nil)
        try FileManager.default.removeItem(at: directory.appendingPathComponent("creek.gpx"))
        #expect(try await store.listTracks().map(\.id) == ["creek"])
        #expect(await store.takeRecoveredTrack()?.id == "creek")
    }

    @Test("Deleting a recovered track that has only its journal deletes it for good")
    func deletesJournalOnlyTrack() async throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        try Data(#"{"lat":39.1,"lon":-106.3}"#.utf8).write(to: directory.appendingPathComponent(".recording-creek.jsonl"))
        let blocker = directory.appendingPathComponent("creek.gpx", isDirectory: true)
        try FileManager.default.createDirectory(at: blocker.appendingPathComponent("inside"), withIntermediateDirectories: true)
        let store = GPXTrackStore(directoryURL: directory)
        #expect(try await store.listTracks().map(\.id) == ["creek"])
        try FileManager.default.removeItem(at: blocker)

        try await store.removeTrack(id: "creek")
        #expect(try await GPXTrackStore(directoryURL: directory).listTracks().isEmpty)
    }

    @Test("Each fix writes the same few bytes however long the recording is")
    func journalGrowsByOneLinePerFix() async throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = GPXTrackStore(directoryURL: directory)
        _ = try await store.startRecording(id: "long", name: "Long")
        let journal = directory.appendingPathComponent(".recording-long.jsonl")
        let time = Date(timeIntervalSince1970: 1_765_810_000)
        var sizes: [Int] = []
        for index in 0..<3_000 {
            _ = try await store.appendPoint(GPXTrackPoint(
                latitude: index.isMultiple(of: 2) ? 39.1 : 39.2, longitude: -106.3, timestamp: time
            ))
            sizes.append(try Data(contentsOf: journal).count)
        }
        let steps = zip(sizes.dropFirst(), sizes).map { $0 - $1 }
        #expect(Set(steps).count == 1)
        #expect(steps[0] < 100)
        // Nothing else is written while recording: a second file would be rewritten in full.
        #expect(try files(in: directory) == [".recording-long.jsonl"])
    }

    @Test("Totals added up point by point match the whole track")
    func runningTotals() async throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = GPXTrackStore(directoryURL: directory)
        _ = try await store.startRecording(name: "Hills")
        for (index, elevation) in [2_900.0, nil, 3_150, 3_080, nil, 3_100].enumerated() {
            _ = try await store.appendPoint(GPXTrackPoint(
                latitude: 39 + Double(index) / 100, longitude: -106.3, elevationMeters: elevation
            ))
        }
        let track = try #require(await store.activeRecording())
        #expect(track.ascentMeters == 270)
        #expect(track.descentMeters == 70)
        #expect(abs(track.distanceMeters - 5_559.75) < 0.1)
    }

    private func files(in directory: URL) throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: directory.path).sorted()
    }

    @Test("A recording that never got a fix is dated by its file, not 1970")
    func emptyRecordingHasSaneDates() async throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = GPXTrackStore(directoryURL: directory)
        let started = try await store.startRecording(name: "No signal")
        #expect(try await store.listTracks() == [started])
        _ = try await store.finishRecording()

        let listed = try #require(try await store.listTracks().first)
        #expect(abs(listed.startedAt.timeIntervalSinceNow) < 3_600)
        #expect(listed.durationSeconds < 3_600)
    }

    @Test("Formats extreme elevations without trapping")
    func extremeElevationsDoNotTrap() {
        for units in DistanceUnitSystem.allCases {
            #expect(!GeoMath.formatElevation(meters: 1e300, units: units).isEmpty)
            #expect(!GeoMath.formatElevation(meters: -.greatestFiniteMagnitude, units: units).isEmpty)
        }
        // More feet than a 32-bit `Int` holds, which is what some Apple Watch models have.
        #expect(GeoMath.formatElevation(meters: 1e300, units: .imperial) == "3280839895 ft")
        #expect(GeoMath.formatElevation(meters: .nan, units: .imperial) == "0 ft")
        #expect(GeoMath.formatElevation(meters: 1_000, units: .imperial) == "3281 ft")
    }

    @Test("Distance and bearing take the short way across the antimeridian and stay finite at the poles")
    func antimeridianAndPoles() {
        let west = GeoCoordinate(latitude: 0, longitude: 179.5)
        let east = GeoCoordinate(latitude: 0, longitude: -179.5)
        #expect(abs(GeoMath.distanceMeters(from: west, to: east) - 111_195) < 10)
        #expect(abs(GeoMath.initialBearingDegrees(from: west, to: east) - 90) < 0.001)

        let northPole = GeoCoordinate(latitude: 90, longitude: 0)
        let southPole = GeoCoordinate(latitude: -90, longitude: 120)
        #expect(abs(GeoMath.distanceMeters(from: northPole, to: southPole) - .pi * GeoMath.earthMeanRadiusMeters) < 1)
        #expect((0..<360).contains(GeoMath.initialBearingDegrees(from: northPole, to: southPole)))
    }
}
