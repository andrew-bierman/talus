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
    private static let hexDigits: [UInt8] = Array("0123456789abcdef".utf8)

    private struct Line: Decodable {
        var name: String?
        var startedAt: String?
        var lat: Double?
        var lon: Double?
        var ele: Double?
        var time: String?
    }

    private let fileURL: URL
    private lazy var fallbackTimeFormatter = GPXDocument.makeTimeFormatter(fractionalSeconds: true)
    private let open: (URL) throws -> FileHandle
    private var handle: FileHandle?
    /// Lines a full device refused. They go out first, in order, as soon as it takes writes again.
    private var unwritten: [Data] = []
    private var unwrittenHead = 0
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
        try? writeRaw(encodeHeaderLine(name: track.name, startedAt: track.startedAt))
    }

    /// Keeps the point for the next write when this one fails.
    func append(_ point: GPXTrackPoint) throws {
        try writeRaw(encodePointLine(point))
    }

    private func encodeHeaderLine(name: String, startedAt: Date) -> Data {
        var out = String()
        out.reserveCapacity(name.utf8.count + 56)
        out.append("{\"name\":")
        Self.appendJSONString(name, to: &out)
        out.append(",\"startedAt\":\"")
        Self.appendUTCISO8601Milliseconds(startedAt, to: &out, fallback: { self.fallbackTimeFormatter })
        out.append("\"}\n")
        return Data(out.utf8)
    }

    private func encodePointLine(_ point: GPXTrackPoint) -> Data {
        var out = String()
        out.reserveCapacity(112)
        out.append("{\"lat\":")
        out.append(String(point.latitude))
        out.append(",\"lon\":")
        out.append(String(point.longitude))
        if let ele = point.elevationMeters, ele.isFinite {
            out.append(",\"ele\":")
            out.append(String(ele))
        }
        if let timestamp = point.timestamp {
            out.append(",\"time\":\"")
            Self.appendUTCISO8601Milliseconds(timestamp, to: &out, fallback: { self.fallbackTimeFormatter })
            out.append("\"")
        }
        out.append("}\n")
        return Data(out.utf8)
    }

    private func writeRaw(_ encodedLine: Data) throws {
        unwritten.append(encodedLine)
        if unsyncedSince == nil { unsyncedSince = .now }
        defer { syncIfDue() }
        try writePending()
    }

    private func writePending() throws {
        let file = try handle ?? open(fileURL)
        handle = file
        defer {
            if unwrittenHead == unwritten.count {
                unwritten.removeAll(keepingCapacity: true)
                unwrittenHead = 0
            } else if unwrittenHead >= 64, unwrittenHead * 2 >= unwritten.count {
                unwritten.removeFirst(unwrittenHead)
                unwrittenHead = 0
            }
        }
        while unwrittenHead < unwritten.count {
            let line = unwritten[unwrittenHead]
            do {
                // After a failed write, end the line it may have torn so that the next can still be read.
                if isTorn {
                    var prefixed = Data(capacity: 1 + line.count)
                    prefixed.append(0x0A)
                    prefixed.append(line)
                    try file.write(contentsOf: prefixed)
                } else {
                    try file.write(contentsOf: line)
                }
            } catch {
                isTorn = true
                throw error
            }
            isTorn = false
            unwrittenHead += 1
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
        let data = try Data(contentsOf: url)
        let decoder = JSONDecoder()
        var fractionalFallback: ISO8601DateFormatter?
        var wholeFallback: ISO8601DateFormatter?
        func date(_ text: String?) -> Date? {
            guard let text, !text.isEmpty else { return nil }
            if let fast = GPXDocument.parseFastUTCISO8601(text) {
                return fast
            }
            let frac = fractionalFallback ?? {
                let f = GPXDocument.makeTimeFormatter(fractionalSeconds: true)
                fractionalFallback = f
                return f
            }()
            if let parsed = frac.date(from: text) { return parsed }
            let whole = wholeFallback ?? {
                let f = GPXDocument.makeTimeFormatter()
                wholeFallback = f
                return f
            }()
            return whole.date(from: text)
        }
        var name: String?
        var startedAt: Date?
        var points: [GPXTrackPoint] = []
        points.reserveCapacity(max(16, data.count / 96))

        let newline = UInt8(ascii: "\n")
        var lineStart = data.startIndex
        let end = data.endIndex
        while lineStart < end {
            let lineEnd = data[lineStart..<end].firstIndex(of: newline) ?? end
            if lineEnd > lineStart {
                let slice = data[lineStart..<lineEnd]
                if let line = try? decoder.decode(Line.self, from: slice) {
                    if let lat = line.lat, let lon = line.lon {
                        if let point = try? GPXTrackPoint(
                            latitude: lat, longitude: lon, elevationMeters: line.ele, timestamp: date(line.time)
                        ) {
                            // A line written whole just before the write failed was written again.
                            if point != points.last { points.append(point) }
                        }
                    } else {
                        name = name ?? line.name
                        startedAt = startedAt ?? date(line.startedAt)
                    }
                }
            }
            lineStart = lineEnd < end ? data.index(after: lineEnd) : end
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

    private static func appendJSONString(_ value: String, to out: inout String) {
        out.append("\"")
        var needsEscape = false
        for byte in value.utf8 where byte == 0x22 || byte == 0x5C || byte < 0x20 {
            needsEscape = true
            break
        }
        if !needsEscape {
            out.append(value)
            out.append("\"")
            return
        }
        for scalar in value.unicodeScalars {
            switch scalar.value {
            case 0x22: out.append("\\\"")
            case 0x5C: out.append("\\\\")
            case 0x08: out.append("\\b")
            case 0x0C: out.append("\\f")
            case 0x0A: out.append("\\n")
            case 0x0D: out.append("\\r")
            case 0x09: out.append("\\t")
            case 0x00..<0x20:
                let v = Int(scalar.value)
                out.append("\\u00")
                out.append(Character(UnicodeScalar(hexDigits[(v >> 4) & 0xF])))
                out.append(Character(UnicodeScalar(hexDigits[v & 0xF])))
            default:
                out.unicodeScalars.append(scalar)
            }
        }
        out.append("\"")
    }

    private static func appendUTCISO8601Milliseconds(
        _ date: Date,
        to out: inout String,
        fallback: () -> ISO8601DateFormatter
    ) {
        let rawSeconds = date.timeIntervalSince1970
        guard rawSeconds.isFinite, rawSeconds >= 0, rawSeconds < 253_402_300_799 else {
            out.append(fallback().string(from: date))
            return
        }
        let totalMs = Int64((rawSeconds * 1_000.0).rounded())
        let totalSeconds = totalMs / 1_000
        let millis = Int(totalMs % 1_000)
        let days = totalSeconds / 86_400
        let rem = totalSeconds % 86_400
        let hour = Int(rem / 3_600)
        let minute = Int((rem % 3_600) / 60)
        let second = Int(rem % 60)

        let zShift = days + 719_468
        let era = zShift / 146_097
        let doe = zShift - era * 146_097
        let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365
        let y = yoe + era * 400
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let day = Int(doy - (153 * mp + 2) / 5 + 1)
        let month = Int(mp < 10 ? mp + 3 : mp - 9)
        let year = Int(y + (month <= 2 ? 1 : 0))

        func appendDigit(_ d: Int) {
            out.unicodeScalars.append(UnicodeScalar(48 + d)!)
        }
        appendDigit((year / 1_000) % 10)
        appendDigit((year / 100) % 10)
        appendDigit((year / 10) % 10)
        appendDigit(year % 10)
        out.append("-")
        appendDigit(month / 10)
        appendDigit(month % 10)
        out.append("-")
        appendDigit(day / 10)
        appendDigit(day % 10)
        out.append("T")
        appendDigit(hour / 10)
        appendDigit(hour % 10)
        out.append(":")
        appendDigit(minute / 10)
        appendDigit(minute % 10)
        out.append(":")
        appendDigit(second / 10)
        appendDigit(second % 10)
        out.append(".")
        appendDigit(millis / 100)
        appendDigit((millis / 10) % 10)
        appendDigit(millis % 10)
        out.append("Z")
    }

    private static func createFile(at url: URL) throws -> FileHandle {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data().write(to: url)
        return try FileHandle(forWritingTo: url)
    }
}
