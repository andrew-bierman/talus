import Foundation
#if canImport(FoundationXML)
import FoundationXML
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
    public var points: [GPXTrackPoint]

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
        self.points = points
    }

    /// Total great-circle Haversine distance across consecutive track points in meters.
    public var distanceMeters: Double {
        guard points.count >= 2 else { return 0.0 }
        var sum = 0.0
        for index in 1..<points.count {
            sum += GeoMath.distanceMeters(
                from: points[index - 1].coordinate,
                to: points[index].coordinate
            )
        }
        return sum
    }

    /// Cumulative positive elevation gain in meters across consecutive points carrying elevation.
    public var ascentMeters: Double {
        var gain = 0.0
        var previousElevation: Double?
        for point in points {
            guard let elevation = point.elevationMeters else { continue }
            if let prev = previousElevation, elevation > prev {
                gain += (elevation - prev)
            }
            previousElevation = elevation
        }
        return gain
    }

    /// Cumulative elevation loss in meters across consecutive points carrying elevation.
    public var descentMeters: Double {
        var loss = 0.0
        var previousElevation: Double?
        for point in points {
            guard let elevation = point.elevationMeters else { continue }
            if let prev = previousElevation, prev > elevation {
                loss += (prev - elevation)
            }
            previousElevation = elevation
        }
        return loss
    }

    /// Elapsed duration in seconds between the track's start and end (or latest sample timestamp).
    public var durationSeconds: TimeInterval {
        let finish = endedAt ?? points.compactMap(\.timestamp).last ?? startedAt
        return max(0.0, finish.timeIntervalSince(startedAt))
    }

    /// Tight WGS84 bounding box enclosing every recorded point, or `nil` when empty.
    public var bounds: BoundingBox? {
        guard let first = points.first else { return nil }
        var west = first.longitude
        var east = first.longitude
        var south = first.latitude
        var north = first.latitude
        for point in points.dropFirst() {
            west = min(west, point.longitude)
            east = max(east, point.longitude)
            south = min(south, point.latitude)
            north = max(north, point.latitude)
        }
        return try? BoundingBox(west: west, south: south, east: east, north: north)
    }
}

/// Spec-compliant GPX 1.1 (`http://www.topografix.com/GPX/1/1`) serializer and XXE-safe parser.
public struct GPXDocument: Sendable, Equatable {
    public static let gpxNamespace = "http://www.topografix.com/GPX/1/1"
    public static let creatorName = "Talus Field Maps"

    public var waypoints: [FieldWaypoint]
    public var tracks: [GPXTrack]

    public init(waypoints: [FieldWaypoint] = [], tracks: [GPXTrack] = []) {
        self.waypoints = waypoints
        self.tracks = tracks
    }

