import Foundation
#if canImport(SQLite3)
import SQLite3
#elseif canImport(CSQLite)
import CSQLite
#endif

/// Named geographic feature returned from `search.sqlite` (`places` + `place_search` FTS5 + `place_bounds` R-Tree).
public struct Place: Sendable, Equatable, Hashable, Codable, Identifiable {
    public let name: String
    public let category: String
    public let longitude: Double
    public let latitude: Double

    public init(name: String, category: String, longitude: Double, latitude: Double) {
        self.name = name
        self.category = category
        self.longitude = longitude
        self.latitude = latitude
    }

    public var id: String {
        "\(name)|\(category)|\(longitude)|\(latitude)"
    }
}

public enum PlaceSearchError: Error, LocalizedError, Sendable, Equatable {
    case invalidQuery
    case databaseOpenFailed(String)
    case unsupportedUserVersion(Int32)
    case queryFailed(String)

    public var errorDescription: String? {
        switch self {
        case .invalidQuery:
            return "Search needs 1–12 words and at most 256 bytes."
        case .databaseOpenFailed(let detail):
            return "Could not open offline place index: \(detail)."
        case .unsupportedUserVersion(let version):
            return "Unsupported search.sqlite user_version \(version) (expected 1)."
        case .queryFailed(let detail):
            return "Offline place search failed: \(detail)."
        }
    }
}

/// Read-only SQLite FTS5 + R-Tree place reader matching `internal/places/places.go` in Talus.
public struct PlaceSearchIndex: Sendable {
    public let databaseURL: URL

    public static let expectedUserVersion: Int32 = 1
    public static let maxResults = 20
    public static let maxQueryUTF8Bytes = 256
    public static let maxQueryWords = 12

    public init(databaseURL: URL) throws {
        let standardized = databaseURL.standardizedFileURL
        guard FileManager.default.fileExists(atPath: standardized.path) else {
            throw PlaceSearchError.databaseOpenFailed("missing \(standardized.lastPathComponent)")
        }
        self.databaseURL = standardized
    }

    /// Formats a user search query into quoted FTS5 prefix tokens (`"word"*`), matching `places.Find` in Go.
    public static func makeFTS5MatchExpression(from query: String) throws -> String {
        guard query.utf8.count <= maxQueryUTF8Bytes else {
            throw PlaceSearchError.invalidQuery
        }
        let words = tokenizeWords(query)
        guard !words.isEmpty, words.count <= maxQueryWords else {
            throw PlaceSearchError.invalidQuery
        }
        return words.map { "\"\($0)\"*" }.joined(separator: " ")
    }

    public static func tokenizeWords(_ query: String) -> [String] {
        var words: [String] = []
        var current = String.UnicodeScalarView()
        for scalar in query.unicodeScalars {
            if isWordScalar(scalar) {
                current.append(scalar)
            } else if !current.isEmpty {
                words.append(String(current))
                current.removeAll(keepingCapacity: true)
            }
        }
        if !current.isEmpty {
            words.append(String(current))
        }
        return words
    }

