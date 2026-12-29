#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

struct FieldGPSRecorderCard: View {
    @Bindable var model: TalusAppModel
    @Binding var draftTrackTitle: String

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Offline GPS & Track Recorder")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                TalusBadge(
                    model.activeRecordingTrack != nil
                        ? "Recording"
                        : model.locationManager.authorizationSummary.rawValue,
                    systemImage: model.activeRecordingTrack != nil ? "record.circle.fill" : "location.fill",
                    isEmphasized: model.activeRecordingTrack != nil || model.locationManager.currentFix != nil
                )
            }

            if let fix = model.locationManager.currentFix {
                HStack(spacing: 6) {
                    TalusBadge(
                        String(format: "%.5f, %.5f", fix.coordinate.latitude, fix.coordinate.longitude),
                        monospaced: true
                    )
                    TalusBadge("±\(Int(fix.horizontalAccuracyMeters.rounded())) m", monospaced: true)
                    if let ele = fix.coordinate.elevationMeters {
                        TalusBadge(
                            GeoMath.formatElevation(meters: ele, units: model.distanceUnits),
                            monospaced: true
                        )
                    }
                }
            } else if let locationError = model.locationManager.lastLocationError {
                Text(locationError)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                Text("Hardware GPS works with all radios off. Enable location to show your live puck and record GPX 1.1 tracks.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if let active = model.activeRecordingTrack {
                VStack(alignment: .leading, spacing: 8) {
                    Text(active.name)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(TalusTheme.slateInk)

                    HStack(spacing: 6) {
                        TalusBadge(
                            GeoMath.formatDistance(meters: active.distanceMeters, units: model.distanceUnits),
                            systemImage: "point.topleft.down.curvedto.point.bottomright.up",
                            isEmphasized: true,
                            monospaced: true
                        )
                        TalusBadge("\(active.points.count) pts", monospaced: true)
                        TalusBadge(
                            "+\(GeoMath.formatElevation(meters: active.ascentMeters, units: model.distanceUnits))",
                            monospaced: true
                        )
                    }

                    Button {
                        Task { await model.stopTrackRecording() }
                    } label: {
                        Label("Finish & Save GPX 1.1", systemImage: "stop.circle.fill")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                }
            } else {
                TextField("Optional track title (e.g. Ridge Traverse)", text: $draftTrackTitle)
                    .textFieldStyle(.roundedBorder)

                HStack(spacing: 8) {
                    Button {
                        model.toggleLiveGPS()
                    } label: {
                        Label(
                            model.locationManager.isUpdatingLocation ? "Pause GPS" : "Enable GPS",
                            systemImage: model.locationManager.isUpdatingLocation ? "location.slash" : "location"
                        )
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                    }
                    .buttonStyle(.bordered)

                    Button {
                        let title = draftTrackTitle
                        draftTrackTitle = ""
                        Task { await model.startTrackRecording(name: title) }
                    } label: {
                        Label("Record GPX Track", systemImage: "record.circle")
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                    .buttonStyle(.borderedProminent)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }
}

struct FieldExportAndUnitsCard: View {
    @Bindable var model: TalusAppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Units & GPX 1.1 Export")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                TalusBadge(
                    model.isUsingLiveGPSReference ? "From GPS Fix" : "From Map Center",
                    systemImage: "compass.drawing"
                )
            }

            Picker("Distance Units", selection: $model.distanceUnits) {
                ForEach(DistanceUnitSystem.allCases) { unit in
                    Text(unit == .metric ? "Metric (km / m)" : "Imperial (mi / ft)")
                        .tag(unit)
                }
            }
            .pickerStyle(.segmented)

            Text("Waypoints and tracks checkpoint atomically via .pending + fsync + rename so abrupt power loss never corrupts field logs.")
                .font(.caption)
                .foregroundStyle(.secondary)

            Spacer(minLength: 4)

            if let exportURL = model.combinedGPXExportURL {
                ShareLink(
                    item: exportURL,
                    preview: SharePreview("Talus Field Export (.gpx)")
                ) {
                    Label(
                        "Share All GPX 1.1 (\(model.waypoints.count) wpt, \(model.savedTracks.count) trk)",
                        systemImage: "square.and.arrow.up"
                    )
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
            } else {
                Text("Pin a waypoint or record a track to enable offline GPX 1.1 file export.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }
}
#endif