    /// Serializes waypoints (`<wpt>`) and tracks (`<trk><trkseg><trkpt>`) as UTF-8 GPX 1.1 XML with zero external URLs.
    public func serializeXMLString() -> String {
        // Formatters are costly to create, and every recorded fix rewrites the whole track.
        let timeFormatter = Self.makeTimeFormatter()
        var lines: [String] = [
            #"<?xml version="1.0" encoding="UTF-8"?>"#,
            #"<gpx version="1.1" creator="\#(Self.escapeXML(Self.creatorName))" xmlns="\#(Self.gpxNamespace)">"#,
        ]

        for wpt in waypoints {
            let lat = String(format: "%.6f", wpt.latitude)
            let lon = String(format: "%.6f", wpt.longitude)
            lines.append(#"  <wpt lat="\#(lat)" lon="\#(lon)">"#)
            if let ele = wpt.elevationMeters {
                lines.append(String(format: "    <ele>%.2f</ele>", ele))
            }
            lines.append("    <time>\(timeFormatter.string(from: wpt.createdAt))</time>")
            lines.append("    <name>\(Self.escapeXML(wpt.name))</name>")
            if !wpt.notes.isEmpty {
                lines.append("    <desc>\(Self.escapeXML(wpt.notes))</desc>")
            }
            lines.append("    <type>\(Self.escapeXML(wpt.category.rawValue))</type>")
            lines.append("  </wpt>")
        }

        for track in tracks {
            lines.append("  <trk>")
            lines.append("    <name>\(Self.escapeXML(track.name))</name>")
            lines.append("    <trkseg>")
            for point in track.points {
                let lat = String(format: "%.6f", point.latitude)
                let lon = String(format: "%.6f", point.longitude)
                lines.append(#"      <trkpt lat="\#(lat)" lon="\#(lon)">"#)
                if let ele = point.elevationMeters {
                    lines.append(String(format: "        <ele>%.2f</ele>", ele))
                }
                if let time = point.timestamp {
                    lines.append("        <time>\(timeFormatter.string(from: time))</time>")
                }
                lines.append("      </trkpt>")
            }
            lines.append("    </trkseg>")
            lines.append("  </trk>")
        }

        lines.append("</gpx>")
        return lines.joined(separator: "\n") + "\n"
    }

    public func serializeXMLData() -> Data {
        Data(serializeXMLString().utf8)
    }

    /// Parses a GPX 1.1 XML document with external entity resolution disabled.
    public static func parse(from data: Data, defaultTrackID: String? = nil) throws -> GPXDocument {
        guard !data.isEmpty else {
            throw NavigationStoreError.invalidGPXDocument("empty GPX payload")
        }
        let delegate = GPXXMLParserDelegate(defaultTrackID: defaultTrackID)
        let parser = XMLParser(data: data)
        parser.shouldProcessNamespaces = false
        parser.shouldReportNamespacePrefixes = false
        parser.shouldResolveExternalEntities = false
        parser.delegate = delegate

        let succeeded = parser.parse()
        if let explicitError = delegate.validationError {
            throw explicitError
        }
        guard succeeded, delegate.didSeeGPXRoot else {
            let reason = parser.parserError?.localizedDescription ?? "missing <gpx> root element"
            throw NavigationStoreError.invalidGPXDocument(reason)
        }
        return GPXDocument(waypoints: delegate.waypoints, tracks: delegate.tracks)
    }

    public static func escapeXML(_ raw: String) -> String {
        var escaped = ""
        escaped.reserveCapacity(raw.count)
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
        return escaped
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

/// Concurrency-safe GPX 1.1 track recorder and local `.gpx` file manager using atomic `.pending` + `fsync` + `rename`.
public actor GPXTrackStore {
    public let directoryURL: URL
    private var currentTrack: GPXTrack?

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

    /// Starts a new GPX 1.1 recording session and checkpoints an initial `.gpx` file atomically on disk.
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
        try writeTrackAtomically(track)
        currentTrack = track
        return track
    }

    /// Appends a GPS fix to the active track and checkpoints the complete GPX 1.1 XML atomically on disk.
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
        track.points.append(point)
        // Keep the fix even if this checkpoint fails; the next one rewrites every point.
        currentTrack = track
        try writeTrackAtomically(track)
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
        currentTrack = nil
        return track
    }

    /// Lists all persisted `.gpx` tracks in `directoryURL`, ordered newest-first.
    public func listTracks() throws -> [GPXTrack] {
        guard FileManager.default.fileExists(atPath: directoryURL.path) else {
            return []
        }
        let urls = try FileManager.default.contentsOfDirectory(
            at: directoryURL,
            includingPropertiesForKeys: [.isRegularFileKey, .contentModificationDateKey],
            options: [.skipsHiddenFiles]
        )
        var loaded: [GPXTrack] = []
        for url in urls where url.pathExtension.lowercased() == "gpx" {
            let trackID = url.deletingPathExtension().lastPathComponent
            if let currentTrack, currentTrack.id == trackID {
                loaded.append(currentTrack)
                continue
            }
            guard let data = try? Data(contentsOf: url),
                  let doc = try? GPXDocument.parse(from: data, defaultTrackID: trackID),
                  var firstTrack = doc.tracks.first
            else {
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
                    points: firstTrack.points
                )) ?? firstTrack
            }
            loaded.append(firstTrack)
        }
        loaded.sort { lhs, rhs in
            if lhs.startedAt != rhs.startedAt {
                return lhs.startedAt > rhs.startedAt
            }
            return lhs.id < rhs.id
        }
        return loaded
    }

