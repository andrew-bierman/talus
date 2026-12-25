import Foundation
@testable import TalusCompanionCore
import TalusPackCore

let baseDate = Date(timeIntervalSinceReferenceDate: 800_000_000)
let trailhead = GeoCoordinate(latitude: 40, longitude: -105)

func makeWaypoint(
    _ id: String,
    name: String? = nil,
    latitude: Double = 40,
    longitude: Double = -105,
    elevation: Double? = nil
) -> CompanionWaypoint {
    CompanionWaypoint(
        id: id, name: name ?? "Waypoint \(id)", category: .camp,
        latitude: latitude, longitude: longitude, elevationMeters: elevation
    )
}

func makeSnapshot(
    schemaVersion: Int = CompanionSnapshot.currentSchemaVersion,
    generatedAt: Date = baseDate,
    title: String? = "Front Range",
    waypoints: [CompanionWaypoint] = [],
    total: Int? = nil,
    recording: CompanionRecording? = nil
) -> CompanionSnapshot {
    CompanionSnapshot(
        schemaVersion: schemaVersion, generatedAt: generatedAt, activePackTitle: title, units: .metric,
        waypoints: waypoints, totalWaypointCount: total, recording: recording
    )
}
