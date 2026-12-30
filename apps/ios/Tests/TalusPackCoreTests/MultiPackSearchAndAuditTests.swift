import Foundation
import Testing
#if canImport(SQLite3)
import SQLite3
#elseif canImport(CSQLite)
import CSQLite
#endif
@testable import TalusPackCore

@Suite("MultiPackSearchCoordinator & PackStorageAudit Tests")
struct MultiPackSearchAndAuditTests {
    @Test("Searches across installed packs concurrently, prioritizes active pack, deduplicates, filters bounds, and skips corrupt packs")
    func multiPackSearchDeduplicationBoundsAndResilience() async throws {
        let root = try makeTempRoot("multipack-search")
        defer { try? FileManager.default.removeItem(at: root) }

        let leadvilleBounds = try BoundingBox(west: -106.7, south: 38.9, east: -105.9, north: 39.5)
        let overlapBounds = try BoundingBox(west: -106.6, south: 39.0, east: -106.0, north: 39.4)
        let moabBounds = try BoundingBox(west: -110.2, south: 38.3, east: -109.1, north: 39.0)

        let packA = try installSyntheticPack(
            in: root,
            title: "Leadville Active",
            bounds: leadvilleBounds,
            places: [
                ("Café Leadville", "cafe", -106.3000, 39.2000),
                ("Hagerman Pass", "pass", -106.4620, 39.2610),
            ]
        )
        let packB = try installSyntheticPack(
            in: root,
            title: "Sawatch Overlap",
            bounds: overlapBounds,
            places: [
                // Duplicate landmark (~0m away, slightly different accent/casing) — must collapse to active pack hit.
                ("Cafe Leadville", "cafe", -106.30001, 39.20001),
                ("Leadville Spring", "water", -106.3500, 39.2200),
            ]
        )
        let packC = try installSyntheticPack(
            in: root,
            title: "Moab Corridor",
            bounds: moabBounds,
            places: [
                ("Leadville Outpost Moab", "camp", -109.5500, 38.5730),
            ]
        )
        let corruptPack = try installSyntheticPack(
            in: root,
            title: "Corrupt Secondary",
            bounds: leadvilleBounds,
            places: [("Leadville Ghost", "camp", -106.25, 39.25)],
            corruptSearchDB: true
        )

        let store = PackStore(rootDirectoryURL: root)
        _ = try await store.activatePack(versionID: packA.versionID, verifyDigests: false)

        let fullReport = try await store.searchAllInstalled(query: "Leadville")
        #expect(fullReport.searchedPackCount == 3)
        #expect(fullReport.skippedPackIDs == [corruptPack.versionID])

        // Active pack's Café Leadville wins deduplication and sorts first.
        let cafeHits = fullReport.hits.filter { $0.place.category == "cafe" }
        #expect(cafeHits.count == 1)
        #expect(cafeHits.first?.packVersionID == packA.versionID)
        #expect(cafeHits.first?.isFromActivePack == true)
        #expect(fullReport.hits.first?.isFromActivePack == true)
        #expect(fullReport.hits.contains { $0.packVersionID == packB.versionID && $0.place.name == "Leadville Spring" })
        #expect(fullReport.hits.contains { $0.packVersionID == packC.versionID && $0.place.name == "Leadville Outpost Moab" })

        // Bounding-box filter around Moab excludes Colorado packs before querying them.
        let moabOnly = try await store.searchAllInstalled(query: "Leadville", bounds: moabBounds)
        #expect(moabOnly.searchedPackCount == 1)
        #expect(moabOnly.skippedPackIDs.isEmpty)
        #expect(moabOnly.hits.count == 1)
        #expect(moabOnly.hits.first?.packVersionID == packC.versionID)

        // Invalid query throws upfront even when valid packs exist.
        await #expect(throws: PlaceSearchError.invalidQuery) {
            _ = try await store.searchAllInstalled(query: "   ")
        }
    }

    @Test("Audits active, inactive, staging, and orphan footprints and safely reclaims only unlocked staging directories")
    func storageAuditAndSafeReclamation() async throws {
        let root = try makeTempRoot("storage-audit")
        defer { try? FileManager.default.removeItem(at: root) }

        let bounds = try BoundingBox(west: -106.7, south: 38.9, east: -105.9, north: 39.5)
        let activePack = try installSyntheticPack(
            in: root,
            title: "Active Pack",
            bounds: bounds,
            places: [("Leadville", "town", -106.29, 39.25)]
        )
        let inactivePack = try installSyntheticPack(
            in: root,
            title: "Inactive Pack",
            bounds: bounds,
            places: [("Twin Lakes", "town", -106.38, 39.08)]
        )

        let store = PackStore(rootDirectoryURL: root)
        _ = try await store.activatePack(versionID: activePack.versionID, verifyDigests: false)

        // Create unlocked .partial, .repair, .damaged, orphan, and a LOCKED .partial directory.
        let unlockedPartial = root.appendingPathComponent("\(String(repeating: "a", count: 64)).partial", isDirectory: true)
        let lockedPartial = root.appendingPathComponent("\(String(repeating: "b", count: 64)).partial", isDirectory: true)
        let repairDir = root.appendingPathComponent("\(String(repeating: "c", count: 64)).repair", isDirectory: true)
        let damagedDir = root.appendingPathComponent("\(String(repeating: "d", count: 64)).damaged", isDirectory: true)
        let orphanDir = root.appendingPathComponent("unknown-leftover", isDirectory: true)

        for dir in [unlockedPartial, lockedPartial, repairDir, damagedDir, orphanDir] {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        try Data(repeating: 0x11, count: 1_200).write(to: unlockedPartial.appendingPathComponent("map.pmtiles"))
        try Data(repeating: 0x22, count: 800).write(to: lockedPartial.appendingPathComponent("map.pmtiles"))
        try Data(repeating: 0x33, count: 500).write(to: repairDir.appendingPathComponent("map.pmtiles"))
        try Data(repeating: 0x44, count: 300).write(to: damagedDir.appendingPathComponent("map.pmtiles"))
        try Data(repeating: 0x55, count: 200).write(to: orphanDir.appendingPathComponent("junk.bin"))

        // Hold an active lock on lockedPartial so reclaimStagingStorage skips it.
        let activeLock = try DirectoryLock(directoryURL: lockedPartial)
        defer { activeLock.close() }

        let auditBefore = try await store.auditStorage()
        #expect(auditBefore.entries.first?.id == activePack.versionID)
        #expect(auditBefore.entries.first?.kind == .activePack)
        #expect(auditBefore.entries.first?.title == "Active Pack")
        #expect(auditBefore.inactivePackCount == 1)
        #expect(auditBefore.stagingEntryCount == 5)
        #expect(auditBefore.activePackBytes > 0)
        #expect(auditBefore.inactivePackBytes > 0)
        #expect(auditBefore.stagingAndOrphanBytes >= 3_000)
        #expect(auditBefore.reclaimableBytes == auditBefore.stagingAndOrphanBytes)
        #expect(auditBefore.totalBytes == auditBefore.activePackBytes + auditBefore.inactivePackBytes + auditBefore.stagingAndOrphanBytes)

        let freed = try await store.reclaimStagingStorage()
        #expect(freed == 1_200 + 500 + 300)

        // Unlocked .partial/.repair/.damaged are gone; active, inactive, orphan, and locked .partial remain.
        #expect(!FileManager.default.fileExists(atPath: unlockedPartial.path))
        #expect(!FileManager.default.fileExists(atPath: repairDir.path))
        #expect(!FileManager.default.fileExists(atPath: damagedDir.path))
        #expect(FileManager.default.fileExists(atPath: lockedPartial.path))
        #expect(FileManager.default.fileExists(atPath: orphanDir.path))
        #expect(FileManager.default.fileExists(atPath: activePack.directoryURL.path))
        #expect(FileManager.default.fileExists(atPath: inactivePack.directoryURL.path))
    }

    // MARK: - Helpers

    private func makeTempRoot(_ prefix: String) throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-\(prefix)-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func installSyntheticPack(
        in root: URL,
        title: String,
        bounds: BoundingBox,
        places: [(String, String, Double, Double)],
        corruptSearchDB: Bool = false
    ) throws -> InstalledPack {
        let mapData = Data("PMTiles\u{03}".utf8) + Data(repeating: 0x42, count: 256)
        let stagingDir = root.appendingPathComponent(".build-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: stagingDir) }

        let searchURL = stagingDir.appendingPathComponent(TripPackConstants.searchFileName)
        if corruptSearchDB {
            try Data("not-a-sqlite-database".utf8).write(to: searchURL)
        } else {
            try createPlacesSQLite(at: searchURL, rows: places)
        }
        let searchData = try Data(contentsOf: searchURL)

        let mapSHA = SHA256Digest.hex(for: mapData)
        let searchSHA = SHA256Digest.hex(for: searchData)
        let mapFile = try PackFile(name: TripPackConstants.mapFileName, bytes: Int64(mapData.count), sha256: mapSHA)
        let searchFile = try PackFile(name: TripPackConstants.searchFileName, bytes: Int64(searchData.count), sha256: searchSHA)
        let entry = LibraryEntry(
            id: mapSHA,
            title: title,
            source: "https://example.com/map",
            attribution: "OSM",
            license: "ODbL",
            bytes: Int64(mapData.count),
            sha256: mapSHA,
            bounds: bounds
        )
        let placesMeta = try PackPlacesMetadata(
            count: max(1, places.count),
            source: "https://example.com/places",
            license: "ODbL",
            attribution: "OSM"
        )
        let manifest = try TripPackManifest(map: entry, files: [mapFile, searchFile], places: placesMeta)
        let manifestData = try manifest.canonicalJSONData()
        let versionID = SHA256Digest.hex(for: manifestData)

        let packDir = root.appendingPathComponent(versionID, isDirectory: true)
        try FileManager.default.createDirectory(at: packDir, withIntermediateDirectories: true)
        try mapData.write(to: packDir.appendingPathComponent(TripPackConstants.mapFileName))
        try searchData.write(to: packDir.appendingPathComponent(TripPackConstants.searchFileName))
        try manifestData.write(to: packDir.appendingPathComponent(TripPackConstants.manifestFileName))
        return InstalledPack(versionID: versionID, directoryURL: packDir, manifest: manifest)
    }

    private func createPlacesSQLite(at url: URL, rows: [(String, String, Double, Double)]) throws {
        var db: OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX
        guard sqlite3_open_v2(url.path, &db, flags, nil) == SQLITE_OK, let db else {
            throw PlaceSearchError.databaseOpenFailed("failed creating test search db")
        }
        defer { sqlite3_close_v2(db) }

        var sql = """
        PRAGMA user_version = 1;
        CREATE TABLE places (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT NOT NULL,
          longitude REAL NOT NULL,
          latitude REAL NOT NULL
        );
        CREATE VIRTUAL TABLE place_search USING fts5(name, category, content='places', content_rowid='id', prefix='2 3');
        CREATE VIRTUAL TABLE place_bounds USING rtree(id, west, east, south, north);
        """
        for (name, category, lon, lat) in rows {
            let safeName = name.replacingOccurrences(of: "'", with: "''")
            let safeCat = category.replacingOccurrences(of: "'", with: "''")
            sql += "INSERT INTO places(name, category, longitude, latitude) VALUES ('\(safeName)', '\(safeCat)', \(lon), \(lat));\n"
        }
        sql += """
        INSERT INTO place_search(place_search) VALUES ('rebuild');
        INSERT INTO place_bounds SELECT id, longitude, longitude, latitude, latitude FROM places;
        """
        var errMsg: UnsafeMutablePointer<CChar>?
        if sqlite3_exec(db, sql, nil, nil, &errMsg) != SQLITE_OK {
            let detail = errMsg.map { String(cString: $0) } ?? "sqlite3_exec failed"
            if let errMsg { sqlite3_free(errMsg) }
            throw PlaceSearchError.queryFailed(detail)
        }
    }
}
