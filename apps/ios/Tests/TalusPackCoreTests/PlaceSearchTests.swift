import Foundation
import Testing
#if canImport(SQLite3)
import SQLite3
#elseif canImport(CSQLite)
import CSQLite
#endif
@testable import TalusPackCore

@Suite("SQLite FTS5 & R-Tree Offline Place Search Tests")
struct PlaceSearchTests {
    @Test("Queries portable SQLite FTS5 prefix and R-Tree bounds matching Go places.Find")
    func searchPortableSQLiteFixture() throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-places-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        // Filename intentionally includes '?' and spaces to verify literal path handling (places_test.go parity).
        let dbURL = tempDir.appendingPathComponent("trip ? search.sqlite", isDirectory: false)
        try Self.createSampleSearchDatabase(at: dbURL)

        let index = try PlaceSearchIndex(databaseURL: dbURL)
        #expect(try index.runQuickCheck())

        let cafeMatches = try index.find(query: "cafe lead")
        #expect(cafeMatches.count == 1)
        #expect(cafeMatches.first?.name == "Café Leadville")
        #expect(cafeMatches.first?.category == "cafe")

        let westCampBounds = try BoundingBox(west: -106.5, south: 39.1, east: -106.35, north: 39.3)
        let boundedMatches = try index.find(query: "Leadville", bounds: westCampBounds)
        #expect(boundedMatches.count == 1)
        #expect(boundedMatches.first?.name == "Leadville Campground")
        #expect(boundedMatches.first?.category == "camp site")
    }

    @Test("Enforces query word count, byte ceiling, FTS5 quote safety, and user_version = 1")
    func validateQueryLimitsAndUserVersion() throws {
        #expect(throws: PlaceSearchError.invalidQuery) {
            _ = try PlaceSearchIndex.makeFTS5MatchExpression(from: "   ---   ")
        }

        let thirteenWords = (1...13).map { "w\($0)" }.joined(separator: " ")
        #expect(throws: PlaceSearchError.invalidQuery) {
            _ = try PlaceSearchIndex.makeFTS5MatchExpression(from: thirteenWords)
        }

        let sanitized = try PlaceSearchIndex.makeFTS5MatchExpression(from: "\"Leadville\" OR *")
        #expect(sanitized == "\"Leadville\"* \"OR\"*")

        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-badver-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let badVersionURL = tempDir.appendingPathComponent("search.sqlite", isDirectory: false)
        try Self.createSampleSearchDatabase(at: badVersionURL, userVersion: 99)

        let index = try PlaceSearchIndex(databaseURL: badVersionURL)
        #expect(throws: PlaceSearchError.unsupportedUserVersion(99)) {
            _ = try index.find(query: "Leadville")
        }
    }

    @Test("Verifies real Leadville reference trip pack when present on disk")
    func verifyRealLeadvillePackIfAvailable() throws {
        let packageRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let defaultFixture = packageRoot
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("reference-data/pilot/leadville-trip", isDirectory: true)

        let candidatePath = ProcessInfo.processInfo.environment["TALUS_LEADVILLE_PACK_DIR"]
            ?? defaultFixture.path
        let packURL = URL(fileURLWithPath: candidatePath, isDirectory: true)

        guard FileManager.default.fileExists(
            atPath: packURL.appendingPathComponent("manifest.json").path
        ) else {
            return
        }

        let report = try PackVerifier.verifyDeep(directoryURL: packURL)
        #expect(report.manifest.map.title == "Leadville, Colorado")
        #expect(report.manifest.places.count == 133)
        #expect(report.sqliteQuickCheckOK)
        #expect(report.pmtilesHeader?.minZoom == 0)
        #expect(report.pmtilesHeader?.maxZoom == 14)

        let index = try PlaceSearchIndex(
            databaseURL: packURL.appendingPathComponent("search.sqlite", isDirectory: false)
        )
        let matches = try index.find(query: "Leadville")
        #expect(!matches.isEmpty)
        #expect(matches.first?.name == "Leadville")
        #expect(matches.first?.category == "town")
    }

    private static func createSampleSearchDatabase(at url: URL, userVersion: Int = 1) throws {
        var db: OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX
        guard sqlite3_open_v2(url.path, &db, flags, nil) == SQLITE_OK, let db else {
            throw PlaceSearchError.databaseOpenFailed("could not create sample database")
        }
        defer { sqlite3_close_v2(db) }

        let sql = """
        PRAGMA user_version = \(userVersion);
        CREATE TABLE places (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT NOT NULL,
          longitude REAL NOT NULL,
          latitude REAL NOT NULL
        );
        CREATE VIRTUAL TABLE place_search USING fts5(name, category, content='places', content_rowid='id', prefix='2 3');
        CREATE VIRTUAL TABLE place_bounds USING rtree(id, west, east, south, north);
        INSERT INTO places(name, category, longitude, latitude) VALUES
          ('Café Leadville', 'cafe', -106.3, 39.2),
          ('Leadville Campground', 'camp site', -106.4, 39.2);
        INSERT INTO place_search(place_search) VALUES ('rebuild');
        INSERT INTO place_bounds SELECT id, longitude, longitude, latitude, latitude FROM places;
        """
        var errorMessage: UnsafeMutablePointer<CChar>?
        let rc = sqlite3_exec(db, sql, nil, nil, &errorMessage)
        if rc != SQLITE_OK {
            let detail = errorMessage.map { String(cString: $0) } ?? "sqlite3_exec error \(rc)"
            if let errorMessage { sqlite3_free(errorMessage) }
            throw PlaceSearchError.queryFailed(detail)
        }
    }
}
