import Foundation

/// What a journal left behind by a killed app holds.
struct JournaledRecording {
    let name: String
    let startedAt: Date
    let stoppedAt: Date
    let points: [GPXTrackPoint]
}

/// The live recording on disk: a header, then one JSON line per point, in the same format as on Android.
///
/// Every line reaches the system at once, so killing the app loses nothing. Syncing is slow, so it waits for
/// `syncIfDue`; owners call that at least every `syncInterval`, which is the most a power cut can lose.
final class RecordingJournal {
    static let syncInterval: Duration = .seconds(30)
    private static let filePrefix = ".recording-"
    private static let fileSuffix = ".jsonl"

    private struct Line: Codable {
        var name: String?
        var startedAt: String?
        var lat: Double?
        var lon: Double?
        var ele: Double?
        var time: String?
    }

    private let fileURL: URL
    private let encoder = JSONEncoder()
    private let timeFormatter = GPXDocument.makeTimeFormatter(fractionalSeconds: true)
    private let open: (URL) throws -> FileHandle
    private var handle: FileHandle?
    /// Lines a full device refused. They go out first, in order, as soon as it takes writes again.
    private var unwritten: [Data] = []
    private var isTorn = false
    private var unsyncedSince: ContinuousClock.Instant?

    init(
        directoryURL: URL,
        track: GPXTrack,
        open: @escaping (URL) throws -> FileHandle = RecordingJournal.createFile
    ) {
        fileURL = Self.fileURL(id: track.id, in: directoryURL)
        self.open = open
        // A device that refuses the header now may take it with the first point.
        try? write(Line(name: track.name, startedAt: timeFormatter.string(from: track.startedAt)))
    }

    /// Keeps the point for the next write when this one fails.
    func append(_ point: GPXTrackPoint) throws {
        try write(Line(
            lat: point.latitude,
            lon: point.longitude,
            ele: point.elevationMeters,
            time: point.timestamp.map(timeFormatter.string(from:))
        ))
    }

    private func write(_ line: Line) throws {
        unwritten.append(try encoder.encode(line) + Data("\n".utf8))
        if unsyncedSince == nil { unsyncedSince = .now }
        defer { syncIfDue() }
        try writePending()
    }

    private func writePending() throws {
        let file = try handle ?? open(fileURL)
        handle = file
        var written = 0
        defer { unwritten.removeFirst(written) }
        for line in unwritten {
            do {
                // After a failed write, end the line it may have torn so that the next can still be read.
                try file.write(contentsOf: isTorn ? Data("\n".utf8) + line : line)
            } catch {
                isTorn = true
                throw error
            }
            isTorn = false
            written += 1
        }
    }

    func syncIfDue(after interval: Duration = RecordingJournal.syncInterval) {
        // This clock counts time asleep: a phone recording in a pocket sleeps between fixes.
        guard let since = unsyncedSince, since.duration(to: .now) >= interval else { return }
        // Someone who has parked adds no points, and may free the space only now.
        let isComplete = (try? writePending()) != nil
        try? handle?.synchronize()
        unsyncedSince = isComplete ? nil : .now
    }

    func delete() {
        try? handle?.close()
        handle = nil
        try? FileManager.default.removeItem(at: fileURL)
    }

    static func fileURL(id: String, in directoryURL: URL) -> URL {
        directoryURL.appendingPathComponent("\(filePrefix)\(id)\(fileSuffix)", isDirectory: false)
    }

    /// The journals in a folder, by track id.
    static func files(in directoryURL: URL) throws -> [(id: String, url: URL)] {
        try FileManager.default.contentsOfDirectory(at: directoryURL, includingPropertiesForKeys: nil).compactMap { url in
            let name = url.lastPathComponent
            guard name.hasPrefix(filePrefix), name.hasSuffix(fileSuffix) else { return nil }
            return (String(name.dropFirst(filePrefix.count).dropLast(fileSuffix.count)), url)
        }
    }

    /// Reads whatever a killed app left. The header and a torn line have no coordinates and add no point.
    static func read(from url: URL) throws -> JournaledRecording {
        let decoder = JSONDecoder()
        let fractional = GPXDocument.makeTimeFormatter(fractionalSeconds: true)
        let whole = GPXDocument.makeTimeFormatter()
        func date(_ text: String?) -> Date? {
            text.flatMap { fractional.date(from: $0) ?? whole.date(from: $0) }
        }
        var name: String?
        var startedAt: Date?
        var points: [GPXTrackPoint] = []
        for bytes in try Data(contentsOf: url).split(separator: UInt8(ascii: "\n")) {
            guard let line = try? decoder.decode(Line.self, from: bytes) else { continue }
            guard let lat = line.lat, let lon = line.lon else {
                name = name ?? line.name
                startedAt = startedAt ?? date(line.startedAt)
                continue
            }
            guard let point = try? GPXTrackPoint(
                latitude: lat, longitude: lon, elevationMeters: line.ele, timestamp: date(line.time)
            ) else { continue }
            // A line written whole just before the write failed was written again.
            if point != points.last { points.append(point) }
        }
        let modified = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
        let fallback = modified ?? Date()
        return JournaledRecording(
            name: name ?? "Field Track",
            startedAt: startedAt ?? points.first?.timestamp ?? fallback,
            stoppedAt: points.last?.timestamp ?? fallback,
            points: points
        )
    }

    private static func createFile(at url: URL) throws -> FileHandle {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data().write(to: url)
        return try FileHandle(forWritingTo: url)
    }
}
