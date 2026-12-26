#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Primary offline field screen combining map canvas, GPS puck, GPX track/waypoint HUD, transfer progress, place search, and rig connection controls.
/// Adapts across compact iPhone, iPhone Duo (outer/inner display & fold), iPad, and macOS via `NavigationSplitView` and size-class-driven two-column reflow.
public struct TalusRootView: View {
    @Bindable private var model: TalusAppModel
    @State private var selectedSidebarTab: TalusAdaptiveTab? = .map
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    #endif
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    public init(model: TalusAppModel) {
        self.model = model
    }

    private var layoutPolicy: TalusAdaptiveLayoutPolicy {
        #if os(iOS)
        TalusAdaptiveLayoutPolicy(
            horizontalSizeClass: TalusLayoutSizeClass(horizontalSizeClass),
            verticalSizeClass: TalusLayoutSizeClass(verticalSizeClass),
            dynamicTypeIsAccessibility: dynamicTypeSize.isAccessibilitySize
        )
        #else
        TalusAdaptiveLayoutPolicy(
            horizontalSizeClass: .regular,
            verticalSizeClass: .regular,
            dynamicTypeIsAccessibility: dynamicTypeSize.isAccessibilitySize
        )
        #endif
    }

    private var usesTwoColumnGrid: Bool {
        layoutPolicy.usesTwoColumnReflow
    }

    /// Modal and form sheets use `.presentationSizing(.form)` on regular width (Duo inner display, iPad, Mac)
    /// and keep their compact iPhone sheet presentation untouched.
    private var usesModalFormSheetSizing: Bool {
        layoutPolicy.usesSplitNavigation
    }

