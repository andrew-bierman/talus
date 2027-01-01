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

    private var onboardingColumns: [GridItem] {
        usesTwoColumnGrid
            ? [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)]
            : [GridItem(.flexible())]
    }

    public var body: some View {
        TalusAdaptiveSplitContainer(
            selection: $selectedSidebarTab,
            hasInstalledPack: model.installedPack != nil
        ) {
            sidebarContent
        } detail: {
            detailNavigationStack
        }
        .sheet(item: $model.activeSheet) { destination in
            switch destination {
            case .rigConnection:
                RigConnectionSheet(model: model, prefersTwoColumns: usesTwoColumnGrid)
                    .talusPresentationSizing(layoutPolicy)
            case .placeSearch:
                PlaceSearchSheet(model: model)
                    .talusPresentationSizing(layoutPolicy)
            case .packIntegrity:
                PackStatusSheet(model: model, prefersTwoColumns: usesTwoColumnGrid)
                    .talusPresentationSizing(layoutPolicy)
            case .fieldNavigation:
                FieldNavigationSheet(model: model, prefersTwoColumns: usesTwoColumnGrid)
                    .talusPresentationSizing(layoutPolicy)
            case .gpxImport:
                GPXImportSheet(model: model)
                    .talusPresentationSizing(layoutPolicy)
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
            #if os(macOS)
                // The plain style below shrinks the hit area to the label without this.
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            #endif
        }
        #if os(macOS)
        // A bordered button keeps its own tint, which is unreadable on the selected row.
        .buttonStyle(.plain)
        #endif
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
                                TalusSelectedWaypointOverlay(model: model, waypoint: waypoint)
                            } else if let place = model.selectedPlace {
                                TalusSelectedPlaceOverlay(model: model, place: place)
                            }
                            TalusAttributionFooter(manifest: pack.manifest) {
                                model.activeSheet = .packIntegrity
                            }
                        }
                        .frame(maxWidth: layoutPolicy.overlayMaxWidth ?? .infinity)
                        .padding(.horizontal, 20)
                        .padding(.bottom, 12)
                    }
                } else {
                    TalusEmptyPackOnboardingView(
                        onboardingColumns: onboardingColumns,
                        maxWidth: layoutPolicy.onboardingMaxWidth,
                        onConnectRig: { model.activeSheet = .rigConnection },
                        onTrySample: model.sampleRegionURL == nil ? nil : {
                            Task { await model.installSampleRegion() }
                        },
                        isInstallingSample: model.isInstallingSample
                    )
                }
            }
            .talusSafeAreaBar(edge: .top, spacing: 0) {
                TalusRootStatusStrip(model: model)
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
}

#endif
