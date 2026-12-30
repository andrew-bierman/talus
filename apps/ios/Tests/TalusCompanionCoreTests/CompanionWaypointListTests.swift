import Foundation
import Testing
@testable import TalusCompanionCore
import TalusPackCore

@Suite("CompanionWaypointList")
struct CompanionWaypointListTests {
    @Test("Respects limit <= 0, preserves order without origin, and sorts nearest with origin")
    func orderingAndLimits() {
        let a = makeWaypoint("a", name: "Zebra", latitude: 40.05, longitude: -105.0)
        let b = makeWaypoint("b", name: "Alpha", latitude: 40.01, longitude: -105.0)

        #expect(CompanionWaypointList.rows(for: [a, b], from: trailhead, units: .metric, limit: 0).isEmpty)

        let unordered = CompanionWaypointList.rows(for: [a, b], from: nil, units: .metric, limit: 2)
        #expect(unordered.map(\.id) == ["a", "b"])
        #expect(unordered[0].detail == WaypointCategory.camp.displayTitle)

        let ordered = CompanionWaypointList.rows(for: [a, b], from: trailhead, units: .metric, limit: 1)
        #expect(ordered.map(\.id) == ["b"])
    }

    @Test("Reports At position within 0.5m, ignores non-finite altitude, and rejects invalid coordinates")
    func originValidationAndAtPosition() {
        let wp = makeWaypoint("w1", latitude: 40.0, longitude: -105.0)

        let atPos = CompanionWaypointList.row(for: wp, from: trailhead, units: .metric)
        #expect(atPos.detail == "At position")
        #expect(atPos.distanceMeters != nil)

        let nanAltitudeOrigin = GeoCoordinate(latitude: 40.01, longitude: -105.0, elevationMeters: .nan)
        let withNanAlt = CompanionWaypointList.row(for: wp, from: nanAltitudeOrigin, units: .metric)
        #expect(withNanAlt.distanceMeters != nil)

        let invalidOrigin = GeoCoordinate(latitude: 95.0, longitude: -105.0)
        let withInvalidOrigin = CompanionWaypointList.row(for: wp, from: invalidOrigin, units: .metric)
        #expect(withInvalidOrigin.distanceMeters == nil)
        #expect(withInvalidOrigin.detail == WaypointCategory.camp.displayTitle)
    }

    @Test("Normalizes arrowRotation into [0, 360) and returns 0 for non-finite angles")
    func arrowRotationNormalization() {
        #expect(CompanionWaypointList.arrowRotation(bearingDegrees: 90, headingDegrees: 30) == 60)
        #expect(CompanionWaypointList.arrowRotation(bearingDegrees: 10, headingDegrees: 350) == 20)
        #expect(CompanionWaypointList.arrowRotation(bearingDegrees: .nan, headingDegrees: 0) == 0)
        #expect(CompanionWaypointList.arrowRotation(bearingDegrees: 45, headingDegrees: .infinity) == 0)
    }

    @Test("Top-K sorting matches single-row formatting and places invalid waypoints last")
    func topKSortingAndFormattingParity() {
        let validNear = makeWaypoint("near", name: "Near Camp", latitude: 40.01, longitude: -105.0)
        let validTieA = makeWaypoint("tie-a", name: "Alpha", latitude: 40.02, longitude: -105.0)
        let validTieB = makeWaypoint("tie-b", name: "Beta", latitude: 40.02, longitude: -105.0)
        let invalid = makeWaypoint("bad", name: "Corrupt", latitude: 95.0, longitude: -105.0)

        let rows = CompanionWaypointList.rows(
            for: [invalid, validTieB, validTieA, validNear],
            from: trailhead,
            units: .metric,
            limit: 4
        )
        #expect(rows.map(\.id) == ["near", "tie-a", "tie-b", "bad"])
        #expect(rows[0].detail == GeoMath.formatDistanceAndBearing(from: trailhead, to: validNear.coordinate, units: .metric))
        #expect(rows[3].distanceMeters == nil)
        #expect(rows[3].detail == invalid.category.displayTitle)
    }
}
