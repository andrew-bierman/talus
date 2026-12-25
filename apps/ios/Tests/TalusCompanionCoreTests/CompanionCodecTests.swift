import Foundation
import Testing
@testable import TalusCompanionCore
import TalusPackCore

@Suite("Companion codec")
struct CompanionCodecTests {
    private func snapshotMessage(_ json: String) -> [String: Any] {
        [CompanionCodec.snapshotKey: Data(json.utf8)]
    }

    private func json(
        version: String = "1", waypoint: String = "", total: String = "1", recording: String = "null", date: String = "0"
    ) -> String {
        """
        {"schemaVersion":\(version),"generatedAt":\(date),"units":"metric","waypoints":[\(waypoint)],\
        "totalWaypointCount":\(total),"recording":\(recording)}
        """
    }

    @Test("Commands, snapshots and replies survive the round trip")
    func roundTrip() throws {
        for command in CompanionCommand.allCases {
            #expect(try CompanionCodec.decodeCommand(CompanionCodec.encode(command)) == command)
        }
        let snapshot = makeSnapshot(
            waypoints: [makeWaypoint("a", name: "Lac d'Émosson 🏕️", elevation: 1_930)], total: 140,
            recording: CompanionRecording(name: "Loop", startedAt: baseDate, distanceMeters: 1_200, pointCount: 40)
        )
        #expect(try CompanionCodec.decodeSnapshot(CompanionCodec.encode(snapshot)) == snapshot)
        #expect(try CompanionCodec.decodeSnapshot(CompanionCodec.encodeFitting(snapshot)) == snapshot)
        for reply in [
            CompanionReply(accepted: true, snapshot: snapshot),
            CompanionReply(accepted: false, message: "Open Talus on iPhone.", snapshot: nil),
        ] {
            #expect(try CompanionCodec.decodeReply(CompanionCodec.encode(reply)) == reply)
            #expect(try CompanionCodec.decodeReply(CompanionCodec.encodeFitting(reply)) == reply)
        }
    }

    @Test("Values no phone could have saved are refused as damaged")
    func damagedValues() throws {
        let good = #"{"id":"a","name":"A","category":"camp","latitude":40,"longitude":-105}"#
        #expect(try CompanionCodec.decodeSnapshot(snapshotMessage(json(waypoint: good))).waypoints.count == 1)

        let damaged = [
            json(waypoint: good.replacingOccurrences(of: "40", with: "91")),
            json(waypoint: good.replacingOccurrences(of: "40", with: "1e999")),
            json(waypoint: good.replacingOccurrences(of: "40", with: "null")),
            json(waypoint: good, total: "0"),
            json(total: "-1"),
            json(date: "1e300"),
            json(recording: #"{"name":"T","startedAt":0,"distanceMeters":-1,"pointCount":2}"#),
            json(recording: #"{"name":"T","startedAt":0,"distanceMeters":1,"pointCount":-2}"#),
            json(recording: #"{"name":"T","startedAt":-1e300,"distanceMeters":1,"pointCount":2}"#),
            "", "not json", "[]",
        ]
        for text in damaged {
            #expect(throws: CompanionCodecError.malformedPayload, "\(text)") {
                try CompanionCodec.decodeSnapshot(snapshotMessage(text))
            }
        }
    }

    @Test("A different schema version asks for an update, even when its shape is unreadable")
    func unsupportedSchema() throws {
        let changedShape = #"{"schemaVersion":2,"waypoints":{"a":[1,2]}}"#
        #expect(throws: CompanionCodecError.unsupportedSchema(2)) {
            try CompanionCodec.decodeSnapshot(snapshotMessage(changedShape))
        }
        #expect(throws: CompanionCodecError.unsupportedSchema(2)) {
            try CompanionCodec.decodeSnapshot(snapshotMessage(json(version: "2")))
        }
        #expect(throws: CompanionCodecError.unsupportedSchema(2)) {
            try CompanionCodec.decodeReply([
                CompanionCodec.replyKey: Data(#"{"accepted":true,"snapshot":\#(changedShape)}"#.utf8),
            ])
        }
    }

