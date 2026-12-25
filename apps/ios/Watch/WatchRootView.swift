import SwiftUI
import TalusCompanionCore
import TalusPackCore

struct WatchRootView: View {
    let model: WatchModel
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        NavigationStack {
            List {
                RecordingSection(model: model)
                WaypointSection(snapshot: model.snapshot, location: model.location)
                SyncSection(model: model)
            }
            .navigationTitle("Talus")
            .navigationDestination(for: CompanionWaypoint.ID.self) { id in
                WaypointDetailView(waypointID: id, snapshot: model.snapshot, location: model.location)
            }
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            model.setActive(phase == .active)
        }
    }
}

// MARK: - Recording

private struct RecordingSection: View {
    let model: WatchModel

    private var isSending: Bool {
        model.pendingCommand == .startRecording || model.pendingCommand == .stopRecording
    }

    var body: some View {
        Section {
            Button {
                model.toggleRecording()
            } label: {
                HStack {
                    Group {
                        if isSending {
                            ProgressView()
                        } else {
                            Image(systemName: recording == nil ? "record.circle" : "stop.circle.fill")
                                .font(.title2)
                                .foregroundStyle(.red)
                        }
                    }
                    .frame(width: 32)
                    .accessibilityHidden(true)
                    VStack(alignment: .leading) {
                        Text(title)
                            .font(.headline)
                        if let recording {
                            RecordingReadout(recording: recording, units: model.snapshot?.units ?? .metric)
                        } else if let packTitle = model.snapshot?.activePackTitle {
                            Text(packTitle)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .disabled(model.pendingCommand != nil)
            .accessibilityIdentifier("recording.toggle")

            if let notice = model.notice {
                Label(notice, systemImage: "exclamationmark.circle")
                    .font(.footnote)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("notice")
            }
        }
    }

    private var recording: CompanionRecording? { model.recording }

    private var title: String {
        switch model.pendingCommand {
        case .startRecording:
            return "Starting…"
        case .stopRecording:
            return "Stopping…"
        case .requestSnapshot, nil:
            return recording == nil ? "Record Track" : "Stop Recording"
        }
    }
}

private struct RecordingReadout: View {
    let recording: CompanionRecording
    let units: DistanceUnitSystem

    var body: some View {
        Text(recording.name)
            .font(.caption)
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 4) {
                elapsed
                Text("·")
                distance
            }
            VStack(alignment: .leading) {
                elapsed
                distance
            }
        }
        .font(.caption.monospacedDigit())
        .foregroundStyle(.secondary)
    }

    private var elapsed: some View {
        // The timer would count down to a start that a faster phone clock puts in the future.
        Text(min(recording.startedAt, Date()), style: .timer)
    }

    private var distance: some View {
        Text(GeoMath.formatDistance(meters: recording.distanceMeters, units: units))
    }
}

// MARK: - Waypoints

private struct WaypointSection: View {
    let snapshot: CompanionSnapshot?
    let location: WatchLocationProvider

    var body: some View {
        if let snapshot {
            if snapshot.waypoints.isEmpty {
                EmptyStateRow(
                    title: "No Waypoints",
                    message: "Pin waypoints in Talus on iPhone to see them here.",
                    systemImage: "mappin.slash"
                )
                .accessibilityIdentifier("root.noWaypoints")
            } else {
                Section(location.origin == nil ? "Waypoints" : "Nearest Waypoints") {
                    LocationNotice(location: location, units: snapshot.units)
                    ForEach(rows(for: snapshot)) { row in
                        NavigationLink(value: row.id) {
                            WaypointRowLabel(row: row, isDimmed: location.isFixStale)
                        }
                        .accessibilityIdentifier("waypoint.\(row.id)")
                    }
                    if snapshot.totalWaypointCount > snapshot.waypoints.count {
                        Text("\(snapshot.waypoints.count) of \(snapshot.totalWaypointCount) waypoints are on this watch. See the rest on iPhone.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("sync.partial")
                    }
                }
            }
        } else {
            EmptyStateRow(
                title: "Not Synced Yet",
                message: "Open Talus on your iPhone to sync waypoints.",
                systemImage: "iphone"
            )
            .accessibilityIdentifier("root.neverSynced")
        }
    }

    private func rows(for snapshot: CompanionSnapshot) -> [CompanionWaypointRow] {
        CompanionWaypointList.rows(for: snapshot.waypoints, from: location.origin, units: snapshot.units)
    }
}

private struct WaypointRowLabel: View {
    let row: CompanionWaypointRow
    let isDimmed: Bool

    var body: some View {
        HStack {
            Image(systemName: row.waypoint.category.systemImageName)
                .foregroundStyle(.tint)
                .frame(width: 28)
                .accessibilityLabel(row.waypoint.category.displayTitle)
            VStack(alignment: .leading) {
                Text(row.waypoint.name)
                    .font(.headline)
                    .lineLimit(2)
                Text(row.detail)
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .opacity(isDimmed ? 0.6 : 1)
            }
        }
    }
}

private struct EmptyStateRow: View {
    let title: String
    let message: String
    let systemImage: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(title, systemImage: systemImage)
                .font(.headline)
            Text(message)
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Sync

private struct SyncSection: View {
    let model: WatchModel

    var body: some View {
        Section {
            Button {
                model.syncNow()
            } label: {
                VStack(alignment: .leading) {
                    Text(model.pendingCommand == .requestSnapshot ? "Syncing…" : "Sync Now")
                    if let generatedAt = model.snapshot?.generatedAt {
                        TimelineView(.everyMinute) { _ in
                            Text("Synced \(min(generatedAt, Date()), format: .relative(presentation: .named))")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .disabled(model.pendingCommand != nil)
            .accessibilityIdentifier("sync.button")
        }
    }
}
