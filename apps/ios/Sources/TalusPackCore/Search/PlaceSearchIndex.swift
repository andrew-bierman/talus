import Foundation
#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#endif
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

private struct SearchFileIdentity: Equatable, Sendable {
    let dev: UInt64
    let ino: UInt64
    let size: Int64
    let mtimeSec: Int64
    let mtimeNsec: Int64

    static func read(atPath path: String) -> SearchFileIdentity? {
        let fd = open(path, O_RDONLY)
        guard fd >= 0 else { return nil }
        defer { _ = close(fd) }
        var st = stat()
        guard fstat(fd, &st) == 0 else { return nil }
        #if canImport(Darwin)
        let sec = Int64(truncatingIfNeeded: st.st_mtimespec.tv_sec)
        let nsec = Int64(truncatingIfNeeded: st.st_mtimespec.tv_nsec)
        #else
        let sec = Int64(truncatingIfNeeded: st.st_mtim.tv_sec)
        let nsec = Int64(truncatingIfNeeded: st.st_mtim.tv_nsec)
        #endif
        return SearchFileIdentity(
            dev: UInt64(truncatingIfNeeded: st.st_dev),
            ino: UInt64(truncatingIfNeeded: st.st_ino),
            size: Int64(truncatingIfNeeded: st.st_size),
            mtimeSec: sec,
            mtimeNsec: nsec
        )
    }
}

private final class CachedSearchHandle: @unchecked Sendable {
    let identity: SearchFileIdentity
    private let queryLock = NSLock()
    private let db: OpaquePointer
    private let unboundedStmt: OpaquePointer
    private let boundedStmt: OpaquePointer

    // The text match drives bounded queries, so filter FTS5 hits directly by
    // longitude/latitude instead of scanning every place inside place_bounds
    // (matching internal/places/places.go).
    private static let unboundedSQL = """
    SELECT p.name, p.category, p.longitude, p.latitude
    FROM place_search
    JOIN places p ON p.id = place_search.rowid
    WHERE place_search MATCH ?
    ORDER BY bm25(place_search, 10.0, 1.0), p.name, p.id LIMIT \(PlaceSearchIndex.maxResults)
    """

    private static let boundedSQL = """
    SELECT p.name, p.category, p.longitude, p.latitude
    FROM place_search
    JOIN places p ON p.id = place_search.rowid
    WHERE place_search MATCH ?
     AND p.longitude BETWEEN ? AND ?
     AND p.latitude BETWEEN ? AND ?
    ORDER BY bm25(place_search, 10.0, 1.0), p.name, p.id LIMIT \(PlaceSearchIndex.maxResults)
    """

    init(path: String, identity: SearchFileIdentity) throws {
        var openedDB: OpaquePointer?
        let flags = SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX
        let rc = sqlite3_open_v2(path, &openedDB, flags, nil)
        guard rc == SQLITE_OK, let openedDB else {
            let message = openedDB.map(PlaceSearchIndex.lastErrorMessage) ?? "sqlite3_open_v2 code \(rc)"
            if let openedDB { sqlite3_close_v2(openedDB) }
            throw PlaceSearchError.databaseOpenFailed(message)
        }

        _ = sqlite3_exec(openedDB, "PRAGMA query_only = ON; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -4096;", nil, nil, nil)

        do {
            try PlaceSearchIndex.verifyUserVersion(openedDB)
        } catch {
            sqlite3_close_v2(openedDB)
            throw error
        }

        var unbounded: OpaquePointer?
        guard sqlite3_prepare_v2(openedDB, Self.unboundedSQL, -1, &unbounded, nil) == SQLITE_OK,
              let unbounded
        else {
            let message = PlaceSearchIndex.lastErrorMessage(openedDB)
            sqlite3_close_v2(openedDB)
            throw PlaceSearchError.queryFailed(message)
        }

        var bounded: OpaquePointer?
        guard sqlite3_prepare_v2(openedDB, Self.boundedSQL, -1, &bounded, nil) == SQLITE_OK,
              let bounded
        else {
            let message = PlaceSearchIndex.lastErrorMessage(openedDB)
            sqlite3_finalize(unbounded)
            sqlite3_close_v2(openedDB)
            throw PlaceSearchError.queryFailed(message)
        }

        self.identity = identity
        self.db = openedDB
        self.unboundedStmt = unbounded
        self.boundedStmt = bounded
    }

    deinit {
        sqlite3_finalize(unboundedStmt)
        sqlite3_finalize(boundedStmt)
        sqlite3_close_v2(db)
    }

