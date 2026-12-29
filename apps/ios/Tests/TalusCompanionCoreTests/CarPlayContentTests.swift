import Foundation
import Testing
@testable import TalusCompanionCore
import TalusPackCore

@Suite("CarPlayContent")
struct CarPlayContentTests {
    @Test("Respects maximumItemCount bounds of zero and one")
    func maximumItemCountBounds() {
        let snapshot = makeSnapshot(waypoints: [makeWaypoint("w1")])
        #expect(CarPlayContent.sections(for: snapshot, from: trailhead, maximumItemCount: 0).isEmpty)

        let one = CarPlayContent.sections(for: snapshot, from: trailhead, maximumItemCount: 1)
        #expect(one.count == 1)
        #expect(one[0].rows.map(\.id) == ["recording"])
    }

    @Test("Switches recording row between idle and active states")
    func recordingRowStates() {
        let idle = makeSnapshot(title: nil)
        let idleRow = CarPlayContent.sections(for: idle, from: nil, maximumItemCount: 5)[0].rows[0]
        #expect(idleRow.title == "Record Track")
        #expect(idleRow.detail == "No offline map installed")
        #expect(idleRow.action == .startRecording)

        let active = makeSnapshot(recording: CompanionRecording(
            name: "Ridge Loop", startedAt: baseDate, distanceMeters: 2_500, pointCount: 12
        ))
        let activeRow = CarPlayContent.sections(for: active, from: nil, maximumItemCount: 5)[0].rows[0]
        #expect(activeRow.title == "Stop Recording")
        #expect(activeRow.detail.contains("Ridge Loop"))
        #expect(activeRow.action == .stopRecording)
    }

    @Test("Renders empty and unreadable waypoint states and sorts nearest with origin")
    func waypointStatesAndHeaders() {
        let empty = makeSnapshot(waypoints: [])
        let noOrigin = CarPlayContent.sections(for: empty, from: nil, maximumItemCount: 10)
        #expect(noOrigin[1].header == "Waypoints")
        #expect(noOrigin[1].rows[0].title == "No Waypoints")
        #expect(noOrigin[1].rows[0].action == nil)

        let unreadable = CarPlayContent.sections(for: empty, from: trailhead, maximumItemCount: 10, hasUnreadableWaypoints: true)
        #expect(unreadable[1].header == "Nearest Waypoints")
        #expect(unreadable[1].rows[0].title == "Waypoints Unavailable")

        let populated = makeSnapshot(waypoints: [
            makeWaypoint("far", name: "Far Camp", latitude: 41.0, longitude: -105.0),
            makeWaypoint("near", name: "Near Camp", latitude: 40.01, longitude: -105.0)
        ])
        let nearest = CarPlayContent.sections(for: populated, from: trailhead, maximumItemCount: 10)
        #expect(nearest[1].rows.map(\.id) == ["waypoint.near", "waypoint.far"])
        #expect(nearest[1].rows[0].action == .showWaypoint(id: "near"))
    }

    @Test("Builds waypoint detail items and returns nil for missing waypoint")
    func waypointDetail() {
        let wp = makeWaypoint("w1", name: "Summit", latitude: 40.05, longitude: -105.0, elevation: 3_600)
        let snapshot = makeSnapshot(waypoints: [wp])

        #expect(CarPlayContent.detail(forWaypointID: "missing", in: snapshot, from: trailhead) == nil)

        let withOrigin = CarPlayContent.detail(forWaypointID: "w1", in: snapshot, from: trailhead)
        #expect(withOrigin?.title == "Summit")
        #expect(withOrigin?.items.map(\.title) == ["Type", "Straight Line", "Elevation"])

        let withoutOrigin = CarPlayContent.detail(forWaypointID: "w1", in: snapshot, from: nil)
        #expect(withoutOrigin?.items.map(\.title) == ["Type", "Elevation"])
    }
}