    @Test("Missing and oversized payloads are refused")
    func missingAndOversized() {
        #expect(throws: CompanionCodecError.missingPayload) { try CompanionCodec.decodeSnapshot([:]) }
        #expect(throws: CompanionCodecError.missingPayload) {
            try CompanionCodec.decodeSnapshot([CompanionCodec.snapshotKey: "text"])
        }
        let size = CompanionCodec.maximumPayloadBytes + 1
        #expect(throws: CompanionCodecError.payloadTooLarge(size)) {
            try CompanionCodec.decodeSnapshot([CompanionCodec.snapshotKey: Data(count: size)])
        }
    }

    @Test("Long names are shortened before any waypoint is left out", arguments: ["x", "山", "👨‍👩‍👧‍👦", "\u{1}", "/"])
    func longNamesStillFit(unit: String) throws {
        let name = String(repeating: unit, count: 2_000)
        let waypoints = (0..<100).map { makeWaypoint(UUID().uuidString + "\($0)", name: name, elevation: 1234.5678) }
        let snapshot = makeSnapshot(
            title: name, waypoints: waypoints, total: 250,
            recording: CompanionRecording(name: name, startedAt: baseDate, distanceMeters: 5, pointCount: 2)
        )
        #expect(throws: CompanionCodecError.self) { try CompanionCodec.encode(snapshot) }

        let sent = try CompanionCodec.decodeSnapshot(CompanionCodec.encodeFitting(snapshot))
        #expect(sent.waypoints.map(\.id) == waypoints.map(\.id))
        #expect(sent.totalWaypointCount == 250)
        for waypoint in sent.waypoints {
            #expect(waypoint.name.hasSuffix("…"))
            #expect(waypoint.name.count > 1)
            // Whole characters only: nothing but the original unit is left once the ellipsis is gone.
            #expect(waypoint.name.dropLast().allSatisfy { String($0) == unit })
        }

        let reply = CompanionReply(accepted: true, message: "Recording started.", snapshot: snapshot)
        let answered = try CompanionCodec.decodeReply(CompanionCodec.encodeFitting(reply))
        #expect(answered.message == reply.message)
        #expect(answered.snapshot?.waypoints.count == 100)
    }

    @Test("Waypoints that cannot fit are left out without losing the others or the total")
    func oversizedIdentifiers() throws {
        let huge = makeWaypoint(String(repeating: "i", count: 70_000))
        let mixed = makeSnapshot(waypoints: [huge, makeWaypoint("b"), makeWaypoint("c")])
        let sent = try CompanionCodec.decodeSnapshot(CompanionCodec.encodeFitting(mixed))
        #expect(sent.waypoints.map(\.id) == ["b", "c"])
        #expect(sent.totalWaypointCount == 3)

        let large = makeSnapshot(waypoints: (0..<100).map { makeWaypoint("\($0)" + String(repeating: "i", count: 1_000)) })
        let payload = try CompanionCodec.encodeFitting(large)
        let size = try #require(payload[CompanionCodec.snapshotKey]).count
        #expect(size <= CompanionCodec.maximumPayloadBytes)
        #expect(size > CompanionCodec.maximumPayloadBytes - 1_500)
        #expect(try CompanionCodec.decodeSnapshot(payload).totalWaypointCount == 100)
    }

    @Test("One bad value on the phone does not stop every update to the watch")
    func fittingCleansBadValues() throws {
        let snapshot = makeSnapshot(
            waypoints: [
                makeWaypoint("bad", latitude: .nan), makeWaypoint("far", longitude: 200),
                makeWaypoint("height", elevation: .infinity), makeWaypoint("ok", elevation: 10),
            ],
            recording: CompanionRecording(name: "T", startedAt: baseDate, distanceMeters: .nan, pointCount: -1)
        )
        let sent = try CompanionCodec.decodeSnapshot(CompanionCodec.encodeFitting(snapshot))
        #expect(sent.waypoints == [makeWaypoint("height"), makeWaypoint("ok", elevation: 10)])
        #expect(sent.totalWaypointCount == 4)
        #expect(sent.recording?.distanceMeters == 0)
        #expect(sent.recording?.pointCount == 0)
    }

    @Test("Snapshots over the waypoint limit keep the first ones and the real total")
    func waypointLimit() throws {
        let snapshot = makeSnapshot(waypoints: (0..<150).map { makeWaypoint("\($0)") })
        let sent = try CompanionCodec.decodeSnapshot(CompanionCodec.encodeFitting(snapshot))
        #expect(sent.waypoints == Array(snapshot.waypoints.prefix(CompanionCodec.maximumWaypoints)))
        #expect(sent.totalWaypointCount == 150)
    }

    @Test("A reply without a snapshot still carries the recording, and keeps the watch's waypoints")
    func recordingWithoutSnapshot() throws {
        let recording = CompanionRecording(name: "Ridge", startedAt: baseDate, distanceMeters: 5, pointCount: 2)
        let reply = CompanionReply(accepted: true, snapshot: nil, recordingState: .active(recording))
        let decoded = try CompanionCodec.decodeReply(CompanionCodec.encodeFitting(reply))
        let state = try #require(decoded.recordingState)

        let stored = makeSnapshot(waypoints: [makeWaypoint("a")])
        let updated = stored.replacingRecording(with: state, at: baseDate.addingTimeInterval(-60))
        #expect(updated.recording == recording)
        #expect(updated.waypoints == stored.waypoints)
        #expect(updated.generatedAt >= stored.generatedAt, "An older date would be dropped as out of date")

        let damaged = CompanionRecording(name: "Ridge", startedAt: baseDate, distanceMeters: -1, pointCount: 2)
        let hostile = CompanionReply(accepted: true, snapshot: nil, recordingState: .active(damaged))
        #expect(throws: CompanionCodecError.malformedPayload) {
            try CompanionCodec.decodeReply(CompanionCodec.encode(hostile))
        }
    }
}