    func find(matchExpression: String, bounds: BoundingBox?) throws -> [Place] {
        queryLock.lock()
        let statement = bounds == nil ? unboundedStmt : boundedStmt
        defer {
            sqlite3_reset(statement)
            sqlite3_clear_bindings(statement)
            queryLock.unlock()
        }

        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        guard sqlite3_bind_text(statement, 1, matchExpression, -1, transient) == SQLITE_OK else {
            throw PlaceSearchError.queryFailed(PlaceSearchIndex.lastErrorMessage(db))
        }

        if let bounds {
            guard sqlite3_bind_double(statement, 2, bounds.west) == SQLITE_OK,
                  sqlite3_bind_double(statement, 3, bounds.east) == SQLITE_OK,
                  sqlite3_bind_double(statement, 4, bounds.south) == SQLITE_OK,
                  sqlite3_bind_double(statement, 5, bounds.north) == SQLITE_OK
            else {
                throw PlaceSearchError.queryFailed(PlaceSearchIndex.lastErrorMessage(db))
            }
        }

        var results: [Place] = []
        results.reserveCapacity(PlaceSearchIndex.maxResults)
        while true {
            let stepCode = sqlite3_step(statement)
            if stepCode == SQLITE_ROW {
                let name = PlaceSearchIndex.columnString(statement, index: 0)
                let category = PlaceSearchIndex.columnString(statement, index: 1)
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
                throw PlaceSearchError.queryFailed(PlaceSearchIndex.lastErrorMessage(db))
            }
        }
        return results
    }
}

/// Bounded LRU pool of read-only SQLite handles + prepared FTS5 statements
/// validated against POSIX `stat` file identity so repeated searches reuse
/// warm connections without ever reading stale data after an index swap.
private final class SearchHandleCache: @unchecked Sendable {
    static let shared = SearchHandleCache()
    static let maxEntries = 8

    private struct Entry {
        let handle: CachedSearchHandle
        var lastUsed: UInt64
    }

    private let lock = NSLock()
    private var tick: UInt64 = 0
    private var entries: [String: Entry] = [:]

    func acquire(path: String) throws -> CachedSearchHandle {
        guard let before = SearchFileIdentity.read(atPath: path) else {
            invalidate(path: path)
            throw PlaceSearchError.databaseOpenFailed("missing \(URL(fileURLWithPath: path).lastPathComponent)")
        }

        var dropped: CachedSearchHandle?
        lock.lock()
        if var existing = entries[path] {
            if existing.handle.identity == before {
                tick &+= 1
                existing.lastUsed = tick
                entries[path] = existing
                let handle = existing.handle
                lock.unlock()
                return handle
            }
            dropped = entries.removeValue(forKey: path)?.handle
        }
        lock.unlock()
        _ = dropped

        let opened = try CachedSearchHandle(path: path, identity: before)
        let after = SearchFileIdentity.read(atPath: path)
        guard after == before else {
            // File changed mid-open: return for this single query without caching.
            return opened
        }

        var postDrop: [CachedSearchHandle] = []
        lock.lock()
        if var raced = entries[path], raced.handle.identity == before {
            tick &+= 1
            raced.lastUsed = tick
            entries[path] = raced
            let handle = raced.handle
            postDrop.append(opened)
            lock.unlock()
            postDrop.removeAll()
            return handle
        }
        if let prev = entries.removeValue(forKey: path) {
            postDrop.append(prev.handle)
        }
        tick &+= 1
        entries[path] = Entry(handle: opened, lastUsed: tick)

        while entries.count > Self.maxEntries {
            var victimKey: String?
            var victimTick = UInt64.max
            for (key, entry) in entries where key != path {
                if entry.lastUsed < victimTick {
                    victimTick = entry.lastUsed
                    victimKey = key
                }
            }
            guard let keyToDrop = victimKey else { break }
            if let removed = entries.removeValue(forKey: keyToDrop) {
                postDrop.append(removed.handle)
            }
        }
        lock.unlock()
        postDrop.removeAll()
        return opened
    }

    func invalidate(path: String) {
        var dropped: CachedSearchHandle?
        lock.lock()
        dropped = entries.removeValue(forKey: path)?.handle
        lock.unlock()
        _ = dropped
    }

    func reset() {
        var dropped: [CachedSearchHandle] = []
        lock.lock()
        dropped = entries.values.map(\.handle)
        entries.removeAll()
        lock.unlock()
        dropped.removeAll()
    }

