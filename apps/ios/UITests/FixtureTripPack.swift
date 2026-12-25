import CryptoKit
import Foundation
import SQLite3

/// A small, valid trip pack built in memory: PMTiles v3 basemap, FTS5 + R-Tree place index, and manifest.
struct FixtureTripPack: Sendable {
    static let title = "Leadville, Colorado"

    let map: Data
    let search: Data

    init() throws {
        map = Self.makeMapArchive()
        search = try Self.makeSearchDatabase()
    }

    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    var manifestJSON: Data {
        let mapHash = Self.sha256(map)
        return Data("""
        {
          "version": 1,
          "map": \(mapEntryJSON(hash: mapHash)),
          "files": [
            {"name": "map.pmtiles", "bytes": \(map.count), "sha256": "\(mapHash)"},
            {"name": "search.sqlite", "bytes": \(search.count), "sha256": "\(Self.sha256(search))"}
          ],
          "places": {
            "count": 4,
            "source": "https://example.com/places",
            "license": "ODbL-1.0",
            "attribution": "© OpenStreetMap contributors"
          }
        }
        """.utf8)
    }

    var libraryJSON: Data {
        Data("""
        {
          "entries": [\(mapEntryJSON(hash: Self.sha256(map)))],
          "unavailable": null,
          "services": {"PACK": "/trip-pack/manifest.json"}
        }
        """.utf8)
    }

    private func mapEntryJSON(hash: String) -> String {
        """
        {
          "id": "\(hash)",
          "title": "\(Self.title)",
          "source": "https://example.com/basemap.pmtiles",
          "attribution": "© OpenStreetMap contributors",
          "license": "ODbL-1.0",
          "bytes": \(map.count),
          "sha256": "\(hash)",
          "bounds": [-106.55, 39.13, -106.14, 39.4]
        }
        """
    }

    private static func makeMapArchive() -> Data {
        // One MVT v2 tile holding an empty "earth" layer.
        let tile = Data([0x1a, 0x09, 0x78, 0x02, 0x0a, 0x05] + Array("earth".utf8))
        // Directory: one entry, tile 0, run length 1, tile length, offset 0 (stored plus one).
        let directory = Data([1, 0, 1, UInt8(tile.count), 1])
        let metadata = Data(#"{"vector_layers":[{"id":"earth","fields":{}}]}"#.utf8)
        // Padding makes the file span several 64 KiB download chunks, so a transfer can stop part-way.
        let tileSection = tile + Data(repeating: 0, count: 320 * 1024)

        var archive = Data("PMTiles".utf8)
        archive.append(3)
        func append<T: FixedWidthInteger>(_ value: T) {
            withUnsafeBytes(of: value.littleEndian) { archive.append(contentsOf: $0) }
        }
        let headerSize = 127
        let metadataOffset = headerSize + directory.count
        let tileOffset = metadataOffset + metadata.count
        for value in [headerSize, directory.count, metadataOffset, metadata.count, 0, 0, tileOffset, tileSection.count, 1, 1, 1] {
            append(UInt64(value))
        }
        // Clustered, no internal compression, no tile compression, MVT, zoom 0 to 0.
        archive.append(contentsOf: [1, 1, 1, 1, 0, 0] as [UInt8])
        for value in [-1_065_500_000, 391_300_000, -1_061_400_000, 394_000_000] as [Int32] {
            append(value)
        }
        archive.append(0)
        append(Int32(-1_063_450_000))
        append(Int32(392_650_000))
        return archive + directory + metadata + tileSection
    }

    private static func makeSearchDatabase() throws -> Data {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-ui-fixture-\(UUID().uuidString).sqlite", isDirectory: false)
        defer { try? FileManager.default.removeItem(at: url) }

        var handle: OpaquePointer?
        guard sqlite3_open(url.path, &handle) == SQLITE_OK else {
            sqlite3_close(handle)
            throw FixtureError.database("could not create \(url.path)")
        }
        let sql = """
        PRAGMA user_version = 1;
        CREATE TABLE places (
          id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL,
          longitude REAL NOT NULL, latitude REAL NOT NULL
        );
        CREATE VIRTUAL TABLE place_search USING fts5(name, category, content='places', content_rowid='id', prefix='2 3');
        CREATE VIRTUAL TABLE place_bounds USING rtree(id, west, east, south, north);
        INSERT INTO places(name, category, longitude, latitude) VALUES
          ('Leadville', 'town', -106.2925, 39.2508),
          ('Leadville Campground', 'camp site', -106.4000, 39.2100),
          ('Turquoise Lake', 'water', -106.3700, 39.2700),
          ('Twin Lakes', 'water', -106.3817, 39.0825);
        INSERT INTO place_search(place_search) VALUES ('rebuild');
        INSERT INTO place_bounds SELECT id, longitude, longitude, latitude, latitude FROM places;
        """
        let status = sqlite3_exec(handle, sql, nil, nil, nil)
        let message = String(cString: sqlite3_errmsg(handle))
        sqlite3_close(handle)
        guard status == SQLITE_OK else { throw FixtureError.database(message) }
        return try Data(contentsOf: url)
    }
}

enum FixtureError: Error {
    case database(String)
    case socket(String)
}
