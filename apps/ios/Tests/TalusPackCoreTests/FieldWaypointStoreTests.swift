import Foundation
import Testing
@testable import TalusPackCore

@Suite("FieldWaypointStore")
struct FieldWaypointStoreTests {
    private func makeTempDir() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("FieldWaypointStoreTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    @Test("WaypointCategory infers categories and exposes titles and SF Symbols")
    func waypointCategoryInference() {
        #expect(WaypointCategory.inferred(from: "  WATER ") == .water)
        #expect(WaypointCategory.inferred(from: "alpine hut") == .camp)
        #expect(WaypointCategory.inferred(from: "Mountain Saddle") == .pass)
        #expect(WaypointCategory.inferred(from: "Natural Spring") == .water)
        #expect(WaypointCategory.inferred(from: "Gas Station") == .fuel)
        #expect(WaypointCategory.inferred(from: "Avalanche Closure") == .hazard)
        #expect(WaypointCategory.inferred(from: "unmapped_poi") == .trailhead)

        for category in WaypointCategory.allCases {
            #expect(category.id == category.rawValue)
            #expect(!category.displayTitle.isEmpty)
            #expect(!category.systemImageName.isEmpty)
        }
    }

    @Test("FieldWaypoint trims name/notes and rejects empty names or invalid coordinates")
    func waypointValidation() throws {
        let wp = try FieldWaypoint(
            id: "wp-1",
            name: "  Camp Alpha \n",
            category: .camp,
            notes: "  Sheltered ridge  ",
            latitude: 39.25,
            longitude: -106.29,
            elevationMeters: 3100
        )
        #expect(wp.name == "Camp Alpha")
        #expect(wp.notes == "Sheltered ridge")
        #expect(wp.coordinate == GeoCoordinate(latitude: 39.25, longitude: -106.29, elevationMeters: 3100))

        #expect(throws: NavigationStoreError.emptyName) {
            _ = try FieldWaypoint(name: "   \n ", category: .camp, latitude: 39.0, longitude: -106.0)
        }
        #expect(throws: NavigationStoreError.invalidCoordinate(latitude: 95.0, longitude: -106.0)) {
            _ = try FieldWaypoint(name: "Bad Lat", category: .hazard, latitude: 95.0, longitude: -106.0)
        }
        #expect(throws: NavigationStoreError.invalidCoordinate(latitude: 39.0, longitude: -106.0)) {
            _ = try FieldWaypoint(name: "NaN Elev", category: .hazard, latitude: 39.0, longitude: -106.0, elevationMeters: .nan)
        }
    }

    @Test("Store CRUD orders newest-first and throws waypointNotFound for unknown IDs")
    func storeCRUDAndOrdering() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = FieldWaypointStore(directoryURL: dir)

        #expect(try await store.listWaypoints().isEmpty)

        let t1 = Date(timeIntervalSince1970: 1_700_000_000)
        let t2 = Date(timeIntervalSince1970: 1_700_000_100)
        let first = try await store.addWaypoint(
            name: "Trailhead",
            category: .trailhead,
            latitude: 39.1,
            longitude: -106.3,
            createdAt: t1
        )
        let second = try await store.addWaypoint(
            name: "Spring",
            category: .water,
            notes: "Flowing",
            latitude: 39.15,
            longitude: -106.32,
            createdAt: t2
        )

        let listed = try await store.listWaypoints()
        #expect(listed.map(\.id) == [second.id, first.id])

        let updated = try await store.updateWaypoint(
            id: first.id,
            name: "Main Trailhead",
            category: .pass,
            notes: "Gate open"
        )
        #expect(updated.name == "Main Trailhead")
        #expect(updated.category == .pass)
        #expect(updated.notes == "Gate open")

        await #expect(throws: NavigationStoreError.waypointNotFound("missing-id")) {
            _ = try await store.updateWaypoint(id: "missing-id", name: "Nope")
        }

        try await store.removeWaypoint(id: second.id)
        #expect(try await store.listWaypoints().map(\.id) == [first.id])

        await #expect(throws: NavigationStoreError.waypointNotFound(second.id)) {
            try await store.removeWaypoint(id: second.id)
        }
    }

    @Test("Store preserves damaged file on read and salvages valid entries when adding")
    func damagedFileRecovery() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = FieldWaypointStore(directoryURL: dir)

        // Mix one valid entry and one invalid (empty name) entry inside JSON.
        let mixedJSON = """
        [
          {
            "id": "valid-1",
            "name": "Good Camp",
            "category": "camp",
            "notes": "",
            "latitude": 39.2,
            "longitude": -106.3,
            "createdAt": "2026-12-29T00:00:00Z"
          },
          {
            "id": "corrupt-1",
            "name": 12345,
            "category": "camp",
            "notes": "",
            "latitude": 39.2,
            "longitude": -106.3,
            "createdAt": "2026-12-29T00:00:00Z"
          }
        ]
        """
        let fileURL = await store.waypointsFileURL
        try Data(mixedJSON.utf8).write(to: fileURL)

        await #expect(throws: NavigationStoreError.damagedWaypointFile) {
            _ = try await store.listWaypoints()
        }

        _ = try await store.addWaypoint(
            name: "Recovered Ridge",
            category: .pass,
            latitude: 39.3,
            longitude: -106.4
        )
        let recovered = try await store.listWaypoints()
        #expect(Set(recovered.map(\.name)) == ["Recovered Ridge", "Good Camp"])

        let contents = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        #expect(contents.contains { $0.hasPrefix("waypoints-damaged-") && $0.hasSuffix(".json") })
    }

    @Test("Exports GPX file with sanitized filename")
    func exportGPXSanitizesFilename() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let exportDir = dir.appendingPathComponent("exports", isDirectory: true)
        let store = FieldWaypointStore(directoryURL: dir)

        _ = try await store.addWaypoint(
            name: "High Pass",
            category: .pass,
            latitude: 39.25,
            longitude: -106.29
        )

        let defaultExport = try await store.exportGPXFile(to: exportDir, fileName: "   ")
        #expect(defaultExport.lastPathComponent == "talus-field-export.gpx")

        let customExport = try await store.exportGPXFile(to: exportDir, fileName: "trip/day1")
        #expect(customExport.lastPathComponent == "trip-day1.gpx")
        let xml = try String(contentsOf: customExport, encoding: .utf8)
        #expect(xml.contains("<gpx"))
        #expect(xml.contains("High Pass"))
    }

    @Test("Cached waypoint reads invalidate when file changes externally or is removed")
    func cacheInvalidatesOnExternalModificationAndRemoval() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = FieldWaypointStore(directoryURL: dir)

        _ = try await store.addWaypoint(name: "First Camp", category: .camp, latitude: 39.2, longitude: -106.3)
        // Warm cache hit.
        #expect(try await store.listWaypoints().map(\.name) == ["First Camp"])
        #expect(try await store.listWaypoints().map(\.name) == ["First Camp"])

        // External write via a second store instance invalidates the first store's cache.
        let externalStore = FieldWaypointStore(directoryURL: dir)
        _ = try await externalStore.addWaypoint(name: "Second Camp", category: .water, latitude: 39.25, longitude: -106.35)
        let refreshed = try await store.listWaypoints()
        #expect(Set(refreshed.map(\.name)) == ["First Camp", "Second Camp"])

        // External removal clears cache and returns empty.
        try FileManager.default.removeItem(at: await store.waypointsFileURL)
        #expect(try await store.listWaypoints().isEmpty)
    }
}
