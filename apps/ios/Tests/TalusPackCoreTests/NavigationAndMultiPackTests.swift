import Foundation
import Testing
@testable import TalusPackCore

@Suite("v0.2.0 Multi-Pack Switcher, GeoMath, Waypoints & GPX 1.1 Tests")
struct NavigationAndMultiPackTests {
    @Test("PackStore lists multiple installed packs, switches active pack atomically, and blocks active pack deletion")
    func multiPackListSwitchAndRemove() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let transport = MultiRegionMockTransport()
        let store = PackStore(rootDirectoryURL: tempDir, transport: transport)

        transport.configureRegion(
            title: "Queenstown & Southern Alps",
            bounds: [168.35, -45.25, 169.10, -44.80],
            mapBytes: Data("PMTiles-queenstown-pack".utf8),
            searchBytes: Data("SQLite-queenstown-index".utf8)
        )
        let queenstown = try await store.fetchAndActivate(
            manifestAddress: "http://talus.local:8090/trip-pack/manifest.json"
        )

        transport.configureRegion(
            title: "Leadville, Colorado",
            bounds: [-106.55, 39.13, -106.14, 39.40],
            mapBytes: Data("PMTiles-leadville-pack".utf8),
            searchBytes: Data("SQLite-leadville-index".utf8)
        )
        let leadville = try await store.fetchAndActivate(
            manifestAddress: "http://talus.local:8090/trip-pack/manifest.json"
        )

        // Stage an incomplete .partial folder and ensure listInstalledPacks skips it cleanly
        let partialDir = tempDir.appendingPathComponent("\(queenstown.versionID).partial", isDirectory: true)
        try FileManager.default.createDirectory(at: partialDir, withIntermediateDirectories: true)

        let installed = try await store.listInstalledPacks(verifyDigests: true)
        #expect(installed.count == 2)
        #expect(installed.map(\.manifest.map.title) == ["Leadville, Colorado", "Queenstown & Southern Alps"])
        #expect(try await store.installedPack(verifyDigests: true)?.versionID == leadville.versionID)