    var count: Int {
        lock.lock()
        defer { lock.unlock() }
        return entries.count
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
        let utf8 = query.utf8
        guard utf8.count <= maxQueryUTF8Bytes else {
            throw PlaceSearchError.invalidQuery
        }

        var isASCII = true
        for byte in utf8 where byte >= 0x80 {
            isASCII = false
            break
        }

        if isASCII {
            var out: [UInt8] = []
            out.reserveCapacity(utf8.count + maxQueryWords * 4)
            var wordCount = 0
            var inWord = false
            for byte in utf8 {
                if isASCIIWordByte(byte) {
                    if !inWord {
                        wordCount += 1
                        if wordCount > maxQueryWords {
                            throw PlaceSearchError.invalidQuery
                        }
                        if wordCount > 1 {
                            out.append(UInt8(ascii: " "))
                        }
                        out.append(UInt8(ascii: "\""))
                        inWord = true
                    }
                    out.append(byte)
                } else if inWord {
                    out.append(UInt8(ascii: "\""))
                    out.append(UInt8(ascii: "*"))
                    inWord = false
                }
            }
            if inWord {
                out.append(UInt8(ascii: "\""))
                out.append(UInt8(ascii: "*"))
            }
            guard wordCount > 0 else {
                throw PlaceSearchError.invalidQuery
            }
            return String(decoding: out, as: UTF8.self)
        }

        var out = ""
        out.reserveCapacity(utf8.count + maxQueryWords * 4)
        var wordCount = 0
        var inWord = false
        for scalar in query.unicodeScalars {
            if isWordScalar(scalar) {
                if !inWord {
                    wordCount += 1
                    if wordCount > maxQueryWords {
                        throw PlaceSearchError.invalidQuery
                    }
                    if wordCount > 1 {
                        out.append(" ")
                    }
                    out.append("\"")
                    inWord = true
                }
                out.unicodeScalars.append(scalar)
            } else if inWord {
                out.append("\"*")
                inWord = false
            }
        }
        if inWord {
            out.append("\"*")
        }
        guard wordCount > 0 else {
            throw PlaceSearchError.invalidQuery
        }
        return out
    }

    public static func tokenizeWords(_ query: String) -> [String] {
        let utf8 = query.utf8
        var isASCII = true
        for byte in utf8 where byte >= 0x80 {
            isASCII = false
            break
        }
        if isASCII {
            var words: [String] = []
            var tokenStart: String.UTF8View.Index?
            var index = utf8.startIndex
            while index < utf8.endIndex {
                if isASCIIWordByte(utf8[index]) {
                    if tokenStart == nil {
                        tokenStart = index
                    }
                } else if let start = tokenStart {
                    words.append(String(query[start..<index]))
                    tokenStart = nil
                }
                index = utf8.index(after: index)
            }
            if let start = tokenStart {
                words.append(String(query[start..<utf8.endIndex]))
            }
            return words
        }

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

    /// Queries `place_search` (BM25 + prefix matching) with optional WGS84 bounding-box filtering.
    public func find(query: String, bounds: BoundingBox? = nil) throws -> [Place] {
        let matchExpression = try Self.makeFTS5MatchExpression(from: query)
        let handle = try SearchHandleCache.shared.acquire(path: databaseURL.path)
        return try handle.find(matchExpression: matchExpression, bounds: bounds)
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

    static func resetHandleCache() {
        SearchHandleCache.shared.reset()
    }

    static var cachedHandleCount: Int {
        SearchHandleCache.shared.count
    }

    static var maxCachedHandles: Int {
        SearchHandleCache.maxEntries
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

    fileprivate static func verifyUserVersion(_ db: OpaquePointer) throws {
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

    fileprivate static func columnString(_ statement: OpaquePointer, index: Int32) -> String {
        guard let raw = sqlite3_column_text(statement, index) else { return "" }
        let byteCount = Int(sqlite3_column_bytes(statement, index))
        guard byteCount > 0 else { return "" }
        return String(decoding: UnsafeBufferPointer(start: raw, count: byteCount), as: UTF8.self)
    }

    fileprivate static func lastErrorMessage(_ db: OpaquePointer) -> String {
        guard let raw = sqlite3_errmsg(db) else { return "unknown SQLite error" }
        return String(cString: raw)
    }

    private static func isASCIIWordByte(_ byte: UInt8) -> Bool {
        (byte >= UInt8(ascii: "a") && byte <= UInt8(ascii: "z"))
            || (byte >= UInt8(ascii: "A") && byte <= UInt8(ascii: "Z"))
            || (byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9"))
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
