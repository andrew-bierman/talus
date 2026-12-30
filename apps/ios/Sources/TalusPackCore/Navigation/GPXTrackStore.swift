import Foundation
#if canImport(FoundationXML)
import FoundationXML
#endif
#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#elseif canImport(Musl)
import Musl
#endif

/// Single GPS sample recorded inside a GPX 1.1 `<trkpt>` element.
public struct GPXTrackPoint: Sendable, Equatable, Hashable, Codable {
    public let latitude: Double
    public let longitude: Double
    public let elevationMeters: Double?
    public let timestamp: Date?

    public init(
        latitude: Double,
        longitude: Double,
        elevationMeters: Double? = nil,
        timestamp: Date? = Date()
    ) throws {
        let coord = GeoCoordinate(latitude: latitude, longitude: longitude, elevationMeters: elevationMeters)
        guard coord.isValid else {
            throw NavigationStoreError.invalidCoordinate(latitude: latitude, longitude: longitude)
        }
        self.latitude = latitude
        self.longitude = longitude
        self.elevationMeters = elevationMeters
        self.timestamp = timestamp
    }

    public var coordinate: GeoCoordinate {
        GeoCoordinate(latitude: latitude, longitude: longitude, elevationMeters: elevationMeters)
    }
}

/// Recorded or imported GPX 1.1 `<trk>` polyline with computed distance, elevation gain/loss, and bounds.
public struct GPXTrack: Sendable, Equatable, Hashable, Codable, Identifiable {
    public let id: String
    public var name: String
    public let startedAt: Date
    public var endedAt: Date?
    public private(set) var points: [GPXTrackPoint]
    /// Where in `points` each segment after the first begins. Nothing is drawn or measured across such a gap.
    private var segmentStarts: [Int] = []
    /// Total great-circle Haversine distance along every segment in meters.
    public private(set) var distanceMeters = 0.0
    /// Cumulative positive elevation gain in meters across consecutive points carrying elevation.
    public private(set) var ascentMeters = 0.0
    /// Cumulative elevation loss in meters across consecutive points carrying elevation.
    public private(set) var descentMeters = 0.0
    private var lastElevationMeters: Double?
    private var lastPointTimestamp: Date?
    private var minLatitude = Double.infinity
    private var maxLatitude = -Double.infinity
    private var minLongitude = Double.infinity
    private var maxLongitude = -Double.infinity

    private enum CodingKeys: String, CodingKey {
        case id, name, startedAt, endedAt, points, segmentStarts
        case distanceMeters, ascentMeters, descentMeters, lastElevationMeters
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        startedAt = try container.decode(Date.self, forKey: .startedAt)
        endedAt = try container.decodeIfPresent(Date.self, forKey: .endedAt)
        points = try container.decode([GPXTrackPoint].self, forKey: .points)
        segmentStarts = try container.decodeIfPresent([Int].self, forKey: .segmentStarts) ?? []
        distanceMeters = try container.decodeIfPresent(Double.self, forKey: .distanceMeters) ?? 0.0
        ascentMeters = try container.decodeIfPresent(Double.self, forKey: .ascentMeters) ?? 0.0
        descentMeters = try container.decodeIfPresent(Double.self, forKey: .descentMeters) ?? 0.0
        lastElevationMeters = try container.decodeIfPresent(Double.self, forKey: .lastElevationMeters)
        for (index, point) in points.enumerated() {
            if let timestamp = point.timestamp {
                lastPointTimestamp = timestamp
            }
            if index == 0 {
                minLatitude = point.latitude
                maxLatitude = point.latitude
                minLongitude = point.longitude
                maxLongitude = point.longitude
            } else {
                if point.latitude < minLatitude { minLatitude = point.latitude }
                if point.latitude > maxLatitude { maxLatitude = point.latitude }
                if point.longitude < minLongitude { minLongitude = point.longitude }
                if point.longitude > maxLongitude { maxLongitude = point.longitude }
            }
        }
    }

