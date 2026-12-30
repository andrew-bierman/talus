import Foundation
import Testing
@testable import TalusPackCore

@Suite("Field Collection Filter Tests")
struct FieldCollectionFilterTests {
    private func sampleWaypoints() throws -> [FieldWaypoint] {
        [
            try FieldWaypoint(
                id: "w1",
                name: "Café Creek Camp",
                category: .camp,
                notes: "Sheltered pines, spring water nearby",
                latitude: 39.25,
                longitude: -106.29
            ),
            try FieldWaypoint(
                id: "w2",
                name: "Halfmoon Trailhead",
                category: .trailhead,
                notes: "Pit toilet and parking",
                latitude: 39.18,
                longitude: -106.38
            ),
            try FieldWaypoint(
                id: "w3",
                name: "Upper Spring",
                category: .water,
                notes: "Flows through August",
                latitude: 39.21,
                longitude: -106.34
            ),
            try FieldWaypoint(
                id: "w4",
                name: "Mosquito Pass",
                category: .pass,
                notes: "Snow cornice into July",
                latitude: 39.28,
                longitude: -106.19
            ),
        ]
    }

    private func sampleTracks() throws -> [GPXTrack] {
        let p1 = try GPXTrackPoint(latitude: 39.25, longitude: -106.29)
        let p2 = try GPXTrackPoint(latitude: 39.26, longitude: -106.30)
        return [
            try GPXTrack(id: "t1", name: "Mt. Elbert North Ridge", points: [p1, p2]),
            try GPXTrack(id: "t2", name: "Café Loop Shortcut", points: [p1, p2]),
            try GPXTrack(id: "t3", name: "Turquoise Lake Perimeter", points: [p1, p2]),
        ]
    }

    @Test("Filters waypoints by diacritic-insensitive tokens across name, notes, and category")
    func filtersWaypoints() throws {
        let waypoints = try sampleWaypoints()

        #expect(FieldCollectionFilter.filterWaypoints(waypoints, query: "   ").map(\.id) == ["w1", "w2", "w3", "w4"])
        #expect(FieldCollectionFilter.filterWaypoints(waypoints, query: "cafe").map(\.id) == ["w1"])
        #expect(FieldCollectionFilter.filterWaypoints(waypoints, query: "camp water").map(\.id) == ["w1"])
        #expect(FieldCollectionFilter.filterWaypoints(waypoints, query: "trailhead").map(\.id) == ["w2"])
        #expect(FieldCollectionFilter.filterWaypoints(waypoints, query: "august", category: .water).map(\.id) == ["w3"])
        #expect(FieldCollectionFilter.filterWaypoints(waypoints, query: "water", category: .pass).isEmpty)
    }

    @Test("Counts waypoints by category in a single pass")
    func countsByCategory() throws {
        var waypoints = try sampleWaypoints()
        waypoints.append(try FieldWaypoint(id: "w5", name: "Ridge Camp", category: .camp, latitude: 39.3, longitude: -106.2))

        let counts = FieldCollectionFilter.countWaypointsByCategory(waypoints)
        #expect(counts[.camp] == 2)
        #expect(counts[.trailhead] == 1)
        #expect(counts[.water] == 1)
        #expect(counts[.pass] == 1)
        #expect(counts[.fuel] == nil)
    }

    @Test("Filters tracks by multi-token diacritic-insensitive name queries")
    func filtersTracks() throws {
        let tracks = try sampleTracks()

        #expect(FieldCollectionFilter.filterTracks(tracks, query: "").map(\.id) == ["t1", "t2", "t3"])
        #expect(FieldCollectionFilter.filterTracks(tracks, query: "cafe shortcut").map(\.id) == ["t2"])
        #expect(FieldCollectionFilter.filterTracks(tracks, query: "elbert ridge").map(\.id) == ["t1"])
        #expect(FieldCollectionFilter.filterTracks(tracks, query: "glacier").isEmpty)
    }
}
