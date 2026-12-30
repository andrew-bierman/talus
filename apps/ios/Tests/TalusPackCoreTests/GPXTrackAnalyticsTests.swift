import Foundation
import Testing
@testable import TalusPackCore

@Suite("GPXTrackAnalytics Elevation Binning & Douglas-Peucker Simplification")
struct GPXTrackAnalyticsTests {
    @Test("Analyzes multi-segment track without bridging segment gaps, computing grade, moving time, and elevation bins")
    func multiSegmentAnalytics() throws {
        let t0 = Date(timeIntervalSince1970: 1_700_000_000)

        // Segment 1: moving north ~111 m per step every 20s (~5.56 m/s) climbing 3000 -> 3040 m (~18% grade on 20m / 111m).
        let seg1: [GPXTrackPoint] = [
            try GPXTrackPoint(latitude: 39.2000, longitude: -106.3000, elevationMeters: 3000, timestamp: t0),
            try GPXTrackPoint(latitude: 39.2010, longitude: -106.3000, elevationMeters: 3020, timestamp: t0.addingTimeInterval(20)),
            try GPXTrackPoint(latitude: 39.2020, longitude: -106.3000, elevationMeters: 3040, timestamp: t0.addingTimeInterval(40)),
            // Stationary rest stop for 120s (same coordinate -> excluded from movingDurationSeconds).
            try GPXTrackPoint(latitude: 39.2020, longitude: -106.3000, elevationMeters: 3040, timestamp: t0.addingTimeInterval(160)),
        ]
        // Segment 2: starts 10 km away with a 500 m elevation drop across the gap — must NOT count gap distance or descent.
        let seg2: [GPXTrackPoint] = [
            try GPXTrackPoint(latitude: 39.3000, longitude: -106.3000, elevationMeters: 2540, timestamp: t0.addingTimeInterval(200)),
            try GPXTrackPoint(latitude: 39.3010, longitude: -106.3000, elevationMeters: 2525, timestamp: t0.addingTimeInterval(225)),
        ]

        let track = try GPXTrack(
            id: "analytics-1",
            name: "Sawatch Climb",
            startedAt: t0,
            endedAt: t0.addingTimeInterval(225),
            segments: [seg1, seg2]
        )

        let summary = track.analytics(binCount: 3)
        #expect(summary.segmentCount == 2)
        #expect(summary.pointCount == 6)
        #expect(abs(summary.totalDistanceMeters - track.distanceMeters) < 0.01)
        #expect(abs(summary.ascentMeters - 40.0) < 0.01)
        #expect(abs(summary.descentMeters - 15.0) < 0.01)
        #expect(summary.minElevationMeters == 2525)
        #expect(summary.maxElevationMeters == 3040)
        // Moving time = 20 + 20 + 25 = 65s (120s rest stop and 40s inter-segment gap excluded).
        #expect(abs(summary.movingDurationSeconds - 65.0) < 0.01)
        #expect(summary.averageMovingSpeedMetersPerSecond != nil)
        #expect((summary.averageMovingSpeedMetersPerSecond ?? 0) > 4.0)
        // Max grade ~= 20 m / ~111.19 m * 100 ~= 17.99%
        #expect(summary.maxGradePercent != nil)
        #expect(abs((summary.maxGradePercent ?? 0) - 18.0) < 0.5)

        // Uniform elevation bins cover the full track distance with exact total sample count.
        #expect(summary.elevationBins.count == 3)
        #expect(summary.elevationBins.reduce(0) { $0 + $1.sampleCount } == 6)
        #expect(summary.elevationBins.first?.startDistanceMeters == 0)
        #expect(abs((summary.elevationBins.last?.endDistanceMeters ?? 0) - summary.totalDistanceMeters) < 0.01)
    }

