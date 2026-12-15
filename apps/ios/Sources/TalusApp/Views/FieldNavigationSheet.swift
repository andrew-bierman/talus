#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Offline GPS puck status, atomic GPX 1.1 track recorder/viewer with `ShareLink` export,
/// and 6-category waypoint pinning with live distance & true bearing readouts.
public struct FieldNavigationSheet: View {
    @Bindable private var model: TalusAppModel
    private let prefersTwoColumnsOverride: Bool?
    @Environment(\.dismiss) private var dismiss
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    @State private var draftTrackTitle = ""
    @State private var draftWaypointName = ""
    @State private var draftWaypointCategory: WaypointCategory = .camp
    @State private var draftWaypointNotes = ""
    @State private var draftLatitudeText = ""
    @State private var draftLongitudeText = ""
    @State private var didSeedInitialDraft = false

    public init(model: TalusAppModel, prefersTwoColumns: Bool? = nil) {
        self.model = model
        self.prefersTwoColumnsOverride = prefersTwoColumns
    }

    private var usesTwoColumnGrid: Bool {
        if let prefersTwoColumnsOverride {
            return prefersTwoColumnsOverride
        }
        #if os(iOS)
        return horizontalSizeClass == .regular
        #else
        return true
        #endif
    }

    private var cardGridColumns: [GridItem] {
        usesTwoColumnGrid
            ? [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)]
            : [GridItem(.flexible())]
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    LazyVGrid(columns: cardGridColumns, spacing: 12) {
                        gpsAndRecorderCard
                        exportAndUnitsCard
                    }

                    pinWaypointCard

                    if !model.waypoints.isEmpty {
                        savedWaypointsSection
                    }

                    if !model.savedTracks.isEmpty {
                        savedTracksSection
                    }
                }
                .padding(16)
            }
            .background(TalusTheme.parchment.ignoresSafeArea())
            .navigationTitle("Field Navigation & GPX")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.ultraThinMaterial, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .onAppear {
                if !didSeedInitialDraft {
                    didSeedInitialDraft = true
                    prefillCoordinatesFromBestReference()
                }
            }
        }
    }

    // MARK: - GPS & Atomic GPX 1.1 Recorder Card

    private var gpsAndRecorderCard: some View {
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

    // MARK: - Units & Combined GPX 1.1 ShareLink Card

    private var exportAndUnitsCard: some View {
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

    // MARK: - Pin Offline Waypoint Form

    private var pinWaypointCard: some View {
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

    private func prefillCoordinatesFromBestReference() {
        if let place = model.selectedPlace {
            draftWaypointName = place.name
            draftWaypointCategory = WaypointCategory.inferred(from: place.category)
            draftLatitudeText = String(format: "%.6f", place.latitude)
            draftLongitudeText = String(format: "%.6f", place.longitude)
        } else if let fix = model.locationManager.currentFix {
            draftLatitudeText = String(format: "%.6f", fix.coordinate.latitude)
            draftLongitudeText = String(format: "%.6f", fix.coordinate.longitude)
        } else if let bounds = model.installedPack?.manifest.map.bounds {
            draftLatitudeText = String(format: "%.6f", bounds.centerLatitude)
            draftLongitudeText = String(format: "%.6f", bounds.centerLongitude)
        }
    }

    // MARK: - Saved Waypoints Grid

    private var savedWaypointsSection: some View {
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

    // MARK: - Recorded GPX 1.1 Tracks Grid

    private var savedTracksSection: some View {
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
                    dismiss()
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
