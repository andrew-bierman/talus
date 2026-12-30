import Foundation
import TalusPackCore

public enum CompanionCodecError: Error, LocalizedError, Sendable, Equatable {
    case missingPayload
    case payloadTooLarge(Int)
    case unsupportedSchema(Int)
    case malformedPayload

    public var errorDescription: String? {
        switch self {
        case .missingPayload, .malformedPayload:
            return "The other device sent data Talus could not read."
        case .payloadTooLarge:
            return "There is too much field data to send to the watch."
        case .unsupportedSchema:
            return "Update Talus on both iPhone and Apple Watch."
        }
    }
}

/// Packs companion values into the property-list dictionaries that WatchConnectivity carries.
public enum CompanionCodec {
    /// `sendMessage` payloads are limited to about 65 KB, so every value stays below that.
    public static let maximumPayloadBytes = 60_000
    public static let maximumWaypoints = 100

    static let snapshotKey = "talus.snapshot"
    static let commandKey = "talus.command"
    static let replyKey = "talus.reply"

    public static func encode(_ snapshot: CompanionSnapshot) throws -> [String: Data] {
        [snapshotKey: try data(from: snapshot)]
    }

    /// Encodes a snapshot that is always small and clean enough to send.
    ///
    /// Values the receiver would reject are dropped or zeroed. If the result is still too large, long names are
    /// shortened, and only then are waypoints left out. `totalWaypointCount` keeps counting every saved waypoint.
    public static func encodeFitting(_ snapshot: CompanionSnapshot) throws -> [String: Data] {
        [snapshotKey: try fittingData(for: snapshot) { $0 }]
    }

    /// Encodes a reply, fitting its snapshot as `encodeFitting(_: CompanionSnapshot)` does.
    public static func encodeFitting(_ reply: CompanionReply) throws -> [String: Data] {
        guard let snapshot = reply.snapshot else { return try encode(reply) }
        let data = try fittingData(for: snapshot) {
            CompanionReply(
                accepted: reply.accepted, message: reply.message, snapshot: $0, recordingState: reply.recordingState
            )
        }
        return [replyKey: data]
    }

    public static func encode(_ command: CompanionCommand) throws -> [String: Data] {
        [commandKey: try data(from: command)]
    }

    public static func encode(_ reply: CompanionReply) throws -> [String: Data] {
        [replyKey: try data(from: reply)]
    }

    public static func decodeSnapshot(_ message: [String: Any]) throws -> CompanionSnapshot {
        try checked(value(CompanionSnapshot.self, key: snapshotKey, in: message))
    }

    public static func decodeCommand(_ message: [String: Any]) throws -> CompanionCommand {
        try value(CompanionCommand.self, key: commandKey, in: message)
    }

    public static func decodeReply(_ message: [String: Any]) throws -> CompanionReply {
        let reply = try value(CompanionReply.self, key: replyKey, in: message)
        if let snapshot = reply.snapshot { _ = try checked(snapshot) }
        if let state = reply.recordingState {
            let empty = CompanionSnapshot(activePackTitle: nil, units: .metric, waypoints: [], recording: nil)
            _ = try checked(empty.replacingRecording(with: state))
        }
        return reply
    }

    private static func data(from value: some Encodable) throws -> Data {
        let data = try JSONEncoder().encode(value)
        guard data.count <= maximumPayloadBytes else { throw CompanionCodecError.payloadTooLarge(data.count) }
        return data
    }

    private static func value<T: Decodable>(_ type: T.Type, key: String, in message: [String: Any]) throws -> T {
        guard let data = message[key] as? Data else { throw CompanionCodecError.missingPayload }
        guard data.count <= maximumPayloadBytes else { throw CompanionCodecError.payloadTooLarge(data.count) }
        let decoder = JSONDecoder()
        do {
            return try decoder.decode(type, from: data)
        } catch {
            // A newer schema can change any field, so the version is read by itself before calling the data damaged.
            if let probe = try? decoder.decode(SchemaProbe.self, from: data),
               let version = probe.schemaVersion ?? probe.snapshot?.schemaVersion,
               version != Int64(CompanionSnapshot.currentSchemaVersion)
            {
                throw CompanionCodecError.unsupportedSchema(Int(clamping: version))
            }
            throw CompanionCodecError.malformedPayload
        }
    }

    private static func checked(_ snapshot: CompanionSnapshot) throws -> CompanionSnapshot {
        guard snapshot.schemaVersion == CompanionSnapshot.currentSchemaVersion else {
            throw CompanionCodecError.unsupportedSchema(snapshot.schemaVersion)
        }
        guard snapshot.waypoints.allSatisfy(\.coordinate.isValid),
              snapshot.totalWaypointCount >= snapshot.waypoints.count,
              isPlausible(snapshot.generatedAt),
              snapshot.recording.map(isValid) ?? true
        else { throw CompanionCodecError.malformedPayload }
        return snapshot
    }

    private static func isValid(_ recording: CompanionRecording) -> Bool {
        recording.distanceMeters.isFinite && recording.distanceMeters >= 0
            && recording.pointCount >= 0
            && isPlausible(recording.startedAt)
    }