    @Test("Handles zero-distance and empty tracks without NaN or crashes")
    func zeroDistanceAndEmptyTracks() throws {
        let empty = try GPXTrack(id: "empty", name: "Empty", points: [])
        let emptySummary = empty.analytics(binCount: 10)
        #expect(emptySummary.segmentCount == 0)
        #expect(emptySummary.elevationBins.isEmpty)
        #expect(emptySummary.minElevationMeters == nil)
        #expect(emptySummary.averageMovingSpeedMetersPerSecond == nil)

        let stationary = try GPXTrack(
            id: "stat",
            name: "Camp",
            points: [
                try GPXTrackPoint(latitude: 39.25, longitude: -106.3, elevationMeters: 3100, timestamp: nil),
                try GPXTrackPoint(latitude: 39.25, longitude: -106.3, elevationMeters: 3105, timestamp: nil),
            ]
        )
        let statSummary = stationary.analytics(binCount: 8)
        #expect(statSummary.elevationBins.count == 1)
        #expect(statSummary.elevationBins[0].minElevationMeters == 3100)
        #expect(statSummary.elevationBins[0].maxElevationMeters == 3105)
        #expect(statSummary.elevationBins[0].meanElevationMeters == 3102.5)
        #expect(statSummary.maxGradePercent == nil)
    }

    @Test("Simplifies polylines iteratively with Douglas-Peucker while preserving sharp switchbacks and segment breaks")
    func douglasPeuckerSimplification() throws {
        // Collinear points along latitude with one sharp 500 m east dogleg at index 2.
        let seg1: [GPXTrackPoint] = [
            try GPXTrackPoint(latitude: 39.2000, longitude: -106.3000, elevationMeters: 3000, timestamp: nil),
            try GPXTrackPoint(latitude: 39.2050, longitude: -106.3000, elevationMeters: 3050, timestamp: nil),
            try GPXTrackPoint(latitude: 39.2100, longitude: -106.2940, elevationMeters: 3120, timestamp: nil), // ~520 m east
            try GPXTrackPoint(latitude: 39.2150, longitude: -106.2970, elevationMeters: 3150, timestamp: nil),
            try GPXTrackPoint(latitude: 39.2200, longitude: -106.3000, elevationMeters: 3200, timestamp: nil),
        ]
        // Collinear segment of 5 points collapses to just its 2 endpoints at 10 m tolerance.
        let seg2: [GPXTrackPoint] = [
            try GPXTrackPoint(latitude: 39.3000, longitude: -106.3000, elevationMeters: 2900, timestamp: nil),
            try GPXTrackPoint(latitude: 39.3010, longitude: -106.3000, elevationMeters: 2910, timestamp: nil),
            try GPXTrackPoint(latitude: 39.3020, longitude: -106.3000, elevationMeters: 2920, timestamp: nil),
            try GPXTrackPoint(latitude: 39.3030, longitude: -106.3000, elevationMeters: 2930, timestamp: nil),
            try GPXTrackPoint(latitude: 39.3040, longitude: -106.3000, elevationMeters: 2940, timestamp: nil),
        ]

        let track = try GPXTrack(
            id: "dp-1",
            name: "Dogleg Track",
            startedAt: Date(timeIntervalSince1970: 1_700_000_000),
            endedAt: nil,
            segments: [seg1, seg2]
        )

        let simplified = try track.simplified(toleranceMeters: 20.0)
        #expect(simplified.segments.count == 2)
        // Segment 1 preserves start, sharp dogleg apex, and end (drops near-collinear intermediate points).
        #expect(simplified.segments[0].first == seg1.first)
        #expect(simplified.segments[0].last == seg1.last)
        #expect(simplified.segments[0].contains(seg1[2]))
        #expect(simplified.segments[0].count < seg1.count)
        // Segment 2 is purely collinear, collapsing from 5 points to 2 endpoints.
        #expect(simplified.segments[1].count == 2)
        #expect(simplified.segments[1].first == seg2.first)
        #expect(simplified.segments[1].last == seg2.last)

        // Zero or non-finite tolerance returns points untouched.
        #expect(GPXTrackAnalytics.simplify(seg2, toleranceMeters: 0).count == seg2.count)
        #expect(GPXTrackAnalytics.simplify(seg2, toleranceMeters: .nan).count == seg2.count)
    }
}
