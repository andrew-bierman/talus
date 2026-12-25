#if canImport(SwiftUI)
import Foundation
import Testing
@testable import TalusApp
import TalusCompanionCore
import TalusPackCore

/// The phone's side of the watch and CarPlay features, with real storage and simulated GPS.
@MainActor
@Suite("Companion state and commands on the phone", .serialized)
struct CompanionModelTests {
    @Test("Every caller of onLaunch waits until saved data is loaded")
    func concurrentLaunch() async throws {
        let model = try await makeModel(waypointCount: 3)
        let callers = (0..<4).map { _ in
            Task { @MainActor in
                await model.onLaunch()
                return model.waypoints.count
            }
        }
        for caller in callers { #expect(await caller.value == 3) }
    }

    @Test("Above the limit, the waypoints nearest the live position are kept and the total stays true")
    func waypointLimit() async throws {
        let model = try await makeModel(waypointCount: 103)
        await model.onLaunch()
        moveTo(latitude: 10, in: model)
        let snapshot = model.companionSnapshot
        #expect(snapshot.waypoints.count == CompanionCodec.maximumWaypoints)
        #expect(snapshot.totalWaypointCount == 103)
        #expect(snapshot.waypoints.contains { $0.name == "w0" })
        #expect(!snapshot.waypoints.contains { $0.name == "w102" })
    }

    @Test("Repeated start and stop commands record exactly one track")
    func duplicateCommands() async throws {
        let model = try await makeModel()
        await model.onLaunch()
        moveTo(latitude: 10, in: model)
        let starts = (0..<5).map { _ in Task { @MainActor in await model.answer(.startRecording) { false } } }
        for start in starts {
            let reply = await start.value
            #expect(reply.accepted)
            #expect(reply.snapshot?.recording != nil)
        }
        let stops = (0..<3).map { _ in Task { @MainActor in await model.answer(.stopRecording) { true } } }
        for stop in stops {
            let reply = await stop.value
            #expect(reply.accepted)
            #expect(reply.snapshot?.recording == nil)
        }
        #expect(model.savedTracks.count == 1)
    }

    @Test("Starting is refused in the background, and the phone keeps its own message")
    func backgroundStart() async throws {
        let model = try await makeModel()
        await model.onLaunch()
        model.errorMessage = "Earlier problem"
        let reply = await model.answer(.startRecording) { true }
        #expect(!reply.accepted)
        #expect(reply.message?.contains("Open Talus on iPhone") == true)
        #expect(model.activeRecordingTrack == nil)
        #expect(model.errorMessage == "Earlier problem")
    }

    @Test("A damaged waypoint file never replaces the watch's copy with an empty list")
    func damagedWaypoints() async throws {
        let model = try await makeModel(damaged: true)
        let refused = await model.answer(.requestSnapshot) { false }
        #expect(!refused.accepted)
        #expect(refused.snapshot == nil)

        moveTo(latitude: 10, in: model)
        let started = await model.answer(.startRecording) { false }
        #expect(started.accepted)
        #expect(started.recordingState?.recording != nil, "The watch needs this to offer Stop")
        let stopped = await model.answer(.stopRecording) { false }
        #expect(stopped.recordingState == .idle)

        #expect(await model.pinWaypoint(name: "New camp", category: .camp, latitude: 1, longitude: 1))
        let recovered = await model.answer(.requestSnapshot) { false }
        #expect(recovered.snapshot?.waypoints.count == 1)
    }

    @Test("The observer reports at once, spaces out later changes, delivers the last one, and stops")
    func observer() async throws {
        let model = try await makeModel()
        await model.onLaunch()
        var latitudes: [Double?] = []
        let observer = CompanionModelObserver(model: model, minimumInterval: 1) { _, origin in
            latitudes.append(origin?.latitude)
        }
        observer.start()
        #expect(latitudes == [nil])

        for latitude in 1...20 { moveTo(latitude: Double(latitude), in: model) }
        try await waitUntil { latitudes.count == 2 }
        #expect(latitudes == [nil, 20])

        observer.stop()
        moveTo(latitude: 30, in: model)
        try await Task.sleep(for: .milliseconds(1_300))
        #expect(latitudes == [nil, 20])
    }

    // MARK: - Helpers

    private func makeModel(waypointCount: Int = 0, damaged: Bool = false) async throws -> TalusAppModel {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-companion-\(UUID().uuidString)", isDirectory: true)
        let navigation = directory.appendingPathComponent("Navigation", isDirectory: true)
        try FileManager.default.createDirectory(at: navigation, withIntermediateDirectories: true)
        let store = FieldWaypointStore(directoryURL: navigation)
        for index in 0..<waypointCount {
            try await store.addWaypoint(
                name: "w\(index)", category: .camp, latitude: 10 + Double(index) * 0.01, longitude: 10
            )
        }
        if damaged {
            try Data("x".utf8).write(to: navigation.appendingPathComponent("waypoints.json"))
        }
        return TalusAppModel(
            packsDirectoryURL: directory.appendingPathComponent("Packs", isDirectory: true),
            navigationDirectoryURL: navigation
        )
    }

    private func moveTo(latitude: Double, in model: TalusAppModel) {
        model.locationManager.applySimulatedFix(FieldGPSFix(
            coordinate: GeoCoordinate(latitude: latitude, longitude: 10), horizontalAccuracyMeters: 4
        ))
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0..<100 where !condition() { try await Task.sleep(for: .milliseconds(50)) }
        #expect(condition())
    }
}
#endif