    /// Parses and atomically imports external GPX 1.1 tracks (and returns any parsed waypoints as well).
    @discardableResult
    public func importGPX(data: Data) throws -> GPXDocument {
        let parsed = try GPXDocument.parse(from: data)
        var persistedTracks: [GPXTrack] = []
        for var track in parsed.tracks {
            if track.endedAt == nil {
                track.endedAt = track.points.compactMap(\.timestamp).last ?? track.startedAt
            }
            try writeTrackAtomically(track)
            persistedTracks.append(track)
        }
        return GPXDocument(waypoints: parsed.waypoints, tracks: persistedTracks)
    }

    /// Deletes a stored `.gpx` track file (refusing to delete a currently active recording).
    public func removeTrack(id: String) throws {
        let cleanID = Self.sanitizedIdentifier(id)
        if currentTrack?.id == cleanID {
            throw NavigationStoreError.recordingAlreadyActive
        }
        let targetURL = trackFileURL(id: cleanID)
        guard FileManager.default.fileExists(atPath: targetURL.path) else {
            throw NavigationStoreError.trackNotFound(cleanID)
        }
        try FileManager.default.removeItem(at: targetURL)
        try PackDownloader.syncDirectory(at: directoryURL)
    }

    private func writeTrackAtomically(_ track: GPXTrack) throws {
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        let targetURL = trackFileURL(id: track.id)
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

private final class GPXXMLParserDelegate: NSObject, XMLParserDelegate {
    private enum ActiveContext {
        case none
        case waypoint
        case track
        case trackPoint
    }

    let defaultTrackID: String?
    var didSeeGPXRoot = false
    var validationError: NavigationStoreError?
    var waypoints: [FieldWaypoint] = []
    var tracks: [GPXTrack] = []

    private var contextStack: [ActiveContext] = []
    private var currentText = ""
    private let fractionalTimeFormatter = GPXDocument.makeTimeFormatter(fractionalSeconds: true)
    private let timeFormatter = GPXDocument.makeTimeFormatter()

    private var wptLat: Double?
    private var wptLon: Double?
    private var wptName = ""
    private var wptDesc = ""
    private var wptType = ""
    private var wptEle: Double?
    private var wptTime: Date?

    private var trkName = ""
    private var trkPoints: [GPXTrackPoint] = []

    private var ptLat: Double?
    private var ptLon: Double?
    private var ptEle: Double?
    private var ptTime: Date?

    init(defaultTrackID: String?) {
        self.defaultTrackID = defaultTrackID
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
        currentText = ""

        switch tag {
        case "gpx":
            didSeeGPXRoot = true
        case "wpt":
            guard let latStr = attributeDict["lat"], let lat = Double(latStr),
                  let lonStr = attributeDict["lon"], let lon = Double(lonStr)
            else {
                validationError = .invalidGPXDocument("<wpt> missing numeric lat/lon attributes")
                parser.abortParsing()
                return
            }
            wptLat = lat
            wptLon = lon
            wptName = ""
            wptDesc = ""
            wptType = ""
            wptEle = nil
            wptTime = nil
            contextStack.append(.waypoint)
        case "trk":
            trkName = ""
            trkPoints = []
            contextStack.append(.track)
        case "trkpt":
            guard let latStr = attributeDict["lat"], let lat = Double(latStr),
                  let lonStr = attributeDict["lon"], let lon = Double(lonStr)
            else {
                validationError = .invalidGPXDocument("<trkpt> missing numeric lat/lon attributes")
                parser.abortParsing()
                return
            }
            ptLat = lat
            ptLon = lon
            ptEle = nil
            ptTime = nil
            contextStack.append(.trackPoint)
        default:
            break
        }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
        currentText.append(string)
    }

    func parser(_ parser: XMLParser, foundCDATA CDATABlock: Data) {
        currentText.append(String(decoding: CDATABlock, as: UTF8.self))
    }

    private func parseTime(_ text: String) -> Date? {
        fractionalTimeFormatter.date(from: text) ?? timeFormatter.date(from: text)
    }

    func parser(
        _ parser: XMLParser,
        didEndElement elementName: String,
        namespaceURI: String?,
        qualifiedName qName: String?
    ) {
        guard validationError == nil else { return }
        let tag = Self.localTagName(elementName)
        let text = currentText.trimmingCharacters(in: .whitespacesAndNewlines)
        let currentContext = contextStack.last ?? .none

        switch (currentContext, tag) {
        case (.waypoint, "name"):
            wptName = text
        case (.waypoint, "desc"), (.waypoint, "cmt"):
            if wptDesc.isEmpty {
                wptDesc = text
            }
        case (.waypoint, "type"):
            wptType = text
        case (.waypoint, "ele"):
            if let value = Double(text), value.isFinite {
                wptEle = value
            }
        case (.waypoint, "time"):
            wptTime = parseTime(text)
        case (.waypoint, "wpt"):
            _ = contextStack.popLast()
            guard let lat = wptLat, let lon = wptLon else { return }
            let resolvedName = wptName.isEmpty ? String(format: "Waypoint %.4f, %.4f", lat, lon) : wptName
            do {
                let waypoint = try FieldWaypoint(
                    name: resolvedName,
                    category: WaypointCategory.inferred(from: wptType),
                    notes: wptDesc,
                    latitude: lat,
                    longitude: lon,
                    elevationMeters: wptEle,
                    createdAt: wptTime ?? Date(timeIntervalSince1970: 0)
                )
                waypoints.append(waypoint)
            } catch let navError as NavigationStoreError {
                validationError = navError
                parser.abortParsing()
            } catch {
                validationError = .invalidGPXDocument(error.localizedDescription)
                parser.abortParsing()
            }

        case (.track, "name"):
            trkName = text
        case (.trackPoint, "ele"):
            if let value = Double(text), value.isFinite {
                ptEle = value
            }
        case (.trackPoint, "time"):
            ptTime = parseTime(text)
        case (.trackPoint, "trkpt"):
            _ = contextStack.popLast()
            guard let lat = ptLat, let lon = ptLon else { return }
            do {
                let point = try GPXTrackPoint(
                    latitude: lat,
                    longitude: lon,
                    elevationMeters: ptEle,
                    timestamp: ptTime
                )
                trkPoints.append(point)
            } catch let navError as NavigationStoreError {
                validationError = navError
                parser.abortParsing()
            } catch {
                validationError = .invalidGPXDocument(error.localizedDescription)
                parser.abortParsing()
            }

        case (.track, "trk"):
            _ = contextStack.popLast()
            let resolvedName = trkName.isEmpty ? "Field Track \(tracks.count + 1)" : trkName
            let timestamps = trkPoints.compactMap(\.timestamp)
            let startedAt = timestamps.first ?? Date(timeIntervalSince1970: 0)
            let endedAt = timestamps.last
            let resolvedID: String
            if tracks.isEmpty, let defaultTrackID, !defaultTrackID.isEmpty {
                resolvedID = defaultTrackID
            } else {
                resolvedID = UUID().uuidString.lowercased()
            }
            if let track = try? GPXTrack(
                id: resolvedID,
                name: resolvedName,
                startedAt: startedAt,
                endedAt: endedAt,
                points: trkPoints
            ) {
                tracks.append(track)
            }
        default:
            break
        }
        currentText = ""
    }

    private static func localTagName(_ elementName: String) -> String {
        if let colonIndex = elementName.lastIndex(of: ":") {
            return String(elementName[elementName.index(after: colonIndex)...]).lowercased()
        }
        return elementName.lowercased()
    }
}
