import Foundation
import TalusPackCore

/// What a CarPlay row does when tapped.
public enum CarPlayAction: Sendable, Equatable {
    case startRecording
    case stopRecording
    case showWaypoint(id: String)
}

public struct CarPlayRow: Sendable, Equatable, Identifiable {
    public let id: String
    public let title: String
    public let detail: String
    public let systemImageName: String
    /// `nil` for rows that only show information.
    public let action: CarPlayAction?
}

public struct CarPlaySection: Sendable, Equatable {
    public let header: String?
    public let rows: [CarPlayRow]
}

public struct CarPlayDetailItem: Sendable, Equatable {
    public let title: String
    public let detail: String
}

public struct CarPlayWaypointDetail: Sendable, Equatable {
    public let title: String
    public let items: [CarPlayDetailItem]
}

/// Decides what the CarPlay templates show, without depending on CarPlay so it can be tested anywhere.
public enum CarPlayContent {
    /// Driving-task apps may refresh their data at most once every 10 seconds.
    public static let minimumRefreshInterval: TimeInterval = 10

    /// - Parameters:
    ///   - origin: live phone position, or `nil` when there is none; never a map-centre fallback.
    ///   - maximumItemCount: `CPListTemplate.maximumItemCount`, which the car can lower.
    ///   - hasUnreadableWaypoints: the saved waypoints failed to load, so an empty list does not mean there are none.
    public static func sections(
        for snapshot: CompanionSnapshot,
        from origin: GeoCoordinate?,
        maximumItemCount: Int,
        hasUnreadableWaypoints: Bool = false
    ) -> [CarPlaySection] {
        guard maximumItemCount > 0 else { return [] }
        let origin = CompanionWaypointList.usableOrigin(origin)
        let recording: CarPlayRow
        if let active = snapshot.recording {
            recording = CarPlayRow(
                id: "recording",
                title: "Stop Recording",
                detail: "\(active.name) · \(GeoMath.formatDistance(meters: active.distanceMeters, units: snapshot.units))",
                systemImageName: "stop.circle.fill",
                action: .stopRecording
            )
        } else {
            recording = CarPlayRow(
                id: "recording",
                title: "Record Track",
                detail: snapshot.activePackTitle ?? "No offline map installed",
                systemImageName: "record.circle",
                action: .startRecording
            )
        }
        var sections = [CarPlaySection(header: nil, rows: [recording])]
        guard maximumItemCount > 1 else { return sections }
        let rows = CompanionWaypointList.rows(
            for: snapshot.waypoints, from: origin, units: snapshot.units, limit: maximumItemCount - 1
        ).map {
            CarPlayRow(
                // Imported waypoint ids can be any text, including the ids of the fixed rows.
                id: "waypoint.\($0.id)",
                title: $0.waypoint.name,
                detail: $0.detail,
                systemImageName: $0.waypoint.category.systemImageName,
                action: .showWaypoint(id: $0.id)
            )
        }
        sections.append(CarPlaySection(
            header: origin == nil ? "Waypoints" : "Nearest Waypoints",
            rows: rows.isEmpty
                ? [CarPlayRow(
                    id: "waypoints.empty",
                    title: hasUnreadableWaypoints ? "Waypoints Unavailable" : "No Waypoints",
                    detail: hasUnreadableWaypoints
                        ? "Check Talus on iPhone when parked"
                        : "Pin waypoints on iPhone before you drive",
                    systemImageName: hasUnreadableWaypoints ? "exclamationmark.triangle" : "mappin.slash",
                    action: nil
                )]
                : rows
        ))
        return sections
    }

    /// `nil` when the waypoint was deleted on the phone.
    public static func detail(
        forWaypointID id: String,
        in snapshot: CompanionSnapshot,
        from origin: GeoCoordinate?
    ) -> CarPlayWaypointDetail? {
        guard let waypoint = snapshot.waypoints.first(where: { $0.id == id }) else { return nil }
        let row = CompanionWaypointList.row(for: waypoint, from: origin, units: snapshot.units)
        var items = [CarPlayDetailItem(title: "Type", detail: waypoint.category.displayTitle)]
        if row.distanceMeters != nil {
            items.append(CarPlayDetailItem(title: "Straight Line", detail: row.detail))
        }
        if let elevation = waypoint.elevationMeters {
            items.append(CarPlayDetailItem(
                title: "Elevation", detail: GeoMath.formatElevation(meters: elevation, units: snapshot.units)
            ))
        }
        return CarPlayWaypointDetail(title: waypoint.name, items: items)
    }
}
