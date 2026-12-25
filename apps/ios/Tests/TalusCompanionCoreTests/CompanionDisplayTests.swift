import Foundation
import Testing
@testable import TalusCompanionCore
import TalusPackCore

@Suite("Companion waypoint list and CarPlay content")
struct CompanionDisplayTests {
    // In the phone's order, which is neither by distance nor by name.
    private let waypoints = [
        makeWaypoint("far", name: "B", latitude: 41), makeWaypoint("near", name: "C", latitude: 40.01),
        makeWaypoint("mid", name: "A", latitude: 40.5),
    ]
    private let badOrigins = [
        GeoCoordinate(latitude: .nan, longitude: 0), GeoCoordinate(latitude: 0, longitude: .infinity),
        GeoCoordinate(latitude: 95, longitude: 0),
    ]

    @Test("Nearest waypoints come first when the position is known")
    func nearestFirst() {
        let rows = CompanionWaypointList.rows(for: waypoints, from: trailhead, units: .metric)
        #expect(rows.map(\.id) == ["near", "mid", "far"])
        #expect(rows[0].detail == "1.11 km · 000° N")
        #expect(CompanionWaypointList.rows(for: waypoints, from: trailhead, units: .metric, limit: 1).map(\.id) == ["near"])
        #expect(CompanionWaypointList.rows(for: waypoints, from: trailhead, units: .metric, limit: -1).isEmpty)
        #expect(CompanionWaypointList.row(for: makeWaypoint("here"), from: trailhead, units: .metric).detail == "At position")
    }

    @Test("An unusable position counts as no position")
    func unusableOrigin() {
        let snapshot = makeSnapshot(waypoints: waypoints)
        for origin in badOrigins {
            let rows = CompanionWaypointList.rows(for: waypoints, from: origin, units: .metric)
            #expect(rows.map(\.id) == ["far", "near", "mid"])
            #expect(rows.allSatisfy { $0.distanceMeters == nil && $0.detail == "Camp" })
            let sections = CarPlayContent.sections(for: snapshot, from: origin, maximumItemCount: 12)
            #expect(sections.last?.header == "Waypoints")
            let detail = CarPlayContent.detail(forWaypointID: "far", in: snapshot, from: origin)
            #expect(detail?.items.map(\.title) == ["Type"])
        }
    }

    @Test("A fix without a usable altitude still gives distances")
    func originWithoutAltitude() {
        let origin = GeoCoordinate(latitude: 40, longitude: -105, elevationMeters: .nan)
        #expect(CompanionWaypointList.rows(for: waypoints, from: origin, units: .metric).map(\.id) == ["near", "mid", "far"])
        let sections = CarPlayContent.sections(for: makeSnapshot(waypoints: waypoints), from: origin, maximumItemCount: 12)
        #expect(sections.last?.header == "Nearest Waypoints")
    }

    @Test("A waypoint without a valid position sorts last and shows no distance")
    func unusableWaypoint() {
        let rows = CompanionWaypointList.rows(
            for: [makeWaypoint("bad", latitude: .nan)] + waypoints, from: trailhead, units: .metric
        )
        #expect(rows.map(\.id) == ["near", "mid", "far", "bad"])
        #expect(rows.last?.distanceMeters == nil)
        #expect(rows.last?.detail == "Camp")
    }

    @Test("Arrow rotation stays in range for any heading")
    func arrowRotation() {
        #expect(CompanionWaypointList.arrowRotation(bearingDegrees: 10, headingDegrees: 350) == 20)
        #expect(CompanionWaypointList.arrowRotation(bearingDegrees: 350, headingDegrees: 10) == 340)
        #expect(CompanionWaypointList.arrowRotation(bearingDegrees: 0, headingDegrees: 720) == 0)
        for (bearing, heading) in [(Double.nan, 0), (0, .nan), (.infinity, 0), (0, 1e-20)] {
            #expect(CompanionWaypointList.arrowRotation(bearingDegrees: bearing, headingDegrees: heading) == 0)
        }
    }

    @Test("CarPlay never exceeds the item limit and keeps the recording control first")
    func carPlayLimits() {
        let snapshot = makeSnapshot(waypoints: waypoints)
        for (limit, expected) in [(-1, 0), (0, 0), (1, 1), (2, 2), (3, 3), (12, 4)] {
            for content in [snapshot, makeSnapshot()] {
                let rows = CarPlayContent.sections(for: content, from: trailhead, maximumItemCount: limit).flatMap(\.rows)
                #expect(rows.count <= max(0, limit))
                if limit > 0 { #expect(rows.first?.action == .startRecording) }
                if !content.waypoints.isEmpty { #expect(rows.count == expected) }
            }
        }
        let two = CarPlayContent.sections(for: snapshot, from: trailhead, maximumItemCount: 2).flatMap(\.rows)
        #expect(two.last?.action == .showWaypoint(id: "near"))
    }

    @Test("Row ids stay unique when a waypoint uses the id of a fixed row")
    func rowIdentity() {
        let snapshot = makeSnapshot(waypoints: [makeWaypoint("recording"), makeWaypoint("waypoints.empty")])
        let rows = CarPlayContent.sections(for: snapshot, from: nil, maximumItemCount: 12).flatMap(\.rows)
        #expect(Set(rows.map(\.id)).count == 3)
        #expect(rows.map(\.action) == [
            .startRecording, .showWaypoint(id: "recording"), .showWaypoint(id: "waypoints.empty"),
        ])
    }

    @Test("CarPlay offers to stop an active recording, and a deleted waypoint has no detail")
    func recordingAndDetail() {
        let snapshot = makeSnapshot(
            waypoints: [makeWaypoint("a", latitude: 40.01, elevation: 1_500)],
            recording: CompanionRecording(name: "Loop", startedAt: baseDate, distanceMeters: 2_500, pointCount: 9)
        )
        let first = CarPlayContent.sections(for: snapshot, from: nil, maximumItemCount: 1).first?.rows.first
        #expect(first?.action == .stopRecording)
        #expect(first?.detail == "Loop · 2.50 km")
        let detail = CarPlayContent.detail(forWaypointID: "a", in: snapshot, from: trailhead)
        #expect(detail?.items.map(\.detail) == ["Camp", "1.11 km · 000° N", "1500 m"])
        #expect(CarPlayContent.detail(forWaypointID: "gone", in: snapshot, from: trailhead) == nil)
    }

    @Test("The throttle spaces updates and recovers from a clock set backwards")
    func throttle() {
        var throttle = CompanionThrottle(minimumInterval: 10)
        #expect(throttle.delayBeforeSending(now: baseDate) == nil)
        #expect(throttle.delayBeforeSending(now: baseDate.addingTimeInterval(4)) == 6)
        #expect(throttle.delayBeforeSending(now: baseDate.addingTimeInterval(10)) == nil)
        #expect(throttle.delayBeforeSending(now: baseDate.addingTimeInterval(-500)) == nil)
    }
}
