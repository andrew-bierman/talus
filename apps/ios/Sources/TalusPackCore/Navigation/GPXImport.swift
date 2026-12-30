import Foundation

/// What a GPX file holds, for the person to check. Nothing is saved until `save`.
public struct GPXImport: Sendable {
    public static let maxBytes = 64 * 1_024 * 1_024
    /// More points than this make the map stall.
    public static let maxPoints = 250_000
    /// More pins than this make the map stall.
    public static let maxWaypoints = 5_000
    public static let maxTracks = 500

    /// Every track and route, each of which becomes a track of its own.
    public let tracks: [GPXTrack]
    public let waypoints: [FieldWaypoint]

    /// Reads a file another app hands over. Every refusal says why. `takenNames` are the saved tracks' names.
    public init(contentsOf fileURL: URL, takenNames: Set<String> = []) throws {
        let data: Data
        do {
            let handle = try FileHandle(forReadingFrom: fileURL)
            defer { try? handle.close() }
            data = try handle.read(upToCount: Self.maxBytes + 1) ?? Data()
        } catch {
            throw GPXImportError.unreadable
        }
        try self.init(data: data, fileName: fileURL.lastPathComponent, takenNames: takenNames)
    }

    init(data: Data, fileName: String, takenNames: Set<String>) throws {
        guard !data.isEmpty else { throw GPXImportError.empty }
        guard data.count <= Self.maxBytes else { throw GPXImportError.tooLarge }
        let stem = fileName.lowercased().hasSuffix(".gpx") ? String(fileName.dropLast(4)) : fileName
        let document: GPXDocument
        do {
            document = try GPXDocument.parse(
                from: data,
                unnamed: stem,
                limits: GPXLimits(points: Self.maxPoints, paths: Self.maxTracks, waypoints: Self.maxWaypoints)
            )
        } catch let error as NavigationStoreError {
            if case .tooMany = error { throw error }
            throw GPXImportError.damaged
        }
        let lines = (document.tracks + document.routes).filter { !$0.points.isEmpty }
        guard !lines.isEmpty || !document.waypoints.isEmpty else { throw GPXImportError.nothingInside }
        var taken = takenNames
        tracks = lines.map { line in
            var track = line
            track.name = Self.unusedName(Self.singleLine(line.name), taken: taken)
            track.endedAt = track.endedAt ?? track.startedAt
            taken.insert(track.name)
            return track
        }
        waypoints = document.waypoints
    }

    /// What the file holds, such as "2 tracks and 1 waypoint".
    public var summary: String {
        switch (tracks.count, waypoints.count) {
        case (0, 0):
            return ""
        case (let t, 0):
            return "\(t) track\(t == 1 ? "" : "s")"
        case (0, let w):
            return "\(w) waypoint\(w == 1 ? "" : "s")"
        case (let t, let w):
            return "\(t) track\(t == 1 ? "" : "s") and \(w) waypoint\(w == 1 ? "" : "s")"
        }
    }

    /// Saves everything or, when any part fails, nothing.
    public func save(tracks trackStore: GPXTrackStore, waypoints waypointStore: FieldWaypointStore) async throws {
        try await trackStore.saveTracks(tracks)
        guard !waypoints.isEmpty else { return }
        do {
            try await waypointStore.addWaypoints(waypoints)
        } catch {
            for track in tracks { try? await trackStore.removeTrack(id: track.id) }
            throw error
        }
    }

    private static func singleLine(_ name: String) -> String {
        let utf8 = name.utf8
        if !utf8.isEmpty {
            var isClean = true
            var prevSpace = false
            var index = utf8.startIndex
            let lastIndex = utf8.index(before: utf8.endIndex)
            while index < utf8.endIndex {
                let byte = utf8[index]
                if byte >= 0x80 || byte < 0x20 || byte == 0x7F {
                    isClean = false
                    break
                }
                if byte == 0x20 {
                    if index == utf8.startIndex || index == lastIndex || prevSpace {
                        isClean = false
                        break
                    }
                    prevSpace = true
                } else {
                    prevSpace = false
                }
                index = utf8.index(after: index)
            }
            if isClean { return name }
        }
        return name.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private static func unusedName(_ name: String, taken: Set<String>) -> String {
        guard taken.contains(name) else { return name }
        var number = 2
        while taken.contains("\(name) (\(number))") { number += 1 }
        return "\(name) (\(number))"
    }
}

public enum GPXImportError: Error, LocalizedError, Equatable {
    case unreadable
    case empty
    case tooLarge
    case damaged
    case nothingInside

    public var errorDescription: String? {
        switch self {
        case .unreadable: "The file could not be opened."
        case .empty: "That file is empty."
        case .tooLarge: "This file is larger than \(GPXImport.maxBytes / 1_024 / 1_024) MB."
        case .damaged: "This file is damaged or is not a GPX file."
        case .nothingInside: "This GPX file has no tracks, routes or waypoints."
        }
    }
}