    private var onboardingColumns: [GridItem] {
        usesTwoColumnGrid
            ? [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)]
            : [GridItem(.flexible())]
    }

    public var body: some View {
        TalusAdaptiveSplitContainer(selection: $selectedSidebarTab) {
            sidebarContent
        } detail: {
            detailNavigationStack
        }
        .sheet(item: $model.activeSheet) { destination in
            switch destination {
            case .rigConnection:
                RigConnectionSheet(model: model, prefersTwoColumns: usesTwoColumnGrid)
                    .talusModalSheetSizing(isRegularWidth: usesModalFormSheetSizing)
            case .placeSearch:
                PlaceSearchSheet(model: model)
                    .talusModalSheetSizing(isRegularWidth: usesModalFormSheetSizing)
            case .packIntegrity:
                PackStatusSheet(model: model, prefersTwoColumns: usesTwoColumnGrid)
                    .talusModalSheetSizing(isRegularWidth: usesModalFormSheetSizing)
            case .fieldNavigation:
                FieldNavigationSheet(model: model, prefersTwoColumns: usesTwoColumnGrid)
                    .talusModalSheetSizing(isRegularWidth: usesModalFormSheetSizing)
            case .gpxImport:
                GPXImportSheet(model: model)
                    .talusModalSheetSizing(isRegularWidth: usesModalFormSheetSizing)
            }
        }
        .onOpenURL { url in
            guard url.isFileURL else { return }
            Task { await model.openGPXFile(url) }
        }
        // Opening a file on the Mac would otherwise make a second window.
        .handlesExternalEvents(preferring: ["*"], allowing: ["*"])
        .talusAnnouncesNotices(of: model)
        .task {
            await model.onLaunch()
        }
    }

    private var sidebarContent: some View {
        List(selection: $selectedSidebarTab) {
            Section("Field") {
                sidebarButton(for: .map) {
                    selectedSidebarTab = .map
                }

                if TalusAdaptiveTab.navigation.isAvailable(
                    hasInstalledPack: model.installedPack != nil,
                    installedPackCount: model.installedPacks.count
                ) {
                    sidebarButton(for: .navigation) {
                        model.activeSheet = .fieldNavigation
                    }
                }

                if TalusAdaptiveTab.search.isAvailable(
                    hasInstalledPack: model.installedPack != nil,
                    installedPackCount: model.installedPacks.count
                ) {
                    sidebarButton(for: .search) {
                        model.activeSheet = .placeSearch
                    }
                }
            }

            Section("Library & Rig") {
                if TalusAdaptiveTab.packs.isAvailable(
                    hasInstalledPack: model.installedPack != nil,
                    installedPackCount: model.installedPacks.count
                ) {
                    sidebarButton(for: .packs) {
                        model.activeSheet = .packIntegrity
                    }
                }

                sidebarButton(for: .rig) {
                    model.activeSheet = .rigConnection
                }
            }
        }
        .navigationTitle("Talus")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }

    private func sidebarButton(for tab: TalusAdaptiveTab, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(tab.title, systemImage: tab.systemImage)
        }
        .tag(tab)
    }

    private var detailNavigationStack: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if model.isTransferring || model.hasResumableTransfer {
                    PackTransferBannerView(model: model, context: "root")
                        .padding(.horizontal, 16)
                        .padding(.top, 10)
                }

                TalusNoticeView(model: model, context: "root")

                if let pack = model.installedPack {
                    OfflineMapView(
                        pack: pack,
                        selectedPlace: model.selectedPlace,
                        waypoints: model.waypoints,
                        selectedWaypoint: model.selectedWaypoint,
                        tracks: model.mapTracks,
                        gpsFix: model.locationManager.currentFix,
                        showsHardwareUserLocation: model.locationManager.isUpdatingLocation
                            && model.locationManager.authorizationSummary.isAuthorized,
                        focusRequest: model.mapFocusRequest,
                        onRender: { model.recordMapRender(featuresByLayer: $0) }
                    )
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .padding(12)
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        VStack(spacing: 8) {
                            if let following = model.following {
                                FollowPanel(
                                    following: following,
                                    units: model.distanceUnits,
                                    isRecording: model.activeRecordingTrack != nil,
                                    isReceivingFixes: model.locationManager.isReceivingFixes,
                                    onReverse: { model.reverseFollowing() },
                                    onStop: { model.stopFollowing() }
                                )
                            }
                            if let waypoint = model.selectedWaypoint {
                                selectedWaypointOverlay(waypoint)
                            } else if let place = model.selectedPlace {
                                selectedPlaceOverlay(place)
                            }
                            attributionFooter(pack.manifest)
                        }
                        .frame(maxWidth: layoutPolicy.overlayMaxWidth ?? .infinity)
                        .padding(.horizontal, 20)
                        .padding(.bottom, 12)
                    }
                } else {
                    emptyPackOnboarding
                }
            }
            .talusSafeAreaBar(edge: .top, spacing: 0) {
                headerStatusStrip
            }
            .background(TalusTheme.parchment.ignoresSafeArea())
            .navigationTitle(model.installedPack?.manifest.map.title ?? "Talus")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.ultraThinMaterial, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            #endif
            .toolbar {
                ToolbarItemGroup(placement: .primaryAction) {
                    if model.installedPack != nil {
                        Button {
                            model.activeSheet = .fieldNavigation
                        } label: {
                            Label("Field Navigation", systemImage: "location.north.line")
                        }
                        .help("Field Navigation")
                        .accessibilityIdentifier("toolbar.navigation")

                        Button {
                            model.activeSheet = .placeSearch
                        } label: {
                            Label("Search Places", systemImage: "magnifyingglass")
                        }
                        .help("Search Places")
                        .accessibilityIdentifier("toolbar.search")

                        Button {
                            model.activeSheet = .packIntegrity
                        } label: {
                            Label("Packs & Integrity", systemImage: "checkmark.shield")
                        }
                        .help("Packs & Integrity")
                        .accessibilityIdentifier("toolbar.packs")
                    } else if !model.installedPacks.isEmpty {
                        Button {
                            model.activeSheet = .packIntegrity
                        } label: {
                            Label("Offline Packs", systemImage: "square.stack.3d.up")
                        }
                        .help("Offline Packs")
                        .accessibilityIdentifier("toolbar.packs")
                    }

                    Button {
                        model.activeSheet = .rigConnection
                    } label: {
                        Label("Connect Rig", systemImage: "antenna.radiowaves.left.and.right")
                    }
                    .help("Connect to Rig")
                    .accessibilityIdentifier("toolbar.connectRig")
                }
            }
        }
    }

    private var linkStateSymbol: String {
        switch model.rigBrowser.linkState {
        case .offline: "airplane"
        case .wiredOrLoopback: "network"
        case .cellular: "antenna.radiowaves.left.and.right"
        case .localWiFi, .unknown: "wifi"
        }
    }

    private var headerStatusStrip: some View {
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
                        ByteCountFormatter.string(fromByteCount: pack.manifest.totalBytes, countStyle: .file),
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

    private var emptyPackOnboarding: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("Offline Field Library")
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(TalusTheme.slateInk)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("root.emptyState")

                Text("Download regional PMTiles basemaps and SQLite place indexes from your Talus appliance over local Wi-Fi. After SHA-256 verification, maps, search, GPS track recording, and waypoints run on device without internet or server access.")
                    .font(.body)
                    .foregroundStyle(TalusTheme.slateInk)

                LazyVGrid(columns: onboardingColumns, alignment: .leading, spacing: 12) {
                    onboardingCard(
                        icon: "wifi",
                        title: "Connect on Local Wi-Fi",
                        detail: "Discover talus.local via Bonjour or enter the rig's LAN IP when hotspots filter multicast."
                    )
                    onboardingCard(
                        icon: "arrow.down.doc",
                        title: "Stage with HTTP Range",
                        detail: "Interrupted transfers keep partial bytes and resume with If-Match and Content-Range checks."
                    )
                    onboardingCard(
                        icon: "checkmark.shield",
                        title: "Switch Packs Offline",
                        detail: "Store multiple regional trip packs on device and switch active coverage atomically."
                    )
                    onboardingCard(
                        icon: "location.north.line",
                        title: "Record GPX & Waypoints",
                        detail: "Follow your live GPS puck, read true bearing to waypoints, and export GPX 1.1 tracks offline."
                    )
                }

                Button {
                    model.activeSheet = .rigConnection
                } label: {
                    Label("Connect to Talus Rig", systemImage: "antenna.radiowaves.left.and.right")
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("root.connectRig")
            }
            .frame(maxWidth: layoutPolicy.onboardingMaxWidth, alignment: .leading)
            .padding(24)
            .frame(maxWidth: .infinity)
        }
    }

    private func onboardingCard(icon: String, title: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(title, systemImage: icon)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(TalusTheme.slateInk)
            Text(detail)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }

    private func selectedPlaceOverlay(_ place: Place) -> some View {
        let target = GeoCoordinate(latitude: place.latitude, longitude: place.longitude)
        let navReadout = model.distanceAndBearingReadout(to: target)

        return HStack(alignment: .center, spacing: 10) {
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
                        Text(String(format: "%.5f, %.5f", place.latitude, place.longitude))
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

    private func selectedWaypointOverlay(_ waypoint: FieldWaypoint) -> some View {
        let navReadout = model.distanceAndBearingReadout(to: waypoint.coordinate)

        return HStack(alignment: .center, spacing: 10) {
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
                        Text(String(format: "%.5f, %.5f", waypoint.latitude, waypoint.longitude))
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

    private func attributionFooter(_ manifest: TripPackManifest) -> some View {
        Button {
            model.activeSheet = .packIntegrity
        } label: {
            attributionFooterLabel(manifest)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Map credits: \(manifest.combinedAttribution), \(manifest.map.license)")
        .accessibilityHint("Shows pack details and attribution")
    }

    private func attributionFooterLabel(_ manifest: TripPackManifest) -> some View {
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
}

private extension View {
    /// Applies form sizing to modal/form sheets on regular width while leaving compact iPhone presentation as-is.
    @ViewBuilder
    func talusModalSheetSizing(isRegularWidth: Bool) -> some View {
        if isRegularWidth {
            presentationSizing(.form)
        } else {
            self
        }
    }
}
#endif
