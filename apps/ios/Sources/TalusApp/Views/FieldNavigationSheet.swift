#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore
import UniformTypeIdentifiers
#if os(iOS)
import UIKit
#endif

/// Offline GPS puck status, atomic GPX 1.1 track recorder/viewer with `ShareLink` export,
/// and 6-category waypoint pinning with live distance & true bearing readouts.
public struct FieldNavigationSheet: View {
    @Bindable private var model: TalusAppModel
    private let prefersTwoColumnsOverride: Bool?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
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
    @State private var pendingDeletion: PendingDeletion?
    @State private var isChoosingFile = false
    #if os(macOS)
    @State private var fileToSave: (document: GPXFileDocument, name: String)?
    #endif
    @State private var foldDivision: TalusFoldDivision?
    @State private var waypointFilterQuery = ""
    @State private var waypointFilterCategory: WaypointCategory?
    @State private var trackFilterQuery = ""

    private static let gpxTypes: [UTType] = [UTType(importedAs: "com.topografix.gpx"), .xml]

    private enum PendingDeletion {
        case waypoint(FieldWaypoint)
        case track(GPXTrack)

        var name: String {
            switch self {
            case .waypoint(let waypoint): waypoint.name
            case .track(let track): track.name
            }
        }
    }

    public init(model: TalusAppModel, prefersTwoColumns: Bool? = nil) {
        self.model = model
        self.prefersTwoColumnsOverride = prefersTwoColumns
    }

    private var layoutPolicy: TalusAdaptiveLayoutPolicy {
        #if os(iOS)
        return TalusAdaptiveLayoutPolicy(
            horizontalSizeClass: TalusLayoutSizeClass(horizontalSizeClass),
            verticalSizeClass: .regular,
            dynamicTypeIsAccessibility: dynamicTypeSize.isAccessibilitySize
        )
        #else
        return TalusAdaptiveLayoutPolicy(
            horizontalSizeClass: .regular,
            verticalSizeClass: .regular,
            dynamicTypeIsAccessibility: dynamicTypeSize.isAccessibilitySize
        )
        #endif
    }

    private var hasSavedNavigationItems: Bool {
        !model.waypoints.isEmpty || !model.savedTracks.isEmpty
    }

    private var usesTwoColumnGrid: Bool {
        if let prefersTwoColumnsOverride {
            return prefersTwoColumnsOverride
        }
        return layoutPolicy.usesTwoColumnReflow
    }

    private var usesTwoPaneSplit: Bool {
        if let prefersTwoColumnsOverride {
            return prefersTwoColumnsOverride && hasSavedNavigationItems
        }
        return layoutPolicy.usesTwoColumnReflow && hasSavedNavigationItems
    }

    private var readableSheetMaxWidth: Double? {
        layoutPolicy.usesTwoColumnReflow ? 1040 : nil
    }

