#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

struct TalusRootStatusStrip: View {
    @Bindable var model: TalusAppModel

    private var linkStateSymbol: String {
        switch model.rigBrowser.linkState {
        case .offline: "airplane"
        case .wiredOrLoopback: "network"
        case .cellular: "antenna.radiowaves.left.and.right"
        case .localWiFi, .unknown: "wifi"
        }
    }

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                TalusBadge(
                    model.rigBrowser.linkState.rawValue,
                    systemImage: linkStateSymbol,
                    isEmphasized: model.rigBrowser.linkState != .offline
                )

                if let activeTrack = model.activeRecordingTrack {
                    Button {
                        model.activeSheet = .fieldNavigation
                    } label: {
                        TalusBadge(
                            "REC · \(GeoMath.formatDistance(meters: activeTrack.distanceMeters, units: model.distanceUnits))",
                            systemImage: "record.circle.fill",
                            isEmphasized: true,
                            monospaced: true
                        )
                        .talusHitTarget()
                    }
                    .buttonStyle(.plain)
                } else if let fix = model.locationManager.currentFix {
                    Button {
                        model.activeSheet = .fieldNavigation
                    } label: {
                        TalusBadge(
                            "\(model.locationManager.isReceivingFixes ? "GPS" : "Last fix") ±\(Int(fix.horizontalAccuracyMeters.rounded()))m",
                            systemImage: model.locationManager.isReceivingFixes ? "location.fill" : "location.slash",
                            isEmphasized: model.locationManager.isReceivingFixes,
                            monospaced: true
                        )
                        .talusHitTarget()
                    }
                    .buttonStyle(.plain)
                }

                if model.installedPacks.count > 1 {
                    Button {
                        model.activeSheet = .packIntegrity
                    } label: {
                        TalusBadge(
                            "\(model.installedPacks.count) packs",
                            systemImage: "square.stack.3d.up.fill",
                            monospaced: true
                        )
                        .talusHitTarget()
                    }
                    .buttonStyle(.plain)
                }

                if let pack = model.installedPack {
                    TalusBadge(
                        "\(pack.manifest.places.count) places",
                        systemImage: "mappin.and.ellipse",
                        monospaced: true
                    )
                    TalusBadge(
                        TalusFormatting.fileBytes(pack.manifest.totalBytes),
                        monospaced: true
                    )
                    if !model.waypoints.isEmpty {
                        Button {
                            model.activeSheet = .fieldNavigation
                        } label: {
                            TalusBadge(
                                "\(model.waypoints.count) wpt",
                                systemImage: "flag.fill",
                                monospaced: true
                            )
                            .talusHitTarget()
                        }
                        .buttonStyle(.plain)
                    }
                } else {
                    Text("No verified pack on device")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
        }
        .background(.ultraThinMaterial)
        .overlay(alignment: .bottom) {
            Divider().opacity(0.5)
        }
    }
}

struct TalusSelectedPlaceOverlay: View {
    @Bindable var model: TalusAppModel
    let place: Place

    var body: some View {
        let target = GeoCoordinate(latitude: place.latitude, longitude: place.longitude)
        let navReadout = model.distanceAndBearingReadout(to: target)

        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 5) {
                Text(place.name)
                    .font(.headline)
                    .foregroundStyle(TalusTheme.slateInk)
                    .lineLimit(1)
                    .accessibilityIdentifier("root.selectedPlace")
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        if !place.category.isEmpty {
                            TalusBadge(place.category.capitalized, isEmphasized: true)
                        }
                        if let navReadout {
                            TalusBadge(
                                navReadout,
                                systemImage: "location.north.fill",
                                monospaced: true
                            )
                        }
                        Text(GeoMath.formatCoordinatePair(latitude: place.latitude, longitude: place.longitude, decimals: 5))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }
            }

            Spacer(minLength: 4)

            Button {
                Task { await model.pinSelectedPlaceAsWaypoint() }
            } label: {
                Label("Pin", systemImage: "flag.fill")
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .buttonStyle(.bordered)
            .disabled(model.isSavingWaypoint)
            .accessibilityLabel("Pin \(place.name) as waypoint")

            Button {
                model.selectedPlace = nil
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.title3)
                    .foregroundStyle(.secondary)
                    .talusHitTarget()
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Clear selected place")
        }
        .padding(12)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }
}

struct TalusSelectedWaypointOverlay: View {
    @Bindable var model: TalusAppModel
    let waypoint: FieldWaypoint

    var body: some View {
        let navReadout = model.distanceAndBearingReadout(to: waypoint.coordinate)

        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 5) {
                Text(waypoint.name)
                    .font(.headline)
                    .foregroundStyle(TalusTheme.slateInk)
                    .lineLimit(1)
                    .accessibilityIdentifier("root.selectedWaypoint")

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        TalusBadge(
                            waypoint.category.displayTitle,
                            systemImage: waypoint.category.systemImageName,
                            isEmphasized: true
                        )
                        if let navReadout {
                            TalusBadge(
                                navReadout,
                                systemImage: "location.north.fill",
                                monospaced: true
                            )
                        }
                        Text(GeoMath.formatCoordinatePair(latitude: waypoint.latitude, longitude: waypoint.longitude, decimals: 5))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }

                if !waypoint.notes.isEmpty {
                    Text(waypoint.notes)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }

            Spacer(minLength: 4)

            Button {
                model.selectedWaypoint = nil
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.title3)
                    .foregroundStyle(.secondary)
                    .talusHitTarget()
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Clear selected waypoint")
        }
        .padding(12)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }
}

struct TalusAttributionFooter: View {
    let manifest: TripPackManifest
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 8) {
                Image(systemName: "info.circle")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Text(manifest.combinedAttribution)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(manifest.map.license)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(.ultraThinMaterial, in: Capsule())
            .overlay(
                Capsule()
                    .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
            )
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Map credits: \(manifest.combinedAttribution), \(manifest.map.license)")
        .accessibilityHint("Shows pack details and attribution")
    }
}
#endif
