import Foundation
import TalusPackCore

/// Saved waypoint as shown on Apple Watch and CarPlay. Notes stay on the phone.
public struct CompanionWaypoint: Sendable, Equatable, Hashable, Codable, Identifiable {
    public let id: String
    public let name: String
    public let category: WaypointCategory
    public let latitude: Double
    public let longitude: Double
    public let elevationMeters: Double?

    public init(
        id: String,
        name: String,
        category: WaypointCategory,
        latitude: Double,
        longitude: Double,
        elevationMeters: Double? = nil
    ) {
        self.id = id
        self.name = name
        self.category = category
        self.latitude = latitude
        self.longitude = longitude
        self.elevationMeters = elevationMeters
    }

    public init(_ waypoint: FieldWaypoint) {
        self.init(
            id: waypoint.id,
            name: waypoint.name,
            category: waypoint.category,
            latitude: waypoint.latitude,
            longitude: waypoint.longitude,
            elevationMeters: waypoint.elevationMeters
        )
    }

    public var coordinate: GeoCoordinate {
        GeoCoordinate(latitude: latitude, longitude: longitude, elevationMeters: elevationMeters)
    }
}

/// Track the phone is recording now.
public struct CompanionRecording: Sendable, Equatable, Hashable, Codable {
    public let name: String
    public let startedAt: Date
    public let distanceMeters: Double
    public let pointCount: Int

    public init(name: String, startedAt: Date, distanceMeters: Double, pointCount: Int) {
        self.name = name
        self.startedAt = startedAt
        self.distanceMeters = distanceMeters
        self.pointCount = pointCount
    }
}

/// Everything a companion surface shows, as last published by the phone.
public struct CompanionSnapshot: Sendable, Equatable, Codable {
    public static let currentSchemaVersion = 1

    public let schemaVersion: Int
    public let generatedAt: Date
    public let activePackTitle: String?
    public let units: DistanceUnitSystem
    public let waypoints: [CompanionWaypoint]
    /// Waypoints saved on the phone, which can exceed `waypoints.count` after the transfer limit is applied.
    public let totalWaypointCount: Int
    public let recording: CompanionRecording?

    public init(
        schemaVersion: Int = CompanionSnapshot.currentSchemaVersion,
        generatedAt: Date = Date(),
        activePackTitle: String?,
        units: DistanceUnitSystem,
        waypoints: [CompanionWaypoint],
        totalWaypointCount: Int? = nil,
        recording: CompanionRecording?
    ) {
        self.schemaVersion = schemaVersion
        self.generatedAt = generatedAt
        self.activePackTitle = activePackTitle
        self.units = units
        self.waypoints = waypoints
        self.totalWaypointCount = totalWaypointCount ?? waypoints.count
        self.recording = recording
    }

    /// Whether both snapshots show the same thing, ignoring when each was generated.
    public func hasSameContent(as other: CompanionSnapshot) -> Bool {
        schemaVersion == other.schemaVersion
            && activePackTitle == other.activePackTitle
            && units == other.units
            && waypoints == other.waypoints
            && totalWaypointCount == other.totalWaypointCount
            && recording == other.recording
    }
}

extension CompanionSnapshot {
    /// The same field data with a newer recording state.
    public func replacingRecording(with state: CompanionRecordingState, at date: Date = Date()) -> CompanionSnapshot {
        CompanionSnapshot(
            schemaVersion: schemaVersion,
            // Never older than this snapshot, or the change would be dropped as out of date.
            generatedAt: max(date, generatedAt),
            activePackTitle: activePackTitle,
            units: units,
            waypoints: waypoints,
            totalWaypointCount: totalWaypointCount,
            recording: state.recording
        )
    }
}

public enum CompanionRecordingState: Sendable, Equatable, Codable {
    case idle
    case active(CompanionRecording)

    public init(_ recording: CompanionRecording?) {
        self = recording.map(Self.active) ?? .idle
    }

    public var recording: CompanionRecording? {
        if case .active(let recording) = self { return recording }
        return nil
    }
}

/// Request from the watch to the phone.
public enum CompanionCommand: String, Sendable, Equatable, Codable, CaseIterable {
    case requestSnapshot
    case startRecording
    case stopRecording
}

/// The phone's answer to a command. `message` explains a refusal in words the user can act on.
public struct CompanionReply: Sendable, Equatable, Codable {
    public let accepted: Bool
    public let message: String?
    public let snapshot: CompanionSnapshot?
    /// Sent when there is no snapshot because the phone cannot read its waypoints, so the watch can still stop a
    /// recording.
    public let recordingState: CompanionRecordingState?

    public init(
        accepted: Bool,
        message: String? = nil,
        snapshot: CompanionSnapshot?,
        recordingState: CompanionRecordingState? = nil
    ) {
        self.accepted = accepted
        self.message = message
        self.snapshot = snapshot
        self.recordingState = recordingState
    }
}