        // Active pack cannot be deleted while active
        await #expect(throws: PackError.cannotRemoveActivePack(leadville.versionID)) {
            try await store.removePack(versionID: leadville.versionID)
        }

        // Switch active pointer back to Queenstown atomically
        let switched = try await store.activatePack(versionID: queenstown.versionID, verifyDigests: true)
        #expect(switched.versionID == queenstown.versionID)
        #expect(try await store.installedPack(verifyDigests: false)?.versionID == queenstown.versionID)

        // Leadville is now inactive and can be removed cleanly
        try await store.removePack(versionID: leadville.versionID)
        let remaining = try await store.listInstalledPacks(verifyDigests: true)
        #expect(remaining.map(\.versionID) == [queenstown.versionID])
    }

    @Test("GeoMath computes Haversine distance, initial true bearing, and 8-wind cardinal labels accurately")
    func geoMathDistanceAndTrueBearing() {
        let westLeadville = GeoCoordinate(latitude: 39.25, longitude: -106.35)
        let eastLeadville = GeoCoordinate(latitude: 39.25, longitude: -106.25)
        let northLeadville = GeoCoordinate(latitude: 39.30, longitude: -106.25)

        let leg1Meters = GeoMath.distanceMeters(from: westLeadville, to: eastLeadville)
        #expect(abs(leg1Meters - 8_609.0) < 35.0)
        let leg1Bearing = GeoMath.initialBearingDegrees(from: westLeadville, to: eastLeadville)
        #expect(abs(leg1Bearing - 89.97) < 0.2)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: leg1Bearing) == .east)

        let leg2Meters = GeoMath.distanceMeters(from: eastLeadville, to: northLeadville)
        #expect(abs(leg2Meters - 5_559.7) < 15.0)
        let leg2Bearing = GeoMath.initialBearingDegrees(from: eastLeadville, to: northLeadville)
        #expect(abs(leg2Bearing - 0.0) < 0.01)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: leg2Bearing) == .north)

        // Boundary wrap: 359.8 degrees rounds to 000° N, never 000° NW
        #expect(GeoMath.formatBearing(degrees: 359.8) == "000° N")
        #expect(GeoMath.formatBearing(degrees: 48.2) == "048° NE")
        #expect(GeoMath.formatDistance(meters: 420.4, units: .metric) == "420 m")
        #expect(GeoMath.formatDistance(meters: 2_450.0, units: .metric) == "2.45 km")
        #expect(GeoMath.formatDistance(meters: 1_609.344, units: .imperial) == "1.00 mi")
    }

    @Test("FieldWaypointStore persists 6 waypoint categories, updates in place, and exports XML-escaped GPX 1.1")
    func fieldWaypointPersistenceAndGPXExport() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        #expect(WaypointCategory.allCases.map(\.rawValue) == ["camp", "trailhead", "water", "hazard", "fuel", "pass"])

        let store = FieldWaypointStore(directoryURL: tempDir)
        let fixedDate = Date(timeIntervalSince1970: 1_765_800_000)

        let specialName = #"Camp & <Creek> "Ridge" 'North'"#
        let created = try await store.addWaypoint(
            name: specialName,
            category: .camp,
            notes: "Boil water < 5 min & filter",
            latitude: 39.251234,
            longitude: -106.292345,
            elevationMeters: 3_094.5,
            createdAt: fixedDate
        )

        let updated = try await store.updateWaypoint(
            id: created.id,
            category: .water,
            notes: "Clear snowmelt spring & stream"
        )
        #expect(updated.id == created.id)
        #expect(updated.createdAt == fixedDate)
        #expect(updated.category == .water)

        // Reload from a fresh store actor to verify atomic disk persistence
        let reloadedStore = FieldWaypointStore(directoryURL: tempDir)
        let listed = try await reloadedStore.listWaypoints()
        #expect(listed.count == 1)
        #expect(listed.first?.name == specialName)
        #expect(listed.first?.category == .water)

        // Reject out-of-range WGS84 coordinates
        await #expect(throws: NavigationStoreError.invalidCoordinate(latitude: 95.0, longitude: 0.0)) {
            _ = try await reloadedStore.addWaypoint(
                name: "Invalid Pole",
                category: .hazard,
                latitude: 95.0,
                longitude: 0.0
            )
        }

        let exportDir = tempDir.appendingPathComponent("exports", isDirectory: true)
        let gpxURL = try await reloadedStore.exportGPXFile(to: exportDir, fileName: "test-waypoints.gpx")
        let rawXML = try String(contentsOf: gpxURL, encoding: .utf8)
        #expect(rawXML.contains(#"xmlns="http://www.topografix.com/GPX/1/1""#))
        #expect(rawXML.contains("&amp; &lt;Creek&gt; &quot;Ridge&quot; &apos;North&apos;"))
        #expect(rawXML.contains("<type>water</type>"))

        let parsed = try GPXDocument.parse(from: Data(rawXML.utf8))
        #expect(parsed.waypoints.count == 1)
        #expect(parsed.waypoints[0].name == specialName)
        #expect(parsed.waypoints[0].category == .water)
        #expect(parsed.waypoints[0].notes == "Clear snowmelt spring & stream")
        #expect(abs((parsed.waypoints[0].elevationMeters ?? 0) - 3_094.5) < 0.01)
    }

    @Test("GPXTrackStore keeps every fix on disk during recording, filters GPS jitter, and round-trips XML")
    func gpxTrackAtomicRecordingAndParsing() async throws {
        let tempDir = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let store = GPXTrackStore(directoryURL: tempDir)
        let t0 = Date(timeIntervalSince1970: 1_765_810_000)

        let started = try await store.startRecording(id: "leadville-loop", name: "Hope Pass Climb & Descent", startedAt: t0)
        #expect(started.points.isEmpty)

        let p1 = try GPXTrackPoint(latitude: 39.0500, longitude: -106.4000, elevationMeters: 2_900, timestamp: t0)
        // Jitter sample < 2m away should be ignored unless forced
        let jitter = try GPXTrackPoint(latitude: 39.050003, longitude: -106.400003, elevationMeters: 2_901, timestamp: t0.addingTimeInterval(2))
        let p2 = try GPXTrackPoint(latitude: 39.0600, longitude: -106.4000, elevationMeters: 3_150, timestamp: t0.addingTimeInterval(600))
        let p3 = try GPXTrackPoint(latitude: 39.0700, longitude: -106.3900, elevationMeters: 3_080, timestamp: t0.addingTimeInterval(1_200))

        _ = try await store.appendPoint(p1)
        _ = try await store.appendPoint(jitter)
        _ = try await store.appendPoint(p2)
        let midTrack = try await store.appendPoint(p3)
        #expect(midTrack.points.count == 3)

        // Killing the app now must lose nothing: another store reads the same points and totals from a copy of the folder.
        let killedDir = tempDir.appendingPathComponent("killed", isDirectory: true)
        try FileManager.default.createDirectory(at: killedDir, withIntermediateDirectories: true)
        for name in try FileManager.default.contentsOfDirectory(atPath: tempDir.path) where name != "killed" {
            try FileManager.default.copyItem(
                at: tempDir.appendingPathComponent(name), to: killedDir.appendingPathComponent(name)
            )
        }
        let survivors = try await GPXTrackStore(directoryURL: killedDir).listTracks()
        #expect(survivors.map(\.points) == [midTrack.points])
        #expect(survivors.first?.distanceMeters == midTrack.distanceMeters)

        // Active recording cannot be deleted mid-session
        await #expect(throws: NavigationStoreError.recordingAlreadyActive) {
            try await store.removeTrack(id: "leadville-loop")
        }

        let finished = try await store.finishRecording(endedAt: t0.addingTimeInterval(1_200))
        #expect(finished.points.count == 3)
        #expect(finished.distanceMeters > 2_000.0)
        #expect(abs(finished.ascentMeters - 250.0) < 0.01)
        #expect(abs(finished.descentMeters - 70.0) < 0.01)
        #expect(finished.bounds != nil)

        let savedList = try await store.listTracks()
        #expect(savedList.count == 1)
        #expect(savedList[0].name == "Hope Pass Climb & Descent")

        // Reject malformed GPX documents cleanly
        #expect(throws: NavigationStoreError.self) {
            _ = try GPXDocument.parse(from: Data("<gpx><wpt lat=\"999\" lon=\"0\"><name>Bad</name></wpt></gpx>".utf8))
        }

        try await store.removeTrack(id: "leadville-loop")
        #expect(try await store.listTracks().isEmpty)
    }

    private func makeTemporaryDirectory() throws -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-v020-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }
}