    public init(
        id: String = UUID().uuidString.lowercased(),
        name: String,
        startedAt: Date = Date(),
        endedAt: Date? = nil,
        points: [GPXTrackPoint] = []
    ) throws {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw NavigationStoreError.emptyName
        }
        self.id = id
        self.name = trimmed
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.points = []
        self.points.reserveCapacity(points.count)
        for point in points { append(point) }
    }

    init(id: String, name: String, startedAt: Date, endedAt: Date?, segments: [[GPXTrackPoint]]) throws {
        try self.init(id: id, name: name, startedAt: startedAt, endedAt: endedAt)
        for segment in segments {
            for (offset, point) in segment.enumerated() { append(point, startsSegment: offset == 0) }
        }
    }

    public var segments: [ArraySlice<GPXTrackPoint>] {
        let edges = [0] + segmentStarts + [points.count]
        return zip(edges, edges.dropFirst()).map { points[$0..<$1] }
    }

    /// The same track cut off after its first `count` points.
    func prefix(_ count: Int) -> GPXTrack {
        guard count < points.count else { return self }
        let kept = segments.map { Array($0.prefix(max(count - $0.startIndex, 0))) }
        return (try? GPXTrack(id: id, name: name, startedAt: startedAt, endedAt: endedAt, segments: kept)) ?? self
    }

    /// Adds a point and its share of the totals, so that a long recording costs no more per point than a short one.
    mutating func append(_ point: GPXTrackPoint, startsSegment: Bool = false) {
        if startsSegment, !points.isEmpty {
            segmentStarts.append(points.count)
            lastElevationMeters = nil
        } else if let last = points.last {
            distanceMeters += GeoMath.distanceMeters(from: last.coordinate, to: point.coordinate)
        }
        if let elevation = point.elevationMeters {
            let climb = elevation - (lastElevationMeters ?? elevation)
            ascentMeters += max(climb, 0)
            descentMeters += max(-climb, 0)
            lastElevationMeters = elevation
        }
        if let timestamp = point.timestamp {
            lastPointTimestamp = timestamp
        }
        if points.isEmpty {
            minLatitude = point.latitude
            maxLatitude = point.latitude
            minLongitude = point.longitude
            maxLongitude = point.longitude
        } else {
            if point.latitude < minLatitude { minLatitude = point.latitude }
            if point.latitude > maxLatitude { maxLatitude = point.latitude }
            if point.longitude < minLongitude { minLongitude = point.longitude }
            if point.longitude > maxLongitude { maxLongitude = point.longitude }
        }
        points.append(point)
    }

    /// Elapsed duration in seconds between the track's start and end (or latest sample timestamp).
    public var durationSeconds: TimeInterval {
        let finish = endedAt ?? lastPointTimestamp ?? startedAt
        return max(0.0, finish.timeIntervalSince(startedAt))
    }

    /// Tight WGS84 bounding box enclosing every recorded point, or `nil` when empty.
    public var bounds: BoundingBox? {
        guard !points.isEmpty else { return nil }
        return try? BoundingBox(west: minLongitude, south: minLatitude, east: maxLongitude, north: maxLatitude)
    }

    /// Computes elevation-profile bins, moving-time telemetry, and peak grade without bridging segment breaks.
    public func analytics(binCount: Int = 24) -> GPXTrackAnalyticsSummary {
        GPXTrackAnalytics.analyze(self, binCount: binCount)
    }

    /// Returns a Douglas-Peucker simplified copy of every track segment while preserving segment boundaries.
    public func simplified(toleranceMeters: Double) throws -> GPXTrack {
        try GPXTrackAnalytics.simplify(self, toleranceMeters: toleranceMeters)
    }
}

/// Spec-compliant GPX 1.1 (`http://www.topografix.com/GPX/1/1`) serializer and XXE-safe parser.
public struct GPXDocument: Sendable, Equatable {
    public static let gpxNamespace = "http://www.topografix.com/GPX/1/1"
    public static let creatorName = "Talus Field Maps"

    public var waypoints: [FieldWaypoint]
    public var tracks: [GPXTrack]
    /// Planned lines (`<rte>`). Talus only reads them; an import saves each as a track.
    public var routes: [GPXTrack]

    public init(
        waypoints: [FieldWaypoint] = [],
        tracks: [GPXTrack] = [],
        routes: [GPXTrack] = []
    ) {
        self.waypoints = waypoints
        self.tracks = tracks
        self.routes = routes
    }

    private static let doctypeUTF8 = Data("<!DOCTYPE".utf8)
    private static let doctypeWideNeedles: [Data] = [
        String.Encoding.utf16LittleEndian,
        .utf16BigEndian,
        .utf32LittleEndian,
        .utf32BigEndian,
    ].compactMap { "<!DOCTYPE".data(using: $0) }

    /// Serializes waypoints (`<wpt>`) and tracks (`<trk><trkseg><trkpt>`) as UTF-8 GPX 1.1 XML with zero external URLs.
    public func serializeXMLString() -> String {
        let totalPoints = tracks.reduce(0) { $0 + $1.points.count }
        var xml = ""
        xml.reserveCapacity(256 + waypoints.count * 220 + tracks.count * 128 + totalPoints * 136)
        var fallbackFormatter: ISO8601DateFormatter?
        func appendTimestamp(_ date: Date) {
            Self.appendUTCISO8601(date, to: &xml) {
                if let existing = fallbackFormatter { return existing }
                let created = Self.makeTimeFormatter()
                fallbackFormatter = created
                return created
            }
        }

        xml.append("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n")
        xml.append("<gpx version=\"1.1\" creator=\"")
        Self.appendEscapedXML(Self.creatorName, to: &xml)
        xml.append("\" xmlns=\"")
        xml.append(Self.gpxNamespace)
        xml.append("\">\n")

        for wpt in waypoints {
            xml.append("  <wpt lat=\"")
            Self.appendFixed(wpt.latitude, decimals: 6, to: &xml)
            xml.append("\" lon=\"")
            Self.appendFixed(wpt.longitude, decimals: 6, to: &xml)
            xml.append("\">\n")
            if let ele = wpt.elevationMeters {
                xml.append("    <ele>")
                Self.appendFixed(ele, decimals: 2, to: &xml)
                xml.append("</ele>\n")
            }
            xml.append("    <time>")
            appendTimestamp(wpt.createdAt)
            xml.append("</time>\n")
            xml.append("    <name>")
            Self.appendEscapedXML(wpt.name, to: &xml)
            xml.append("</name>\n")
            if !wpt.notes.isEmpty {
                xml.append("    <desc>")
                Self.appendEscapedXML(wpt.notes, to: &xml)
                xml.append("</desc>\n")
            }
            xml.append("    <type>")
            Self.appendEscapedXML(wpt.category.rawValue, to: &xml)
            xml.append("</type>\n")
            xml.append("  </wpt>\n")
        }

        for track in tracks {
            xml.append("  <trk>\n    <name>")
            Self.appendEscapedXML(track.name, to: &xml)
            xml.append("</name>\n")
            for segment in track.segments {
                xml.append("    <trkseg>\n")
                for point in segment {
                    xml.append("      <trkpt lat=\"")
                    Self.appendFixed(point.latitude, decimals: 6, to: &xml)
                    xml.append("\" lon=\"")
                    Self.appendFixed(point.longitude, decimals: 6, to: &xml)
                    xml.append("\">\n")
                    if let ele = point.elevationMeters {
                        xml.append("        <ele>")
                        Self.appendFixed(ele, decimals: 2, to: &xml)
                        xml.append("</ele>\n")
                    }
                    if let time = point.timestamp {
                        xml.append("        <time>")
                        appendTimestamp(time)
                        xml.append("</time>\n")
                    }
                    xml.append("      </trkpt>\n")
                }
                xml.append("    </trkseg>\n")
            }
            xml.append("  </trk>\n")
        }

        xml.append("</gpx>\n")
        return xml
    }

