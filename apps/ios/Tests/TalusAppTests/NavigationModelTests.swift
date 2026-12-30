#if canImport(SwiftUI)
import Foundation
import Testing
@testable import TalusApp
import TalusPackCore
#if canImport(CoreLocation)
import CoreLocation
#endif

/// Recording, importing and following through the app's model, with real storage and simulated GPS.
@MainActor
@Suite("Recording, importing and following on the phone", .serialized)
struct NavigationModelTests {
    private let directory = FileManager.default.temporaryDirectory
        .appendingPathComponent("talus-navigation-\(UUID().uuidString)", isDirectory: true)
    private let userDefaults = UserDefaults(suiteName: "talus-navigation-\(UUID().uuidString)")!

    private func launch() async -> TalusAppModel {
        let model = TalusAppModel(
            packsDirectoryURL: directory.appendingPathComponent("Packs", isDirectory: true),
            navigationDirectoryURL: directory.appendingPathComponent("Navigation", isDirectory: true),
            userDefaults: userDefaults
        )
        await model.onLaunch()
        return model
    }

    private func move(_ model: TalusAppModel, to latitude: Double, _ longitude: Double = 10) {
        model.locationManager.applySimulatedFix(FieldGPSFix(
            coordinate: GeoCoordinate(latitude: latitude, longitude: longitude), horizontalAccuracyMeters: 4
        ))
    }

    /// A position as the device's GPS delivers it.
    private func receive(_ model: TalusAppModel, at latitude: Double, secondsAgo: TimeInterval = 0) {
        model.locationManager.receive(FieldGPSFix(
            coordinate: GeoCoordinate(latitude: latitude, longitude: 10),
            horizontalAccuracyMeters: 4,
            timestamp: Date(timeIntervalSinceNow: -secondsAgo)
        ))
    }

    private func gpxFile(_ text: String, _ name: String = "Pass") throws -> URL {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("\(name).gpx")
        try Data(text.utf8).write(to: url)
        return url
    }

    private let route = """
    <gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
      <wpt lat="10.001" lon="10"><name>Ford</name></wpt>
      <rte><rtept lat="10" lon="10"/><rtept lat="10.01" lon="10"/></rte>
    </gpx>
    """

    @Test("An opened file is saved only on request, then followed across a relaunch until its track is deleted")
    func importAndFollow() async throws {
        let model = await launch()
        await model.openGPXFile(try gpxFile(route))
        #expect(model.activeSheet == .gpxImport)
        #expect(model.pendingImport?.summary == "1 track and 1 waypoint")
        #expect(model.savedTracks.isEmpty)

        model.activeSheet = nil
        #expect(model.pendingImport == nil)
        await model.saveImport()
        #expect(model.savedTracks.isEmpty)

        await model.openGPXFile(try gpxFile(route))
        await model.saveImport()
        #expect(model.activeSheet == nil)
        #expect(model.statusBanner == "Imported 1 track and 1 waypoint.")
        #expect(model.waypoints.map(\.name) == ["Ford"])
        let track = try #require(model.savedTracks.first)
        #expect(track.name == "Pass")

        model.follow(track)
        move(model, to: 10.009)
        #expect(model.following?.title == "To the start · Pass")
        model.reverseFollowing()
        #expect(model.following?.title == "To the end · Pass")
        move(model, to: 10.005, 10.01)
        #expect(model.following?.stateText == "Off the line")

        let relaunched = await launch()
        #expect(relaunched.following?.title == "To the end · Pass")
        #expect(relaunched.following?.stateText == "Waiting for GPS")
        await relaunched.deleteTrack(id: track.id)
        #expect(relaunched.following == nil)
        #expect(await launch().following == nil)
    }

