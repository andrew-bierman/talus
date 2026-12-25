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

    @Test("A fix whose checkpoint fails is kept in memory and written by the next checkpoint")
    func failedCheckpointKeepsFix() async throws {
        let root = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let directory = root.appendingPathComponent("Tracks", isDirectory: true)
        let store = GPXTrackStore(directoryURL: directory)
        _ = try await store.startRecording(id: "loop", name: "Loop")

        // A plain file where the directory should be makes every write fail, even for root.
        try FileManager.default.removeItem(at: directory)
        try Data().write(to: directory)
        await #expect(throws: (any Error).self) {
            _ = try await store.appendPoint(GPXTrackPoint(latitude: 39.1, longitude: -106.3))
        }
        try FileManager.default.removeItem(at: directory)

        _ = try await store.appendPoint(GPXTrackPoint(latitude: 39.2, longitude: -106.3))
        _ = try await store.finishRecording()
        #expect(try await store.listTracks().first?.points.map(\.latitude) == [39.1, 39.2])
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
