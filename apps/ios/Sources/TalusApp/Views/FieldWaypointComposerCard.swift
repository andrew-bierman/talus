#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

struct FieldPinWaypointCard: View {
    @Bindable var model: TalusAppModel
    @Binding var draftWaypointName: String
    @Binding var draftWaypointCategory: WaypointCategory
    @Binding var draftWaypointNotes: String
    @Binding var draftLatitudeText: String
    @Binding var draftLongitudeText: String

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Pin Offline Waypoint")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                if let previewCoord = parsedDraftCoordinate,
                   let readout = model.distanceAndBearingReadout(to: previewCoord)
                {
                    TalusBadge(readout, systemImage: "location.north.fill", isEmphasized: true, monospaced: true)
                }
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(WaypointCategory.allCases) { category in
                        let isSelected = draftWaypointCategory == category
                        Button {
                            draftWaypointCategory = category
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: category.systemImageName)
                                    .font(.caption2.weight(.semibold))
                                Text(category.displayTitle)
                                    .font(.caption.weight(.medium))
                            }
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .foregroundStyle(isSelected ? TalusTheme.pine : .primary)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(
                                isSelected ? TalusTheme.activeChipFill : TalusTheme.glassTint,
                                in: Capsule()
                            )
                            .overlay(
                                Capsule()
                                    .strokeBorder(
                                        isSelected ? TalusTheme.pine.opacity(0.35) : TalusTheme.glassStroke,
                                        lineWidth: 1
                                    )
                            )
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.vertical, 2)
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    if let fix = model.locationManager.currentFix {
                        quickSourceButton("Use Live GPS", icon: "location.fill") {
                            draftLatitudeText = String(format: "%.6f", fix.coordinate.latitude)
                            draftLongitudeText = String(format: "%.6f", fix.coordinate.longitude)
                            if draftWaypointName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                draftWaypointName = "\(draftWaypointCategory.displayTitle) Mark"
                            }
                        }
                    }
                    if let place = model.selectedPlace {
                        quickSourceButton("Use \(place.name)", icon: "mappin.and.ellipse") {
                            draftWaypointName = place.name
                            draftWaypointCategory = WaypointCategory.inferred(from: place.category)
                            draftLatitudeText = String(format: "%.6f", place.latitude)
                            draftLongitudeText = String(format: "%.6f", place.longitude)
                        }
                    }
                    if let bounds = model.installedPack?.manifest.map.bounds {
                        quickSourceButton("Use Map Center", icon: "scope") {
                            draftLatitudeText = String(format: "%.6f", bounds.centerLatitude)
                            draftLongitudeText = String(format: "%.6f", bounds.centerLongitude)
                        }
                    }
                }
            }

            TextField("Waypoint title (e.g. Snowmelt Spring)", text: $draftWaypointName)
                .textFieldStyle(.roundedBorder)

            HStack(spacing: 8) {
                TextField("Latitude", text: $draftLatitudeText)
                    .textFieldStyle(.roundedBorder)
                    #if os(iOS)
                    .keyboardType(.numbersAndPunctuation)
                    #endif
                TextField("Longitude", text: $draftLongitudeText)
                    .textFieldStyle(.roundedBorder)
                    #if os(iOS)
                    .keyboardType(.numbersAndPunctuation)
                    #endif
            }

            TextField("Field notes (optional)", text: $draftWaypointNotes)
                .textFieldStyle(.roundedBorder)

            Button {
                guard let coord = parsedDraftCoordinate else { return }
                let resolvedName = draftWaypointName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    ? "\(draftWaypointCategory.displayTitle) Pin"
                    : draftWaypointName
                let elevation = model.locationManager.currentFix?.coordinate.elevationMeters
                Task {
                    let saved = await model.pinWaypoint(
                        name: resolvedName,
                        category: draftWaypointCategory,
                        notes: draftWaypointNotes,
                        latitude: coord.latitude,
                        longitude: coord.longitude,
                        elevationMeters: elevation
                    )
                    if saved {
                        draftWaypointName = ""
                        draftWaypointNotes = ""
                    }
                }
            } label: {
                Label("Save Waypoint Offline", systemImage: "flag.fill")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(parsedDraftCoordinate == nil)
        }
        .padding(14)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }

    private func quickSourceButton(_ title: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon)
                .font(.caption.weight(.medium))
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
    }

    private var parsedDraftCoordinate: GeoCoordinate? {
        guard let lat = Double(draftLatitudeText.trimmingCharacters(in: .whitespacesAndNewlines)),
              let lon = Double(draftLongitudeText.trimmingCharacters(in: .whitespacesAndNewlines))
        else {
            return nil
        }
        let coord = GeoCoordinate(latitude: lat, longitude: lon)
        return coord.isValid ? coord : nil
    }
}
#endif