    @Test("The map keeps to the followed line when another file is imported or a recording ends")
    func mapKeepsToTheLine() async throws {
        let model = await launch()
        await model.openGPXFile(try gpxFile(route))
        await model.saveImport()
        let line = try #require(model.savedTracks.first)
        model.follow(line)
        let focus = model.mapFocusRequest

        await model.openGPXFile(try gpxFile(route))
        await model.saveImport()
        let other = try #require(model.savedTracks.first { $0.id != line.id })
        #expect(model.mapFocusRequest == focus)
        #expect(model.canShowOnMap(line))
        #expect(!model.canShowOnMap(other))

        move(model, to: 10)
        #expect(await model.startTrackRecording(name: "Out"))
        #expect(model.mapTracks.map(\.name) == ["Pass", "Out"])
        await model.stopTrackRecording()
        #expect(model.mapTracks.map(\.id) == [line.id])

        model.stopFollowing()
        #expect(model.canShowOnMap(other))
    }

    @Test("The newest opened file is shown, also when an earlier one takes longer to read")
    func newestFileWins() async throws {
        let model = await launch()
        let slow = try gpxFile("<gpx><rte>\(String(repeating: #"<rtept lat="1" lon="2"/>"#, count: 200_000))</rte></gpx>", "Slow")
        let first = Task { await model.openGPXFile(slow) }
        try await waitUntil { model.openedFiles == 1 }
        await model.openGPXFile(try gpxFile(route))
        await first.value
        #expect(model.pendingImport?.tracks.map(\.name) == ["Pass"])
    }