    public func serializeXMLData() -> Data {
        Data(serializeXMLString().utf8)
    }

    /// Parses a GPX 1.1 XML document. Refuses a DOCTYPE, whose entities can read other files or grow without limit, and
    /// more than `limits` allows. A track or route without a name takes the file's, or `unnamed`.
    static func parse(
        from data: Data,
        defaultTrackID: String? = nil,
        unnamed: String? = nil,
        limits: GPXLimits = GPXLimits()
    ) throws -> GPXDocument {
        guard !data.isEmpty else {
            throw NavigationStoreError.invalidGPXDocument("empty GPX payload")
        }
        // `XMLParser` does not report a DOCTYPE on every platform. Where it starts depends on what it is parsed with, so
        // the word is refused anywhere, also in text, where XML wants "<" escaped.
        guard data.range(of: Self.doctypeUTF8) == nil else {
            throw NavigationStoreError.invalidGPXDocument("it has a DOCTYPE")
        }
        // UTF-16 and UTF-32 encodings of ASCII "<!DOCTYPE" always include NUL bytes; skip those scans on normal UTF-8.
        if data.contains(0) {
            guard Self.doctypeWideNeedles.allSatisfy({ data.range(of: $0) == nil }) else {
                throw NavigationStoreError.invalidGPXDocument("it has a DOCTYPE")
            }
        }
        let delegate = GPXXMLParserDelegate(defaultTrackID: defaultTrackID, unnamed: unnamed, limits: limits)
        let parser = XMLParser(data: data)
        parser.shouldProcessNamespaces = false
        parser.shouldReportNamespacePrefixes = false
        parser.shouldResolveExternalEntities = false
        parser.delegate = delegate

        let succeeded = parser.parse()
        if let explicitError = delegate.validationError {
            throw explicitError
        }
        guard succeeded, delegate.didCloseRoot else {
            let reason = parser.parserError?.localizedDescription ?? "the file ends early"
            throw NavigationStoreError.invalidGPXDocument(reason)
        }
        return GPXDocument(
            waypoints: delegate.waypoints,
            tracks: delegate.tracks,
            routes: delegate.routes
        )
    }

    public static func escapeXML(_ raw: String) -> String {
        var escaped = ""
        escaped.reserveCapacity(raw.count)
        appendEscapedXML(raw, to: &escaped)
        return escaped
    }

    private static func appendEscapedXML(_ raw: String, to escaped: inout String) {
        // Scalars, not characters: "&" plus a combining mark is one `Character` that would slip through unescaped.
        for scalar in raw.unicodeScalars {
            switch scalar {
            case "&":
                escaped.append("&amp;")
            case "<":
                escaped.append("&lt;")
            case ">":
                escaped.append("&gt;")
            case "\"":
                escaped.append("&quot;")
            case "'":
                escaped.append("&apos;")
            case "\t", "\n", "\r", "\u{20}"..."\u{D7FF}", "\u{E000}"..."\u{FFFD}", "\u{10000}"..."\u{10FFFF}":
                escaped.unicodeScalars.append(scalar)
            default:
                // XML 1.0 cannot represent other control characters, even escaped; one would make the file unreadable.
                break
            }
        }
    }

    private static func appendUnsignedInt(_ value: UInt64, to out: inout String) {
        if value < 10 {
            out.unicodeScalars.append(UnicodeScalar(48 + UInt32(value))!)
            return
        }
        var divisor: UInt64 = 1
        while value / divisor >= 10 {
            divisor *= 10
        }
        while divisor > 0 {
            let digit = UInt32((value / divisor) % 10)
            out.unicodeScalars.append(UnicodeScalar(48 + digit)!)
            divisor /= 10
        }
    }

    private static func appendTwoDigits(_ value: Int64, to out: inout String) {
        out.unicodeScalars.append(UnicodeScalar(48 + UInt32((value / 10) % 10))!)
        out.unicodeScalars.append(UnicodeScalar(48 + UInt32(value % 10))!)
    }

