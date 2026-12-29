#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

struct FieldSavedWaypointsSection: View {
    @Bindable var model: TalusAppModel
    let cardGridColumns: [GridItem]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Saved Waypoints")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                TalusBadge("\(model.waypoints.count)", monospaced: true)
            }

            LazyVGrid(columns: cardGridColumns, spacing: 12) {
                ForEach(model.waypoints) { waypoint in
                    waypointCard(waypoint)
                }
            }
        }
    }

    private func waypointCard(_ waypoint: FieldWaypoint) -> some View {
        let readout = model.distanceAndBearingReadout(to: waypoint.coordinate)
        let isFocused = model.selectedWaypoint?.id == waypoint.id

        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(waypoint.name)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(TalusTheme.slateInk)
                    .lineLimit(1)
                Spacer()
                TalusBadge(
                    waypoint.category.displayTitle,
                    systemImage: waypoint.category.systemImageName,
                    isEmphasized: true
                )
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    if let readout {
                        TalusBadge(
                            readout,
                            systemImage: "location.north.fill",
                            monospaced: true
                        )
                    }
                    TalusBadge(
                        String(format: "%.4f, %.4f", waypoint.latitude, waypoint.longitude),
                        monospaced: true
                    )
                }
            }

            if !waypoint.notes.isEmpty {
                Text(waypoint.notes)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }

            HStack(spacing: 8) {
                Button {
                    model.focusWaypoint(waypoint)
                } label: {
                    Label(isFocused ? "Focused" : "View on Map", systemImage: "location.magnifyingglass")
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)

                Spacer()

                Button(role: .destructive) {
                    Task { await model.deleteWaypoint(id: waypoint.id) }
                } label: {
                    Image(systemName: "trash")
                        .font(.caption)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .accessibilityLabel("Delete \(waypoint.name)")
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(
                    isFocused ? TalusTheme.pine.opacity(0.32) : TalusTheme.glassStroke,
                    lineWidth: 1
                )
        )
    }
}

struct FieldSavedTracksSection: View {
    @Bindable var model: TalusAppModel
    let cardGridColumns: [GridItem]
    let onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Recorded GPX 1.1 Tracks")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                TalusBadge("\(model.savedTracks.count)", monospaced: true)
            }

            LazyVGrid(columns: cardGridColumns, spacing: 12) {
                ForEach(model.savedTracks) { track in
                    trackCard(track)
                }
            }
        }
    }

    private func trackCard(_ track: GPXTrack) -> some View {
        let isDisplayed = model.displayedTrack?.id == track.id
        let shareURL = model.synchronousTrackFileURL(for: track)

        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(track.name)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(TalusTheme.slateInk)
                    .lineLimit(1)
                Spacer()
                if isDisplayed {
                    TalusBadge("On Map", systemImage: "eye.fill", isEmphasized: true)
                }
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    TalusBadge(
                        GeoMath.formatDistance(meters: track.distanceMeters, units: model.distanceUnits),
                        systemImage: "point.topleft.down.curvedto.point.bottomright.up",
                        monospaced: true
                    )
                    TalusBadge("\(track.points.count) pts", monospaced: true)
                    if track.ascentMeters > 0 {
                        TalusBadge(
                            "+\(GeoMath.formatElevation(meters: track.ascentMeters, units: model.distanceUnits))",
                            monospaced: true
                        )
                    }
                }
            }

            HStack(spacing: 8) {
                Button {
                    model.selectedTrackID = track.id
                    onDismiss()
                } label: {
                    Label("Show on Map", systemImage: "map")
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)

                ShareLink(
                    item: shareURL,
                    preview: SharePreview("\(track.name).gpx")
                ) {
                    Label("GPX", systemImage: "square.and.arrow.up")
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)

                Spacer()

                Button(role: .destructive) {
                    Task { await model.deleteTrack(id: track.id) }
                } label: {
                    Image(systemName: "trash")
                        .font(.caption)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .accessibilityLabel("Delete \(track.name)")
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(
                    isDisplayed ? TalusTheme.pine.opacity(0.32) : TalusTheme.glassStroke,
                    lineWidth: 1
                )
        )
    }
}
#endif