    /// Calendar and timer formatting is only dependable inside Foundation's own date range.
    private static func isPlausible(_ date: Date) -> Bool {
        date >= .distantPast && date <= .distantFuture
    }

    // MARK: - Fitting

    /// UTF-8 bytes allowed per name, tried in order until the payload fits.
    private static let nameByteLimits = [240, 120, 60]

    private static func fittingData<Payload: Encodable>(
        for snapshot: CompanionSnapshot,
        wrap: (CompanionSnapshot) -> Payload
    ) throws -> Data {
        let encoder = JSONEncoder()
        let clean = sanitized(snapshot)
        let full = try encoder.encode(wrap(clean))
        if full.count <= maximumPayloadBytes { return full }

        var shortened = clean
        for limit in nameByteLimits {
            shortened = shorteningNames(in: clean, toUTF8Bytes: limit)
            let data = try encoder.encode(wrap(shortened))
            if data.count <= maximumPayloadBytes { return data }
        }

        // Compact JSON adds each element's own bytes plus one comma, so the total is known without re-encoding.
        var used = try encoder.encode(wrap(copy(shortened, waypoints: []))).count
        var kept: [CompanionWaypoint] = []
        kept.reserveCapacity(shortened.waypoints.count)
        for waypoint in shortened.waypoints {
            let size = try encoder.encode(waypoint).count + 1
            guard used + size <= maximumPayloadBytes else { continue }
            used += size
            kept.append(waypoint)
        }
        let encoded = try encoder.encode(wrap(copy(shortened, waypoints: kept)))
        guard encoded.count <= maximumPayloadBytes else {
            throw CompanionCodecError.payloadTooLarge(encoded.count)
        }
        return encoded
    }

    private static func sanitized(_ snapshot: CompanionSnapshot) -> CompanionSnapshot {
        let waypoints = snapshot.waypoints.lazy.compactMap { waypoint -> CompanionWaypoint? in
            if waypoint.coordinate.isValid { return waypoint }
            let flat = CompanionWaypoint(
                id: waypoint.id, name: waypoint.name, category: waypoint.category,
                latitude: waypoint.latitude, longitude: waypoint.longitude
            )
            return flat.coordinate.isValid ? flat : nil
        }
        let recording = snapshot.recording.map {
            CompanionRecording(
                name: $0.name,
                startedAt: isPlausible($0.startedAt) ? $0.startedAt : snapshot.generatedAt,
                distanceMeters: $0.distanceMeters.isFinite ? max(0, $0.distanceMeters) : 0,
                pointCount: max(0, $0.pointCount)
            )
        }
        return CompanionSnapshot(
            schemaVersion: snapshot.schemaVersion,
            generatedAt: snapshot.generatedAt,
            activePackTitle: snapshot.activePackTitle,
            units: snapshot.units,
            waypoints: Array(waypoints.prefix(maximumWaypoints)),
            totalWaypointCount: max(snapshot.totalWaypointCount, snapshot.waypoints.count),
            recording: recording
        )
    }

    private static func shorteningNames(in snapshot: CompanionSnapshot, toUTF8Bytes limit: Int) -> CompanionSnapshot {
        CompanionSnapshot(
            schemaVersion: snapshot.schemaVersion,
            generatedAt: snapshot.generatedAt,
            activePackTitle: snapshot.activePackTitle.map { shortened($0, toUTF8Bytes: limit) },
            units: snapshot.units,
            waypoints: snapshot.waypoints.map {
                CompanionWaypoint(
                    id: $0.id, name: shortened($0.name, toUTF8Bytes: limit), category: $0.category,
                    latitude: $0.latitude, longitude: $0.longitude, elevationMeters: $0.elevationMeters
                )
            },
            totalWaypointCount: snapshot.totalWaypointCount,
            recording: snapshot.recording.map {
                CompanionRecording(
                    name: shortened($0.name, toUTF8Bytes: limit), startedAt: $0.startedAt,
                    distanceMeters: $0.distanceMeters, pointCount: $0.pointCount
                )
            }
        )
    }

    private static func copy(_ snapshot: CompanionSnapshot, waypoints: [CompanionWaypoint]) -> CompanionSnapshot {
        CompanionSnapshot(
            schemaVersion: snapshot.schemaVersion,
            generatedAt: snapshot.generatedAt,
            activePackTitle: snapshot.activePackTitle,
            units: snapshot.units,
            waypoints: waypoints,
            totalWaypointCount: snapshot.totalWaypointCount,
            recording: snapshot.recording
        )
    }

    /// Cuts between whole characters, so emoji and accents are never split, and marks the cut with an ellipsis.
    static func shortened(_ text: String, toUTF8Bytes limit: Int) -> String {
        guard text.utf8.count > limit else { return text }
        let ellipsis = "…"
        var room = limit - ellipsis.utf8.count
        var end = text.startIndex
        while end < text.endIndex, text[end].utf8.count <= room {
            room -= text[end].utf8.count
            end = text.index(after: end)
        }
        return text[..<end] + ellipsis
    }
}

/// Reads only the schema version, from a snapshot or from the snapshot inside a reply.
private struct SchemaProbe: Decodable {
    struct Nested: Decodable {
        let schemaVersion: Int64?
    }

    let schemaVersion: Int64?
    let snapshot: Nested?
}