    private static func appendFourDigits(_ value: Int64, to out: inout String) {
        out.unicodeScalars.append(UnicodeScalar(48 + UInt32((value / 1000) % 10))!)
        out.unicodeScalars.append(UnicodeScalar(48 + UInt32((value / 100) % 10))!)
        out.unicodeScalars.append(UnicodeScalar(48 + UInt32((value / 10) % 10))!)
        out.unicodeScalars.append(UnicodeScalar(48 + UInt32(value % 10))!)
    }

    private static func appendFixed(_ value: Double, decimals: Int, to out: inout String) {
        guard value.isFinite, abs(value) < 1e11 else {
            out.append(String(format: "%.\(decimals)f", value))
            return
        }
        let scale: Double = decimals == 6 ? 1_000_000.0 : 100.0
        let intScale: UInt64 = decimals == 6 ? 1_000_000 : 100
        let scaled = Int64((value * scale).rounded(.toNearestOrEven))
        if scaled < 0 {
            out.append("-")
        }
        let absScaled = UInt64(scaled < 0 ? -scaled : scaled)
        appendUnsignedInt(absScaled / intScale, to: &out)
        out.append(".")
        let frac = absScaled % intScale
        if decimals == 6 {
            var divisor: UInt64 = 100_000
            while divisor >= 1 {
                out.unicodeScalars.append(UnicodeScalar(48 + UInt32((frac / divisor) % 10))!)
                divisor /= 10
            }
        } else {
            out.unicodeScalars.append(UnicodeScalar(48 + UInt32((frac / 10) % 10))!)
            out.unicodeScalars.append(UnicodeScalar(48 + UInt32(frac % 10))!)
        }
    }

    static func appendUTCISO8601(
        _ date: Date,
        to out: inout String,
        fallback: () -> ISO8601DateFormatter
    ) {
        let rawSeconds = date.timeIntervalSince1970
        // Fast path covers 1970-01-01T00:00:00Z through 9999-12-31T23:59:59Z without Foundation formatter locks.
        guard rawSeconds.isFinite, rawSeconds >= 0, rawSeconds < 253_402_300_800 else {
            out.append(fallback().string(from: date))
            return
        }
        let totalSeconds = Int64(rawSeconds)
        let days = totalSeconds / 86_400
        let rem = totalSeconds % 86_400
        let hour = rem / 3_600
        let minute = (rem % 3_600) / 60
        let second = rem % 60

        // Howard Hinnant civil-from-days algorithm (days since 1970-01-01).
        let zShift = days + 719_468
        let era = zShift / 146_097
        let doe = zShift - era * 146_097
        let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365
        let y = yoe + era * 400
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let day = doy - (153 * mp + 2) / 5 + 1
        let month = mp < 10 ? mp + 3 : mp - 9
        let year = y + (month <= 2 ? 1 : 0)

        appendFourDigits(year, to: &out)
        out.append("-")
        appendTwoDigits(month, to: &out)
        out.append("-")
        appendTwoDigits(day, to: &out)
        out.append("T")
        appendTwoDigits(hour, to: &out)
        out.append(":")
        appendTwoDigits(minute, to: &out)
        out.append(":")
        appendTwoDigits(second, to: &out)
        out.append("Z")
    }

    static func parseFastUTCISO8601(_ text: String) -> Date? {
        let bytes = Array(text.utf8)
        // Minimum UTC form: YYYY-MM-DDTHH:MM:SSZ (20 ASCII bytes).
        guard bytes.count >= 20,
              bytes[4] == 0x2D, bytes[7] == 0x2D,
              (bytes[10] == 0x54 || bytes[10] == 0x74),
              bytes[13] == 0x3A, bytes[16] == 0x3A,
              (bytes[bytes.count - 1] == 0x5A || bytes[bytes.count - 1] == 0x7A)
        else {
            return nil
        }

        func digit(_ index: Int) -> Int? {
            let b = bytes[index]
            guard b >= 0x30, b <= 0x39 else { return nil }
            return Int(b - 0x30)
        }
        guard let y0 = digit(0), let y1 = digit(1), let y2 = digit(2), let y3 = digit(3),
              let m0 = digit(5), let m1 = digit(6),
              let d0 = digit(8), let d1 = digit(9),
              let h0 = digit(11), let h1 = digit(12),
              let mi0 = digit(14), let mi1 = digit(15),
              let s0 = digit(17), let s1 = digit(18)
        else {
            return nil
        }
        let year = y0 * 1_000 + y1 * 100 + y2 * 10 + y3
        let month = m0 * 10 + m1
        let day = d0 * 10 + d1
        let hour = h0 * 10 + h1
        let minute = mi0 * 10 + mi1
        let second = s0 * 10 + s1
        guard month >= 1, month <= 12, hour <= 23, minute <= 59, second <= 59 else {
            return nil
        }
        let isLeap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
        let maxDay: Int
        switch month {
        case 1, 3, 5, 7, 8, 10, 12: maxDay = 31
        case 4, 6, 9, 11: maxDay = 30
        case 2: maxDay = isLeap ? 29 : 28
        default: return nil
        }
        guard day >= 1, day <= maxDay else { return nil }

        var fractional = 0.0
        if bytes.count > 20 {
            guard bytes[19] == 0x2E, bytes.count > 21 else { return nil }
            var fracValue: UInt64 = 0
            var fracDivisor: UInt64 = 1
            for index in 20..<(bytes.count - 1) {
                guard let d = digit(index) else { return nil }
                if fracDivisor < 1_000_000_000 {
                    fracValue = fracValue * 10 + UInt64(d)
                    fracDivisor *= 10
                }
            }
            fractional = Double(fracValue) / Double(fracDivisor)
        }

        // Howard Hinnant days-from-civil algorithm (days since 1970-01-01).
        let y = Int64(month <= 2 ? year - 1 : year)
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let mp = Int64(month > 2 ? month - 3 : month + 9)
        let doy = (153 * mp + 2) / 5 + Int64(day) - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        let days = era * 146_097 + doe - 719_468
        let wholeSeconds = days * 86_400 + Int64(hour * 3_600 + minute * 60 + second)
        return Date(timeIntervalSince1970: Double(wholeSeconds) + fractional)
    }

