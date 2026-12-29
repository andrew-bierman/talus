import Foundation
import Testing
@testable import TalusCompanionCore
@testable import TalusPackCore

@Suite("CompanionSnapshot")
struct CompanionSnapshotTests {
    @Test("CompanionWaypoint maps from FieldWaypoint and exposes GeoCoordinate")
    func waypointConversion() throws {
        let field = try FieldWaypoint(
            id: "wp-1",
            name: "Summit",
            category: .pass,
            notes: "Windy",
            latitude: 39.25,
            longitude: -106.29,
            elevationMeters: 3650
        )
        let companion = CompanionWaypoint(field)
        #expect(companion.id == "wp-1")
        #expect(companion.name == "Summit")
        #expect(companion.category == .pass)
        #expect(companion.coordinate == GeoCoordinate(latitude: 39.25, longitude: -106.29, elevationMeters: 3650))
    }

    @Test("hasSameContent ignores generatedAt and detects content changes")
    func hasSameContentComparison() {
        let t1 = Date(timeIntervalSince1970: 1_700_000_000)
        let t2 = Date(timeIntervalSince1970: 1_700_000_500)
        let wp = CompanionWaypoint(id: "w1", name: "Camp", category: .camp, latitude: 39.1, longitude: -106.2)

        let base = CompanionSnapshot(
            generatedAt: t1,
            activePackTitle: "Leadville",
            units: .metric,
            waypoints: [wp],
            totalWaypointCount: 3,
            recording: nil
        )
        let newerTimestamp = CompanionSnapshot(
            generatedAt: t2,
            activePackTitle: "Leadville",
            units: .metric,
            waypoints: [wp],
            totalWaypointCount: 3,
            recording: nil
        )
        #expect(base.hasSameContent(as: newerTimestamp))

        let changedUnits = CompanionSnapshot(
            generatedAt: t1,
            activePackTitle: "Leadville",
            units: .imperial,
            waypoints: [wp],
            totalWaypointCount: 3,
            recording: nil
        )
        #expect(!base.hasSameContent(as: changedUnits))

        let changedTotal = CompanionSnapshot(
            generatedAt: t1,
            activePackTitle: "Leadville",
            units: .metric,
            waypoints: [wp],
            totalWaypointCount: 4,
            recording: nil
        )
        #expect(!base.hasSameContent(as: changedTotal))
    }

    @Test("replacingRecording clamps generatedAt so timestamps never regress")
    func replacingRecordingClampsTimestamp() {
        let baseDate = Date(timeIntervalSince1970: 1_700_001_000)
        let olderDate = Date(timeIntervalSince1970: 1_700_000_500)
        let newerDate = Date(timeIntervalSince1970: 1_700_002_000)

        let snapshot = CompanionSnapshot(
            generatedAt: baseDate,
            activePackTitle: "Leadville",
            units: .metric,
            waypoints: [],
            recording: nil
        )
        let recording = CompanionRecording(
            name: "Ridge",
            startedAt: baseDate,
            distanceMeters: 450,
            pointCount: 12
        )

        let withOlderClock = snapshot.replacingRecording(with: .active(recording), at: olderDate)
        #expect(withOlderClock.generatedAt == baseDate)
        #expect(withOlderClock.recording == recording)

        let cleared = withOlderClock.replacingRecording(with: .idle, at: newerDate)
        #expect(cleared.generatedAt == newerDate)
        #expect(cleared.recording == nil)
    }

    @Test("CompanionRecordingState, CompanionCommand, and CompanionReply round-trip Codable")
    func recordingStateAndReplyCodable() throws {
        let rec = CompanionRecording(
            name: "Morning",
            startedAt: Date(timeIntervalSince1970: 1_700_000_000),
            distanceMeters: 1200,
            pointCount: 30
        )
        #expect(CompanionRecordingState(nil) == .idle)
        #expect(CompanionRecordingState(nil).recording == nil)
        #expect(CompanionRecordingState(rec) == .active(rec))
        #expect(CompanionRecordingState(rec).recording == rec)

        let reply = CompanionReply(
            accepted: false,
            message: "Waypoints unavailable",
            snapshot: nil,
            recordingState: .active(rec)
        )
        let encoder = JSONEncoder()
        let decoder = JSONDecoder()
        let decodedReply = try decoder.decode(CompanionReply.self, from: try encoder.encode(reply))
        #expect(decodedReply == reply)

        for command in CompanionCommand.allCases {
            let decodedCommand = try decoder.decode(CompanionCommand.self, from: try encoder.encode(command))
            #expect(decodedCommand == command)
        }
    }
}