    @Test("An old position does not choose the direction of a line")
    func ignoresOldFixes() async throws {
        let model = await launch()
        await model.openGPXFile(try gpxFile(route))
        await model.saveImport()
        model.follow(try #require(model.savedTracks.first))
        receive(model, at: 10.009, secondsAgo: 600)
        #expect(model.following?.reversed == nil)
        receive(model, at: 10)
        #expect(model.following?.title == "To the end · Pass")
    }

    @Test("A recording leaves out a position cached before it, and keeps a fix that arrives late")
    func recordsLateButNotCachedFixes() async throws {
        let model = await launch()
        // Started a while ago, so that a fix can be both old and from the recording.
        _ = try await model.trackStore.startRecording(name: "Out", startedAt: Date(timeIntervalSinceNow: -900))
        await model.reloadNavigationState()
        receive(model, at: 10.001, secondsAgo: 1_200)
        receive(model, at: 10.002, secondsAgo: 600)
        receive(model, at: 10.003)
        try await waitUntil { model.activeRecordingTrack?.points.last?.latitude == 10.003 }
        #expect(model.activeRecordingTrack?.points.map(\.latitude) == [10.002, 10.003])
    }

    @Test("An idle denied authorization callback does not cancel an active recording")
    func idleDeniedAuthDoesNotCancelRecording() async throws {
        let model = await launch()
        _ = try await model.trackStore.startRecording(name: "Out", startedAt: Date(timeIntervalSinceNow: -60))
        await model.reloadNavigationState()
        #expect(model.activeRecordingTrack != nil)

        model.locationManager.applyAuthorizationStatus(.denied)
        for _ in 0..<20 { await Task.yield() }

        #expect(model.locationManager.authorizationSummary == .denied)
        #expect(model.locationManager.lastLocationError == nil)
        #expect(model.activeRecordingTrack?.name == "Out")
    }

    #if canImport(CoreLocation)
    @Test("Positions delivered together are all kept, in order, without the invalid ones")
    func batchedPositions() {
        func location(_ latitude: Double, accuracy: Double = 4, at seconds: TimeInterval) -> CLLocation {
            CLLocation(
                coordinate: CLLocationCoordinate2D(latitude: latitude, longitude: 10),
                altitude: 0,
                horizontalAccuracy: accuracy,
                verticalAccuracy: -1,
                timestamp: Date(timeIntervalSince1970: seconds)
            )
        }
        let fixes = FieldLocationManager.fixes(from: [
            location(10.001, at: 1), location(10.002, accuracy: -1, at: 2), location(10.003, at: 3),
        ])
        #expect(fixes.map(\.coordinate.latitude) == [10.001, 10.003])
        #expect(fixes.map(\.timestamp.timeIntervalSince1970) == [1, 3])
    }
    #endif

    @Test("A file opened while another is being saved is shown after it")
    func openedWhileSaving() async throws {
        let model = await launch()
        await model.openGPXFile(try gpxFile(route))
        let save = Task { await model.saveImport() }
        // Yields, as a sleep could outlast the save.
        for _ in 0..<10_000 where !model.isSavingImport { await Task.yield() }
        #expect(model.isSavingImport)
        // The same name again, so it is numbered only if it was read after the first was saved.
        await model.openGPXFile(try gpxFile(route))
        await save.value
        #expect(model.savedTracks.map(\.name) == ["Pass"])
        #expect(model.pendingImport?.tracks.map(\.name) == ["Pass (2)"])
    }

    @Test("An import that cannot be saved stays open for another try")
    func failedSave() async throws {
        let model = await launch()
        await model.openGPXFile(try gpxFile(route))
        let tracks = directory.appendingPathComponent("Navigation/Tracks", isDirectory: true)
        try FileManager.default.createDirectory(at: tracks, withIntermediateDirectories: true)
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: tracks.path)
        await model.saveImport()
        #expect(model.errorMessage?.hasPrefix("Nothing was imported. ") == true)
        #expect(model.activeSheet == .gpxImport)

        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: tracks.path)
        await model.saveImport()
        #expect(model.savedTracks.map(\.name) == ["Pass"])
        #expect(model.activeSheet == nil)
    }

    @Test("A refused file is explained and saves nothing")
    func refusedFile() async throws {
        let model = await launch()
        await model.openGPXFile(try gpxFile("not a track"))
        #expect(model.errorMessage == "This file is damaged or is not a GPX file.")
        #expect(model.activeSheet == nil)
        #expect(model.savedTracks.isEmpty)
    }

    @Test("Following back leaves the recording running, and fixes go on in the background only while it runs")
    func followBack() async throws {
        let model = await launch()
        move(model, to: 10)
        #expect(!model.locationManager.updatesInBackground)
        #expect(await model.startTrackRecording(name: "Out"))
        #expect(model.locationManager.updatesInBackground)
        for step in 1...4 {
            move(model, to: 10 + Double(step) / 1_000)
            try await waitUntil { model.activeRecordingTrack?.points.count == step + 1 }
        }
        model.followBack()
        move(model, to: 10.003)
        #expect(model.following?.title == "To the start · Out")
        #expect(model.following?.stateText == "On the line")
        try await waitUntil { model.activeRecordingTrack?.points.count == 6 }
        #expect(model.following?.track.points.count == 5)

        await model.stopTrackRecording()
        #expect(!model.locationManager.updatesInBackground)
        #expect(model.savedTracks.first?.points.count == 6)
        #expect(model.following != nil)
        model.stopFollowing()
        #expect(await launch().following == nil)
    }

    @Test("A recording that was cut off is saved at the next launch, shown and explained once")
    func interruptedRecording() async throws {
        let interrupted = await launch()
        move(interrupted, to: 10)
        #expect(await interrupted.startTrackRecording(name: "Cut"))

        let model = await launch()
        #expect(model.savedTracks.map(\.name) == ["Cut"])
        #expect(model.displayedTrack?.name == "Cut")
        // Opening a file may be what launched the app.
        await model.openGPXFile(try gpxFile(route))
        #expect(model.activeSheet == .gpxImport)
        #expect(model.recoveryNotice?.hasPrefix("Recording was cut off after ") == true)
        #expect(await launch().recoveryNotice == nil)
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0..<100 where !condition() { try await Task.sleep(for: .milliseconds(50)) }
        #expect(condition())
    }
}
#endif