    static func makeTimeFormatter(fractionalSeconds: Bool = false) -> ISO8601DateFormatter {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = fractionalSeconds
            ? [.withInternetDateTime, .withFractionalSeconds]
            : [.withInternetDateTime]
        return formatter
    }
}

private struct GPXFileIdentity: Equatable, Sendable {
    let dev: UInt64
    let ino: UInt64
    let size: Int64
    let mtimeSec: Int64
    let mtimeNsec: Int64
    let ctimeSec: Int64
    let ctimeNsec: Int64

    static func read(atPath path: String) -> GPXFileIdentity? {
        let fd = open(path, O_RDONLY)
        guard fd >= 0 else { return nil }
        defer { _ = close(fd) }
        var st = stat()
        guard fstat(fd, &st) == 0 else { return nil }
        #if canImport(Darwin)
        let mSec = Int64(truncatingIfNeeded: st.st_mtimespec.tv_sec)
        let mNsec = Int64(truncatingIfNeeded: st.st_mtimespec.tv_nsec)
        let cSec = Int64(truncatingIfNeeded: st.st_ctimespec.tv_sec)
        let cNsec = Int64(truncatingIfNeeded: st.st_ctimespec.tv_nsec)
        #else
        let mSec = Int64(truncatingIfNeeded: st.st_mtim.tv_sec)
        let mNsec = Int64(truncatingIfNeeded: st.st_mtim.tv_nsec)
        let cSec = Int64(truncatingIfNeeded: st.st_ctim.tv_sec)
        let cNsec = Int64(truncatingIfNeeded: st.st_ctim.tv_nsec)
        #endif
        return GPXFileIdentity(
            dev: UInt64(truncatingIfNeeded: st.st_dev),
            ino: UInt64(truncatingIfNeeded: st.st_ino),
            size: Int64(truncatingIfNeeded: st.st_size),
            mtimeSec: mSec,
            mtimeNsec: mNsec,
            ctimeSec: cSec,
            ctimeNsec: cNsec
        )
    }
}