    private var cardGridColumns: [GridItem] {
        usesTwoColumnGrid
            ? [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)]
            : [GridItem(.flexible())]
    }

    private var activeFoldGutter: CGFloat {
        guard usesTwoColumnGrid, let foldDivision, foldDivision.isActive else { return 0 }
        return CGFloat(foldDivision.gutterWidth(baseSpacing: 12))
    }

    @ViewBuilder
    private func adaptiveCardGrid<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        if activeFoldGutter > 0 {
            TalusTwoColumnReflowLayout(columns: 2, spacing: 12, foldGutterWidth: activeFoldGutter) {
                content()
            }
        } else {
            LazyVGrid(columns: cardGridColumns, spacing: 12) {
                content()
            }
        }
    }

    public var body: some View {
        NavigationStack {
            Group {
                if usesTwoPaneSplit {
                    twoPaneContent
                } else {
                    unifiedScrollContent
                }
            }
            .background(TalusTheme.parchment.ignoresSafeArea())
            .talusSheetNotice(model)
            .alert(
                "Delete \(pendingDeletion?.name ?? "item")?",
                isPresented: Binding(
                    get: { pendingDeletion != nil },
                    set: { if !$0 { pendingDeletion = nil } }
                ),
                presenting: pendingDeletion
            ) { deletion in
                Button("Delete", role: .destructive) {
                    Task {
                        switch deletion {
                        case .waypoint(let waypoint):
                            await model.deleteWaypoint(id: waypoint.id)
                        case .track(let track):
                            await model.deleteTrack(id: track.id)
                        }
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: { _ in
                Text("This is the only copy unless you exported it as GPX. It cannot be undone.")
            }
            .fileImporter(isPresented: $isChoosingFile, allowedContentTypes: Self.gpxTypes) { result in
                switch result {
                case .success(let url): Task { await model.openGPXFile(url) }
                case .failure(let error): model.errorMessage = error.localizedDescription
                }
            }
            #if os(macOS)
            // On its own view: a second file dialog modifier on the importer's view can stop one of them opening.
            .background {
                Color.clear.fileExporter(
                    isPresented: Binding(get: { fileToSave != nil }, set: { if !$0 { fileToSave = nil } }),
                    document: fileToSave?.document,
                    contentType: Self.gpxTypes[0],
                    defaultFilename: fileToSave?.name
                ) { result in
                    switch result {
                    case .success(let url): model.statusBanner = "Saved \(url.lastPathComponent)"
                    case .failure(let error): model.errorMessage = error.localizedDescription
                    }
                }
            }
            #endif
            .navigationTitle("Field Navigation & GPX")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.ultraThinMaterial, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                        .keyboardShortcut(.cancelAction)
                        .accessibilityIdentifier("sheet.close")
                }
            }
            .talusToolbarVerticalBehaviorDisabled()
            .onAppear {
                if !didSeedInitialDraft {
                    didSeedInitialDraft = true
                    prefillCoordinatesFromBestReference()
                }
            }
        }
        .talusSheetFrame()
    }

    @ViewBuilder
    private var twoPaneContent: some View {
        #if os(iOS) && compiler(>=6.4)
        if #available(iOS 27.1, *) {
            ArrangementView {
                controlsScrollPane
            } secondary: {
                savedLogsScrollPane
            }
            .arrangementViewStyle(.split)
        } else {
            fallbackTwoPaneHStack
        }
        #else
        fallbackTwoPaneHStack
        #endif
    }

    private var fallbackTwoPaneHStack: some View {
        HStack(alignment: .top, spacing: 0) {
            controlsScrollPane
            Divider()
            savedLogsScrollPane
        }
    }

    private var controlsScrollPane: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                gpsAndRecorderCard
                exportAndUnitsCard
                pinWaypointCard
            }
            .padding(16)
        }
    }

    private var savedLogsScrollPane: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if !model.waypoints.isEmpty {
                    savedWaypointsSection
                }
                if !model.savedTracks.isEmpty {
                    savedTracksSection
                }
            }
            .padding(16)
        }
    }

    private var unifiedScrollContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                adaptiveCardGrid {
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
            .frame(
                maxWidth: activeFoldGutter > 0 ? .infinity : (readableSheetMaxWidth ?? .infinity),
                alignment: .leading
            )
            .frame(maxWidth: .infinity)
            .padding(16)
        }
        #if os(iOS) && compiler(>=6.4)
        .modifier(DuoFoldDivisionModifier { division in
            foldDivision = division
        })
        #endif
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
                TalusBadgeRow {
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
            }

            if let locationError = model.locationManager.lastLocationError {
                Text(locationError)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                if model.locationManager.authorizationSummary == .denied, let settingsURL = Self.locationSettingsURL {
                    Link("Open Location Settings", destination: settingsURL)
                        .font(.caption.weight(.semibold))
                }
            } else if model.locationManager.currentFix == nil {
                Text("Hardware GPS works with all radios off. Enable location to show your live puck and record GPX 1.1 tracks.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if let active = model.activeRecordingTrack {
                VStack(alignment: .leading, spacing: 8) {
                    Text(active.name)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(TalusTheme.slateInk)

                    TalusBadgeRow {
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

                    if active.points.isEmpty {
                        Text("Waiting for the first GPS fix. Move to open sky if this takes more than a minute.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    #if os(iOS)
                    Text("Recording goes on while the screen is locked or another app is open.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    #endif

                    Button {
                        model.followBack()
                    } label: {
                        Label("Follow Back to the Start", systemImage: "arrow.uturn.backward")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .disabled(active.points.isEmpty)
                    .accessibilityIdentifier("navigation.followBack")

                    Button {
                        Task { await model.stopTrackRecording() }
                    } label: {
                        Label("Finish & Save GPX 1.1", systemImage: "stop.circle.fill")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(model.isChangingRecording)
                    .accessibilityIdentifier("navigation.finishRecording")
                }
            } else {
                TextField("Optional track title (e.g. Ridge Traverse)", text: $draftTrackTitle)
                    .textFieldStyle(.roundedBorder)

                // Large text sizes make the pair wider than the card, which would push Record off screen.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { gpsAndRecordButtons }
                    VStack(alignment: .leading, spacing: 8) { gpsAndRecordButtons }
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

    @ViewBuilder private var gpsAndRecordButtons: some View {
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
            Task {
                if await model.startTrackRecording(name: draftTrackTitle) {
                    draftTrackTitle = ""
                }
            }
        } label: {
            Label("Record GPX Track", systemImage: "record.circle")
                .font(.caption.weight(.semibold))
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
        }
        .buttonStyle(.borderedProminent)
        .disabled(model.isChangingRecording)
        .accessibilityIdentifier("navigation.record")
    }

    private static var locationSettingsURL: URL? {
        #if os(iOS)
        return URL(string: UIApplication.openSettingsURLString)
        #else
        return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices")
        #endif
    }

    #if os(macOS)
    private func save(_ source: URL, as name: String) {
        do {
            fileToSave = (GPXFileDocument(data: try Data(contentsOf: source)), name)
        } catch {
            model.errorMessage = "Could not prepare the GPX export. \(error.localizedDescription)"
        }
    }
    #endif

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

            Text("A power cut loses at most the last 30 seconds of a recording. Saved waypoints and tracks stay whole.")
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
                #if os(macOS)
                // The Mac share menu has no "save to a file", so the sheet offers its own.
                Button {
                    save(exportURL, as: "talus-field-export")
                } label: {
                    Label("Save All to File…", systemImage: "folder")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("navigation.saveGPX")
                #endif
            } else {
                Text("Pin a waypoint or record a track to enable offline GPX 1.1 file export.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Button {
                isChoosingFile = true
            } label: {
                Label("Import GPX File", systemImage: "square.and.arrow.down")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("navigation.importGPX")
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
                            .talusHitTarget()
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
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
                .accessibilityIdentifier("waypoint.name")

            let coordinatePairLayout = dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(spacing: 8))
                : AnyLayout(HStackLayout(spacing: 8))
            coordinatePairLayout {
                TextField("Latitude", text: $draftLatitudeText)
                    .accessibilityIdentifier("waypoint.latitude")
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

            if parsedDraftCoordinate == nil, !(draftLatitudeText + draftLongitudeText).isEmpty {
                Text("Enter decimal degrees with a period: latitude from -90 to 90, longitude from -180 to 180.")
                    .font(.caption)
                    .foregroundStyle(.red)
            }

            TextField("Field notes (optional)", text: $draftWaypointNotes)
                .textFieldStyle(.roundedBorder)

            Button {
                guard let coord = parsedDraftCoordinate else { return }
                let resolvedName = draftWaypointName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    ? "\(draftWaypointCategory.displayTitle) Pin"
                    : draftWaypointName
                let elevation = gpsElevation(at: coord)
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
            .disabled(parsedDraftCoordinate == nil || model.isSavingWaypoint)
            .accessibilityIdentifier("waypoint.save")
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

    /// The GPS elevation, but only for a waypoint placed where the device is; elsewhere it would be wrong.
    private func gpsElevation(at coordinate: GeoCoordinate) -> Double? {
        guard let fix = model.locationManager.freshFix,
              GeoMath.distanceMeters(from: fix.coordinate, to: coordinate) <= 25
        else {
            return nil
        }
        return fix.coordinate.elevationMeters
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
        let hasFilter = !waypointFilterQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || waypointFilterCategory != nil
        let filteredWaypoints = FieldCollectionFilter.filterWaypoints(
            model.waypoints,
            query: waypointFilterQuery,
            category: waypointFilterCategory
        )
        let categoryCounts = FieldCollectionFilter.countWaypointsByCategory(model.waypoints)

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Saved Waypoints")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                TalusBadge(
                    hasFilter ? "\(filteredWaypoints.count)/\(model.waypoints.count)" : "\(model.waypoints.count)",
                    monospaced: true
                )
            }

            if model.waypoints.count > 1 || hasFilter {
                collectionFilterField(
                    placeholder: "Filter pins by name or note…",
                    text: $waypointFilterQuery,
                    identifier: "field.waypoints.filter"
                )

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        let allSelected = waypointFilterCategory == nil
                        Button {
                            waypointFilterCategory = nil
                        } label: {
                            Text("All (\(model.waypoints.count))")
                                .font(.caption.weight(.medium))
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                                .foregroundStyle(allSelected ? TalusTheme.pine : .primary)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(
                                    allSelected ? TalusTheme.activeChipFill : TalusTheme.glassTint,
                                    in: Capsule()
                                )
                                .overlay(
                                    Capsule()
                                        .strokeBorder(
                                            allSelected ? TalusTheme.pine.opacity(0.35) : TalusTheme.glassStroke,
                                            lineWidth: 1
                                        )
                                )
                                .talusHitTarget()
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(allSelected ? .isSelected : [])

                        ForEach(WaypointCategory.allCases) { category in
                            let count = categoryCounts[category, default: 0]
                            if count > 0 || waypointFilterCategory == category {
                                let isSelected = waypointFilterCategory == category
                                Button {
                                    waypointFilterCategory = isSelected ? nil : category
                                } label: {
                                    Label("\(category.displayTitle) (\(count))", systemImage: category.systemImageName)
                                        .font(.caption.weight(.medium))
                                        .lineLimit(1)
                                        .fixedSize(horizontal: true, vertical: false)
                                        .foregroundStyle(isSelected ? TalusTheme.pine : .primary)
                                        .padding(.horizontal, 10)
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
                                        .talusHitTarget()
                                }
                                .buttonStyle(.plain)
                                .accessibilityAddTraits(isSelected ? .isSelected : [])
                            }
                        }
                    }
                    .padding(.vertical, 2)
                }
            }

            if filteredWaypoints.isEmpty && hasFilter {
                HStack {
                    Text("No waypoints match your filter.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("Clear Filter") {
                        waypointFilterQuery = ""
                        waypointFilterCategory = nil
                    }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
                .padding(12)
                .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
            } else if usesTwoPaneSplit {
                LazyVStack(spacing: 12) {
                    ForEach(filteredWaypoints) { waypoint in
                        waypointCard(waypoint)
                    }
                }
            } else {
                adaptiveCardGrid {
                    ForEach(filteredWaypoints) { waypoint in
                        waypointCard(waypoint)
                    }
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
                    pendingDeletion = .waypoint(waypoint)
                } label: {
                    Image(systemName: "trash")
                        .font(.caption)
                        .frame(minWidth: 24, minHeight: 28)
                }
                .buttonStyle(.bordered)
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
        let hasFilter = !trackFilterQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let filteredTracks = FieldCollectionFilter.filterTracks(model.savedTracks, query: trackFilterQuery)

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Saved GPX 1.1 Tracks")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                TalusBadge(
                    hasFilter ? "\(filteredTracks.count)/\(model.savedTracks.count)" : "\(model.savedTracks.count)",
                    monospaced: true
                )
            }

            if model.savedTracks.count > 1 || hasFilter {
                collectionFilterField(
                    placeholder: "Filter saved tracks…",
                    text: $trackFilterQuery,
                    identifier: "field.tracks.filter"
                )
            }

            if filteredTracks.isEmpty && hasFilter {
                HStack {
                    Text("No tracks match \"\(trackFilterQuery.trimmingCharacters(in: .whitespacesAndNewlines))\".")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("Clear Filter") {
                        trackFilterQuery = ""
                    }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
                .padding(12)
                .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
            } else if usesTwoPaneSplit {
                LazyVStack(spacing: 12) {
                    ForEach(filteredTracks) { track in
                        trackCard(track)
                    }
                }
            } else {
                adaptiveCardGrid {
                    ForEach(filteredTracks) { track in
                        trackCard(track)
                    }
                }
            }
        }
    }

    private func collectionFilterField(
        placeholder: String,
        text: Binding<String>,
        identifier: String
    ) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.caption)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            TextField(placeholder, text: text)
                .font(.subheadline)
                .autocorrectionDisabled()
                .accessibilityIdentifier(identifier)
            if !text.wrappedValue.isEmpty {
                Button {
                    text.wrappedValue = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(.secondary)
                        .talusHitTarget()
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear filter")
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }

    private func trackCard(_ track: GPXTrack) -> some View {
        let isDisplayed = model.mapTracks.contains { $0.id == track.id }
        let isFollowed = model.following?.track.id == track.id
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

            Button {
                if isFollowed { model.stopFollowing() } else { model.follow(track) }
            } label: {
                Label(isFollowed ? "Stop Following" : "Follow", systemImage: "point.topleft.down.to.point.bottomright.curvepath")
                    .font(.caption.weight(.semibold))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .disabled(track.points.isEmpty)
            .accessibilityLabel("\(isFollowed ? "Stop following" : "Follow") \(track.name)")

            HStack(spacing: 8) {
                Button {
                    model.focusTrack(track)
                } label: {
                    Label("Show on Map", systemImage: "map")
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(!model.canShowOnMap(track))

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

                #if os(macOS)
                Button {
                    save(shareURL, as: track.name)
                } label: {
                    Label("Save…", systemImage: "folder")
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .accessibilityLabel("Save \(track.name) to a file")
                #endif

                Spacer()

                Button(role: .destructive) {
                    pendingDeletion = .track(track)
                } label: {
                    Image(systemName: "trash")
                        .font(.caption)
                        .frame(minWidth: 24, minHeight: 28)
                }
                .buttonStyle(.bordered)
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
#if os(macOS)
/// The bytes of an exported GPX file, handed to the save panel.
private struct GPXFileDocument: FileDocument {
    static let readableContentTypes = [UTType(importedAs: "com.topografix.gpx")]
    let data: Data

    init(data: Data) { self.data = data }

    init(configuration: ReadConfiguration) throws {
        data = configuration.file.regularFileContents ?? Data()
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}
#endif
#endif