    /// Queries `place_search` (BM25 + prefix matching) and optional `place_bounds` R-Tree filter.
    public func find(query: String, bounds: BoundingBox? = nil) throws -> [Place] {
        let matchExpression = try Self.makeFTS5MatchExpression(from: query)
        return try withReadOnlyConnection { db in
            try Self.verifyUserVersion(db)

            var sql = """
            SELECT p.name, p.category, p.longitude, p.latitude
            FROM place_search
            JOIN places p ON p.id = place_search.rowid
            WHERE place_search MATCH ?
            """
            if bounds != nil {
                sql += """
                 AND p.id IN (
                    SELECT id FROM place_bounds
                    WHERE west <= ? AND east >= ? AND south <= ? AND north >= ?
                 )
                 AND p.longitude BETWEEN ? AND ?
                 AND p.latitude BETWEEN ? AND ?
                """
            }
            sql += " ORDER BY bm25(place_search, 10.0, 1.0), p.name, p.id LIMIT \(Self.maxResults)"

            var statement: OpaquePointer?
            guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK,
                  let statement
            else {
                throw PlaceSearchError.queryFailed(Self.lastErrorMessage(db))
            }
            defer { sqlite3_finalize(statement) }

            let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
            guard sqlite3_bind_text(statement, 1, matchExpression, -1, transient) == SQLITE_OK else {
                throw PlaceSearchError.queryFailed(Self.lastErrorMessage(db))
            }

            if let bounds {
                let coords: [Double] = [
                    bounds.east, bounds.west, bounds.north, bounds.south,
                    bounds.west, bounds.east, bounds.south, bounds.north,
                ]
                for (offset, value) in coords.enumerated() {
                    let paramIndex = Int32(offset + 2)
                    guard sqlite3_bind_double(statement, paramIndex, value) == SQLITE_OK else {
                        throw PlaceSearchError.queryFailed(Self.lastErrorMessage(db))
                    }
                }
            }

            var results: [Place] = []
            while true {
                let stepCode = sqlite3_step(statement)
                if stepCode == SQLITE_ROW {
                    let name = Self.columnString(statement, index: 0)
                    let category = Self.columnString(statement, index: 1)
                    let longitude = sqlite3_column_double(statement, 2)
                    let latitude = sqlite3_column_double(statement, 3)
                    results.append(
                        Place(
                            name: name,
                            category: category,
                            longitude: longitude,
                            latitude: latitude
                        )
                    )
                } else if stepCode == SQLITE_DONE {
                    break
                } else {
                    throw PlaceSearchError.queryFailed(Self.lastErrorMessage(db))
                }
            }
            return results
        }
    }

    /// Runs `PRAGMA user_version` (`== 1`) and `PRAGMA quick_check` (`== "ok"`) in read-only mode.
    public func runQuickCheck() throws -> Bool {
        try withReadOnlyConnection { db in
            try Self.verifyUserVersion(db)
            var statement: OpaquePointer?
            guard sqlite3_prepare_v2(db, "PRAGMA quick_check;", -1, &statement, nil) == SQLITE_OK,
                  let statement
            else {
                throw PlaceSearchError.queryFailed(Self.lastErrorMessage(db))
            }
            defer { sqlite3_finalize(statement) }
            guard sqlite3_step(statement) == SQLITE_ROW else {
                return false
            }
            let status = Self.columnString(statement, index: 0)
            return status.lowercased() == "ok" && sqlite3_step(statement) == SQLITE_DONE
        }
    }

    private func withReadOnlyConnection<R>(_ body: (OpaquePointer) throws -> R) throws -> R {
        var db: OpaquePointer?
        let flags = SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX
        let rc = sqlite3_open_v2(databaseURL.path, &db, flags, nil)
        guard rc == SQLITE_OK, let db else {
            let message = db.map(Self.lastErrorMessage) ?? "sqlite3_open_v2 code \(rc)"
            if let db { sqlite3_close_v2(db) }
            throw PlaceSearchError.databaseOpenFailed(message)
        }
        defer { sqlite3_close_v2(db) }
        _ = sqlite3_exec(db, "PRAGMA query_only = ON;", nil, nil, nil)
        return try body(db)
    }

    private static func verifyUserVersion(_ db: OpaquePointer) throws {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, "PRAGMA user_version;", -1, &statement, nil) == SQLITE_OK,
              let statement
        else {
            throw PlaceSearchError.queryFailed(lastErrorMessage(db))
        }
        defer { sqlite3_finalize(statement) }
        guard sqlite3_step(statement) == SQLITE_ROW else {
            throw PlaceSearchError.queryFailed("missing PRAGMA user_version")
        }
        let version = sqlite3_column_int(statement, 0)
        guard version == expectedUserVersion else {
            throw PlaceSearchError.unsupportedUserVersion(version)
        }
    }

    private static func columnString(_ statement: OpaquePointer, index: Int32) -> String {
        guard let raw = sqlite3_column_text(statement, index) else { return "" }
        return String(cString: raw)
    }

    private static func lastErrorMessage(_ db: OpaquePointer) -> String {
        guard let raw = sqlite3_errmsg(db) else { return "unknown SQLite error" }
        return String(cString: raw)
    }

    private static func isWordScalar(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .decimalNumber, .letterNumber, .otherNumber,
             .nonspacingMark, .spacingMark, .enclosingMark:
            return true
        default:
            return false
        }
    }
}