/// Concurrency-safe GPX 1.1 track recorder and local `.gpx` file manager. The live recording is a `RecordingJournal`;
/// its `.gpx` file is written once, atomically (`.pending` + `fsync` + `rename`), when the recording ends.
public actor GPXTrackStore {
    public let directoryURL: URL
    private var currentTrack: GPXTrack?
    private var journal: RecordingJournal?
    private var lastRecovered: GPXTrack?
    private var parsedTrackCache: [String: (identity: GPXFileIdentity, track: GPXTrack)] = [:]
    private static let maxCachedTracks = 256

    /// Minimum horizontal displacement in meters between consecutive recorded fixes unless `force == true`.
    public static let minimumSampleDisplacementMeters: Double = 2.0

    public init(directoryURL: URL) {
        self.directoryURL = directoryURL.standardizedFileURL
    }

    public func activeRecording() -> GPXTrack? {
        currentTrack
    }

    public func trackFileURL(id: String) -> URL {
        let cleanID = Self.sanitizedIdentifier(id)
        return directoryURL.appendingPathComponent("\(cleanID).gpx", isDirectory: false)
    }

    /// The track that `listTracks` last saved from an interrupted recording. Each is returned once.
    public func takeRecoveredTrack() -> GPXTrack? {
        defer { lastRecovered = nil }
        return lastRecovered
    }

    /// Starts a new GPX 1.1 recording session. It records in memory even when the device refuses the journal.
    @discardableResult
    public func startRecording(
        id: String = UUID().uuidString.lowercased(),
        name: String,
        startedAt: Date = Date()
    ) throws -> GPXTrack {
        guard currentTrack == nil else {
            throw NavigationStoreError.recordingAlreadyActive
        }
        let cleanID = Self.sanitizedIdentifier(id)
        let track = try GPXTrack(id: cleanID, name: name, startedAt: startedAt, endedAt: nil, points: [])
        journal = RecordingJournal(directoryURL: directoryURL, track: track)
        currentTrack = track
        scheduleSync(of: cleanID)
        return track
    }

    /// Syncs a recording that gets no fixes; one that does also syncs as they arrive.
    private func scheduleSync(of id: String) {
        Task { [weak self] in
            while true {
                try? await Task.sleep(for: RecordingJournal.syncInterval)
                guard await self?.syncJournal(of: id) == true else { return }
            }
        }
    }

    private func syncJournal(of id: String) -> Bool {
        guard currentTrack?.id == id else { return false }
        // Whatever is pending: a line younger than the interval would otherwise wait for the tick after this one.
        journal?.syncIfDue(after: .zero)
        return true
    }

    /// Appends a GPS fix to the active track and its journal. A fix the device refuses stays in the recording and is
    /// written with the next one.
    @discardableResult
    public func appendPoint(_ point: GPXTrackPoint, force: Bool = false) throws -> GPXTrack {
        guard var track = currentTrack else {
            throw NavigationStoreError.noActiveRecording
        }
        if !force, let last = track.points.last {
            let delta = GeoMath.distanceMeters(from: last.coordinate, to: point.coordinate)
            if delta < Self.minimumSampleDisplacementMeters {
                return track
            }
        }
        track.append(point)
        currentTrack = track
        try journal?.append(point)
        return track
    }

    /// Finalizes the active GPX 1.1 recording, atomically syncs the finished `.gpx` file, and clears the active session.
    @discardableResult
    public func finishRecording(endedAt: Date = Date()) throws -> GPXTrack {
        guard var track = currentTrack else {
            throw NavigationStoreError.noActiveRecording
        }
        track.endedAt = endedAt
        try writeTrackAtomically(track)
        journal?.delete()
        journal = nil
        currentTrack = nil
        return track
    }

    /// Lists all persisted `.gpx` tracks in `directoryURL`, ordered newest-first, and the recording in progress.
    /// First saves what an interrupted recording left behind.
    public func listTracks() throws -> [GPXTrack] {
        guard FileManager.default.fileExists(atPath: directoryURL.path) else {
            return [currentTrack].compactMap { $0 }
        }
        var loaded = try recoverRecordings() + [currentTrack].compactMap { $0 }
        let listedIDs = Set(loaded.map(\.id))
        let urls = try FileManager.default.contentsOfDirectory(
            at: directoryURL,
            includingPropertiesForKeys: [.isRegularFileKey, .contentModificationDateKey],
            options: [.skipsHiddenFiles]
        )
        var presentPaths: Set<String> = []
        presentPaths.reserveCapacity(urls.count)
        for url in urls where url.pathExtension.lowercased() == "gpx" {
            let cacheKey = url.path
            presentPaths.insert(cacheKey)
            let trackID = url.deletingPathExtension().lastPathComponent
            if listedIDs.contains(trackID) { continue }
            let beforeIdentity = GPXFileIdentity.read(atPath: cacheKey)
            if let beforeIdentity,
               let cached = parsedTrackCache[cacheKey],
               cached.identity == beforeIdentity
            {
                loaded.append(cached.track)
                continue
            }
            guard let data = try? Data(contentsOf: url),
                  let doc = try? GPXDocument.parse(from: data, defaultTrackID: trackID),
                  var firstTrack = doc.tracks.first
            else {
                parsedTrackCache.removeValue(forKey: cacheKey)
                continue
            }
            if firstTrack.endedAt == nil {
                // No sample carries a time, so the parsed start is the 1970 placeholder; date the track by its file.
                let modDate = (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate)
                    ?? firstTrack.startedAt
                firstTrack = (try? GPXTrack(
                    id: firstTrack.id,
                    name: firstTrack.name,
                    startedAt: modDate,
                    endedAt: modDate,
                    segments: firstTrack.segments.map(Array.init)
                )) ?? firstTrack
            }
            if let beforeIdentity,
               GPXFileIdentity.read(atPath: cacheKey) == beforeIdentity
            {
                if parsedTrackCache.count >= Self.maxCachedTracks, parsedTrackCache[cacheKey] == nil {
                    parsedTrackCache.removeAll(keepingCapacity: true)
                }
                parsedTrackCache[cacheKey] = (beforeIdentity, firstTrack)
            }
            loaded.append(firstTrack)
        }
        if parsedTrackCache.count > presentPaths.count {
            parsedTrackCache = parsedTrackCache.filter { presentPaths.contains($0.key) }
        }
        loaded.sort { lhs, rhs in
            if lhs.startedAt != rhs.startedAt {
                return lhs.startedAt > rhs.startedAt
            }
            return lhs.id < rhs.id
        }
        return loaded
    }

    /// Turns the journals of interrupted recordings into tracks. A journal goes only once its track is on disk.
    private func recoverRecordings() throws -> [GPXTrack] {
        var recovered: [GPXTrack] = []
        for (id, url) in try RecordingJournal.files(in: directoryURL) where id != currentTrack?.id {
            // A `.gpx` is written atomically, so this one is whole and the journal outlived its recording.
            if (try? trackFileURL(id: id).resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true {
                try? FileManager.default.removeItem(at: url)
                continue
            }
            guard let recording = try? RecordingJournal.read(from: url) else { continue }
            if !recording.points.isEmpty {
                guard let track = try? GPXTrack(
                    id: id,
                    name: recording.name,
                    startedAt: recording.startedAt,
                    endedAt: recording.stoppedAt,
                    points: recording.points
                ) else { continue }
                recovered.append(track)
                guard (try? writeTrackAtomically(track)) != nil else { continue }
                if track.startedAt >= lastRecovered?.startedAt ?? .distantPast { lastRecovered = track }
            }
            try? FileManager.default.removeItem(at: url)
        }
        return recovered
    }

    /// Saves finished tracks, or none of them when one cannot be written.
    public func saveTracks(_ tracks: [GPXTrack]) throws {
        for (index, track) in tracks.enumerated() {
            do {
                try writeTrackAtomically(track)
            } catch {
                for saved in tracks[..<index] { try? removeTrack(id: saved.id) }
                throw error
            }
        }
    }

    /// Deletes a stored `.gpx` track file (refusing to delete a currently active recording).
    public func removeTrack(id: String) throws {
        let cleanID = Self.sanitizedIdentifier(id)
        if currentTrack?.id == cleanID {
            throw NavigationStoreError.recordingAlreadyActive
        }
        // A recovered track whose `.gpx` could not be written yet has only its journal.
        let trackURL = trackFileURL(id: cleanID)
        let files = [trackURL, RecordingJournal.fileURL(id: cleanID, in: directoryURL)]
            .filter { FileManager.default.fileExists(atPath: $0.path) }
        guard !files.isEmpty else {
            throw NavigationStoreError.trackNotFound(cleanID)
        }
        parsedTrackCache.removeValue(forKey: trackURL.path)
        for file in files { try FileManager.default.removeItem(at: file) }
        try PackDownloader.syncDirectory(at: directoryURL)
    }

    private func writeTrackAtomically(_ track: GPXTrack) throws {
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        let targetURL = trackFileURL(id: track.id)
        parsedTrackCache.removeValue(forKey: targetURL.path)
        let document = GPXDocument(waypoints: [], tracks: [track])
        try PackDownloader.writeSyncedFileAtomically(
            data: document.serializeXMLData(),
            pendingName: ".\(track.id).gpx.pending",
            targetURL: targetURL,
            in: directoryURL
        )
    }

    private static func sanitizedIdentifier(_ raw: String) -> String {
        let filtered = raw.unicodeScalars.filter { scalar in
            CharacterSet.alphanumerics.contains(scalar) || scalar == "-" || scalar == "_"
        }
        let clean = String(String.UnicodeScalarView(filtered))
        return clean.isEmpty ? UUID().uuidString.lowercased() : clean
    }
}

/// How much of a file is read before it is refused, so that a file made to do harm cannot fill the memory.
struct GPXLimits: Sendable {
    var points = Int.max
    var paths = Int.max
    var waypoints = Int.max
}

private final class GPXXMLParserDelegate: NSObject, XMLParserDelegate {
    /// What is read inside each element. Anything else, such as a name inside `<extensions>`, is skipped.
    private static let readChildren: [String: Set<String>] = [
        "gpx": ["name", "metadata", "wpt", "trk", "rte"],
        "metadata": ["name"],
        "trk": ["name", "trkseg"],
        "trkseg": ["trkpt"],
        "rte": ["name", "rtept"],
        "trkpt": ["ele", "time"],
        "rtept": ["ele", "time"],
        "wpt": ["ele", "time", "name", "desc", "cmt", "type"],
    ]

    let defaultTrackID: String?
    let unnamed: String?
    let limits: GPXLimits
    private var pathCount = 0
    /// Some platforms call a file that ends early a success.
    var didCloseRoot = false
    var validationError: NavigationStoreError?
    private static let maxTextLength = 4_096
    private var fileName = ""
    var waypoints: [FieldWaypoint] = []
    var tracks: [GPXTrack] = []
    var routes: [GPXTrack] = []

    private var open: [String] = []
    private var ignoredDepth = 0
    private var currentText = ""
    private lazy var fractionalTimeFormatter = GPXDocument.makeTimeFormatter(fractionalSeconds: true)
    private lazy var timeFormatter = GPXDocument.makeTimeFormatter()

    private var pathName = ""
    private var segments: [[GPXTrackPoint]] = []
    private var pointCount = 0

    private var latitude = 0.0
    private var longitude = 0.0
    private var elevation: Double?
    private var time: Date?
    private var waypointName = ""
    private var waypointNotes = ""
    private var waypointType = ""

    init(defaultTrackID: String?, unnamed: String?, limits: GPXLimits) {
        self.defaultTrackID = defaultTrackID
        self.unnamed = unnamed
        self.limits = limits
    }

    func parser(
        _ parser: XMLParser,
        didStartElement elementName: String,
        namespaceURI: String?,
        qualifiedName qName: String?,
        attributes attributeDict: [String: String] = [:]
    ) {
        guard validationError == nil else { return }
        let tag = Self.localTagName(elementName)
        if let parent = open.last {
            guard ignoredDepth == 0, Self.readChildren[parent]?.contains(tag) == true else {
                ignoredDepth += 1
                return
            }
        } else {
            guard tag == "gpx" else { return fail(.invalidGPXDocument("missing <gpx> root element"), parser) }
        }
        open.append(tag)
        currentText = ""

        switch tag {
        case "trk", "rte":
            pathCount += 1
            guard pathCount <= limits.paths else { return fail(.tooMany("tracks and routes", limit: limits.paths), parser) }
            pathName = ""
            segments = tag == "rte" ? [[]] : []
        case "trkseg":
            if segments.last?.isEmpty != true { segments.append([]) }
        case "wpt", "trkpt", "rtept":
            guard let lat = attributeDict["lat"].flatMap(Double.init), let lon = attributeDict["lon"].flatMap(Double.init)
            else {
                return fail(.invalidGPXDocument("<\(tag)> missing numeric lat/lon attributes"), parser)
            }
            latitude = lat
            longitude = lon
            elevation = nil
            time = nil
            waypointName = ""
            waypointNotes = ""
            waypointType = ""
        default:
            break
        }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
        addText(string)
    }

    func parser(_ parser: XMLParser, foundCDATA CDATABlock: Data) {
        addText(String(decoding: CDATABlock, as: UTF8.self))
    }

    private func addText(_ text: String) {
        let room = Self.maxTextLength - currentText.utf8.count
        guard ignoredDepth == 0, room > 0 else { return }
        currentText.unicodeScalars.append(contentsOf: text.unicodeScalars.prefix(room))
    }

    /// An entity in an encoding that the check for a DOCTYPE does not know.
    func parser(_ parser: XMLParser, foundInternalEntityDeclarationWithName name: String, value: String?) {
        fail(.invalidGPXDocument("it declares an entity"), parser)
    }

    func parser(
        _ parser: XMLParser,
        foundExternalEntityDeclarationWithName name: String,
        publicID: String?,
        systemID: String?
    ) {
        fail(.invalidGPXDocument("it declares an entity"), parser)
    }

    func parser(
        _ parser: XMLParser,
        didEndElement elementName: String,
        namespaceURI: String?,
        qualifiedName qName: String?
    ) {
        guard validationError == nil else { return }
        guard ignoredDepth == 0 else {
            ignoredDepth -= 1
            return
        }
        guard let tag = open.popLast() else { return }
        didCloseRoot = open.isEmpty
        let text = currentText.trimmingCharacters(in: .whitespacesAndNewlines)
        currentText = ""

        do {
            switch (tag, open.last) {
            case ("name", "wpt"):
                waypointName = text
            case ("name", "trk"), ("name", "rte"):
                pathName = text
            case ("name", _):
                fileName = text
            case ("desc", _), ("cmt", _):
                if waypointNotes.isEmpty { waypointNotes = text }
            case ("type", _):
                waypointType = text
            case ("ele", _):
                elevation = Double(text).flatMap { $0.isFinite ? $0 : nil }
            case ("time", _):
                if let parsed = GPXDocument.parseFastUTCISO8601(text) {
                    time = parsed
                } else if text.utf8.contains(0x2E) {
                    time = fractionalTimeFormatter.date(from: text) ?? timeFormatter.date(from: text)
                } else {
                    time = timeFormatter.date(from: text)
                }
            case ("trkpt", _), ("rtept", _):
                pointCount += 1
                guard pointCount <= limits.points else { return fail(.tooMany("points", limit: limits.points), parser) }
                segments[segments.count - 1].append(try GPXTrackPoint(
                    latitude: latitude, longitude: longitude, elevationMeters: elevation, timestamp: time
                ))
            case ("wpt", _):
                guard waypoints.count < limits.waypoints else {
                    return fail(.tooMany("waypoints", limit: limits.waypoints), parser)
                }
                waypoints.append(try finishedWaypoint())
            case ("trk", _):
                tracks.append(try finishedPath(
                    fallbackName: "Field Track \(tracks.count + 1)", id: tracks.isEmpty ? defaultTrackID : nil
                ))
            case ("rte", _):
                routes.append(try finishedPath(fallbackName: "Route \(routes.count + 1)", id: nil))
            default:
                break
            }
        } catch {
            fail(error as? NavigationStoreError ?? .invalidGPXDocument(error.localizedDescription), parser)
        }
    }

    private func fail(_ error: NavigationStoreError, _ parser: XMLParser) {
        validationError = error
        parser.abortParsing()
    }

    private func finishedWaypoint() throws -> FieldWaypoint {
        try FieldWaypoint(
            name: waypointName.isEmpty ? String(format: "Waypoint %.4f, %.4f", latitude, longitude) : waypointName,
            category: WaypointCategory.inferred(from: waypointType),
            notes: waypointNotes,
            latitude: latitude,
            longitude: longitude,
            elevationMeters: elevation,
            createdAt: time ?? Date()
        )
    }

    private func finishedPath(fallbackName: String, id: String?) throws -> GPXTrack {
        let segments = segments.filter { !$0.isEmpty }
        let timestamps = segments.joined().lazy.compactMap(\.timestamp)
        return try GPXTrack(
            id: id.flatMap { $0.isEmpty ? nil : $0 } ?? UUID().uuidString.lowercased(),
            name: [pathName, fileName, unnamed ?? ""].first { !$0.isEmpty } ?? fallbackName,
            startedAt: timestamps.first ?? Date(timeIntervalSince1970: 0),
            endedAt: segments.last?.last { $0.timestamp != nil }?.timestamp,
            segments: segments
        )
    }

    private static func localTagName(_ elementName: String) -> String {
        if let colonIndex = elementName.lastIndex(of: ":") {
            return String(elementName[elementName.index(after: colonIndex)...]).lowercased()
        }
        return elementName.lowercased()
    }
}
