import SwiftUI
import TalusCompanionCore
import TalusPackCore

struct WaypointDetailView: View {
    let waypointID: CompanionWaypoint.ID
    let snapshot: CompanionSnapshot?
    let location: WatchLocationProvider

    var body: some View {
        if let snapshot, let waypoint = snapshot.waypoints.first(where: { $0.id == waypointID }) {
            ScrollView {
                VStack(spacing: 8) {
                    Text(waypoint.name)
                        .font(.headline)
                        .multilineTextAlignment(.center)
                        .accessibilityAddTraits(.isHeader)
                    DirectionReadout(
                        row: CompanionWaypointList.row(for: waypoint, from: location.origin, units: snapshot.units),
                        location: location,
                        units: snapshot.units
                    )
                    if let elevation = waypoint.elevationMeters {
                        Label(
                            GeoMath.formatElevation(meters: elevation, units: snapshot.units),
                            systemImage: "arrow.up.to.line"
                        )
                        .font(.body.monospacedDigit())
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("Elevation \(GeoMath.formatElevation(meters: elevation, units: snapshot.units))")
                        .accessibilityIdentifier("detail.elevation")
                    }
                }
                .frame(maxWidth: .infinity)
            }
            .navigationTitle(waypoint.category.displayTitle)
        } else {
            ContentUnavailableView(
                "Waypoint Removed",
                systemImage: "mappin.slash",
                description: Text("It is no longer in Talus on iPhone.")
            )
            .navigationTitle("Waypoint")
        }
    }
}

/// Kept apart from the rest of the screen because the compass updates it many times per second.
private struct DirectionReadout: View {
    let row: CompanionWaypointRow
    let location: WatchLocationProvider
    let units: DistanceUnitSystem

    @ScaledMetric(relativeTo: .largeTitle) private var arrowSize = 64.0

    /// GPS cannot tell a direction to something closer than its own error.
    private var isWithinAccuracy: Bool {
        guard let distance = row.distanceMeters, let fix = location.fix else { return false }
        return distance <= max(0.5, min(fix.horizontalAccuracyMeters, 30))
    }

    var body: some View {
        if let distance = row.distanceMeters, let bearing = row.bearingDegrees {
            VStack(spacing: 4) {
                if isWithinAccuracy {
                    Label("You are here", systemImage: "mappin.and.ellipse")
                        .font(.title3)
                        .accessibilityIdentifier("detail.here")
                } else if let heading = location.trueHeading {
                    let rotation = CompanionWaypointList.arrowRotation(bearingDegrees: bearing, headingDegrees: heading)
                    Image(systemName: "location.north.fill")
                        .resizable()
                        .scaledToFit()
                        .frame(width: arrowSize, height: arrowSize)
                        .rotationEffect(.degrees(rotation))
                        .foregroundStyle(.tint)
                        .accessibilityLabel("Waypoint at \(Self.clockHour(forRotation: rotation)) o'clock")
                        .accessibilityIdentifier("detail.arrow")
                }
                Text(GeoMath.formatDistance(meters: distance, units: units))
                    .font(.title2.monospacedDigit())
                    .accessibilityIdentifier("detail.distance")
                if !isWithinAccuracy {
                    Text(GeoMath.formatBearing(degrees: bearing))
                        .font(.title3.monospacedDigit())
                        .accessibilityIdentifier("detail.bearing")
                    if location.trueHeading == nil {
                        Text("No compass reading. Use the bearing from true north.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .accessibilityIdentifier("detail.noHeading")
                    }
                }
            }
            .opacity(location.isFixStale ? 0.6 : 1)
        }
        LocationNotice(location: location, units: units)
    }

    private static func clockHour(forRotation degrees: Double) -> Int {
        let hour = Int((degrees / 30).rounded()) % 12
        return hour == 0 ? 12 : hour
    }
}

/// Says why distances are missing or not current, and what to do. Empty when the position is good.
struct LocationNotice: View {
    let location: WatchLocationProvider
    let units: DistanceUnitSystem

    var body: some View {
        switch location.status {
        case .needsPermission:
            notice("Allow location access to see distance and direction.", systemImage: "location")
        case .denied:
            notice(
                "Location is off for Talus. Turn it on in Settings > Privacy & Security > Location Services.",
                systemImage: "location.slash"
            )
        case .restricted:
            notice("Location is not available on this watch.", systemImage: "location.slash")
        case .searching:
            notice("Finding your position. A clear view of the sky helps.", systemImage: "location")
        case .located:
            if let fix = location.fix, location.isFixStale {
                TimelineView(.everyMinute) { _ in
                    notice(
                        "Last position \(fix.timestamp.formatted(.relative(presentation: .named))). A clear view of the sky helps.",
                        systemImage: "clock"
                    )
                }
            } else if let fix = location.fix, fix.horizontalAccuracyMeters > 100 {
                notice(
                    "Position is only accurate to \(GeoMath.formatDistance(meters: fix.horizontalAccuracyMeters, units: units)).",
                    systemImage: "location.circle"
                )
            }
        }
    }

    private func notice(_ message: String, systemImage: String) -> some View {
        Label(message, systemImage: systemImage)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("location.notice")
    }
}