private final class MultiRegionMockTransport: HTTPTransport, @unchecked Sendable {
    private struct Region {
        var title: String
        var bounds: [Double]
        var mapBytes: Data
        var searchBytes: Data
    }

    private let regionBox = LockedBox(
        Region(
            title: "Leadville, Colorado",
            bounds: [-106.55, 39.13, -106.14, 39.40],
            mapBytes: Data("map".utf8),
            searchBytes: Data("search".utf8)
        )
    )

    func configureRegion(title: String, bounds: [Double], mapBytes: Data, searchBytes: Data) {
        regionBox.withLock { state in
            state.title = title
            state.bounds = bounds
            state.mapBytes = mapBytes
            state.searchBytes = searchBytes
        }
    }

    func data(for request: HTTPRequest) async throws -> (Data, HTTPResponseMeta) {
        let bodyBox = LockedBox(Data())
        let metaBox = LockedBox(HTTPResponseMeta(statusCode: 500))
        try await downloadStream(
            for: request,
            onResponse: { meta in metaBox.withLock { $0 = meta } },
            onChunk: { chunk in bodyBox.withLock { $0.append(chunk) } }
        )
        return (bodyBox.withLock { $0 }, metaBox.withLock { $0 })
    }

    func downloadStream(
        for request: HTTPRequest,
        onResponse: @Sendable (HTTPResponseMeta) throws -> Void,
        onChunk: @Sendable (Data) throws -> Void
    ) async throws {
        let region = regionBox.withLock { $0 }
        let mapSHA = SHA256Digest.hex(for: region.mapBytes)
        let searchSHA = SHA256Digest.hex(for: region.searchBytes)

        switch request.url.path {
        case "/trip-pack/manifest.json":
            let boundsText = region.bounds.map { String($0) }.joined(separator: ", ")
            let manifestJSON = """
            {
              "version": 1,
              "map": {
                "id": "\(mapSHA)",
                "title": "\(region.title)",
                "source": "https://build.protomaps.com/20261215.pmtiles",
                "attribution": "© OpenStreetMap contributors · Protomaps",
                "license": "ODbL-1.0",
                "bytes": \(region.mapBytes.count),
                "sha256": "\(mapSHA)",
                "bounds": [\(boundsText)]
              },
              "files": [
                { "name": "map.pmtiles", "bytes": \(region.mapBytes.count), "sha256": "\(mapSHA)" },
                { "name": "search.sqlite", "bytes": \(region.searchBytes.count), "sha256": "\(searchSHA)" }
              ],
              "places": {
                "count": 4,
                "source": "https://planet.openstreetmap.org/",
                "license": "ODbL-1.0",
                "attribution": "© OpenStreetMap contributors"
              }
            }
            """
            let data = Data(manifestJSON.utf8)
            try onResponse(HTTPResponseMeta(statusCode: 200, headers: ["Content-Type": "application/json"], expectedContentLength: Int64(data.count)))
            try onChunk(data)

        case "/trip-pack/map.pmtiles":
            try onResponse(HTTPResponseMeta(statusCode: 200, headers: ["ETag": "\"\(mapSHA)\""], expectedContentLength: Int64(region.mapBytes.count)))
            try onChunk(region.mapBytes)

        case "/trip-pack/search.sqlite":
            try onResponse(HTTPResponseMeta(statusCode: 200, headers: ["ETag": "\"\(searchSHA)\""], expectedContentLength: Int64(region.searchBytes.count)))
            try onChunk(region.searchBytes)

        default:
            try onResponse(HTTPResponseMeta(statusCode: 404))
        }
    }
}
