#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Primary offline field screen combining map canvas, transfer progress, place search, and rig connection controls.
public struct TalusRootView: View {
    @Bindable private var model: TalusAppModel
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    public init(model: TalusAppModel) {
        self.model = model
    }

    private var usesTwoColumnGrid: Bool {
        #if os(iOS)
        horizontalSizeClass == .regular
        #else
        true
        #endif
    }

    private var onboardingColumns: [GridItem] {
        usesTwoColumnGrid
            ? [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)]
            : [GridItem(.flexible())]
    }

    public var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                headerStatusStrip

                if model.isTransferring || model.hasResumableTransfer {
                    PackTransferBannerView(model: model)
                        .padding(.horizontal, 16)
                        .padding(.top, 10)
                }

                if let errorMessage = model.errorMessage {
                    errorBanner(errorMessage)
                        .padding(.horizontal, 16)
                        .padding(.top, 10)
                } else if let statusBanner = model.statusBanner {
                    infoBanner(statusBanner)
                        .padding(.horizontal, 16)
                        .padding(.top, 10)
                }

                if let pack = model.installedPack {
                    ZStack(alignment: .bottom) {
                        OfflineMapView(
                            pack: pack,
                            selectedPlace: model.selectedPlace
                        )
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .padding(12)

                        VStack(spacing: 8) {
                            if let place = model.selectedPlace {
                                selectedPlaceOverlay(place)
                            }
                            attributionFooter(pack.manifest)
                        }
                        .frame(maxWidth: usesTwoColumnGrid ? 640 : .infinity)
                        .padding(.horizontal, 20)
                        .padding(.bottom, 20)
                    }
                } else {
                    emptyPackOnboarding
                }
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
                            model.activeSheet = .placeSearch
                        } label: {
                            Label("Search Places", systemImage: "magnifyingglass")
                        }

                        Button {
                            model.activeSheet = .packIntegrity
                        } label: {
                            Label("Pack Integrity", systemImage: "checkmark.shield")
                        }
                    }

                    Button {
                        model.activeSheet = .rigConnection
                    } label: {
                        Label("Connect Rig", systemImage: "antenna.radiowaves.left.and.right")
                    }
                }
            }
            .sheet(item: $model.activeSheet) { destination in
                switch destination {
                case .rigConnection:
                    RigConnectionSheet(model: model, prefersTwoColumns: usesTwoColumnGrid)
                        .presentationSizing(.page)
                case .placeSearch:
                    PlaceSearchSheet(model: model)
                case .packIntegrity:
                    PackStatusSheet(model: model, prefersTwoColumns: usesTwoColumnGrid)
                        .presentationSizing(.page)
                }
            }
            .task {
                await model.onLaunch()
            }
        }
    }

    private var headerStatusStrip: some View {
        HStack(spacing: 8) {
            TalusBadge(
                model.rigBrowser.linkState.rawValue,
                systemImage: model.rigBrowser.linkState == .offline ? "airplane" : "wifi",
                isEmphasized: model.rigBrowser.linkState != .offline
            )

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
            } else {
                Text("No verified pack on device")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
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

                Text("Download a regional PMTiles basemap and SQLite place index from your Talus appliance over local Wi-Fi. After SHA-256 verification, maps and search run on device without internet or server access.")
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
                        title: "Verify Before Activation",
                        detail: "Talus checks every SHA-256 digest before replacing an active pack."
                    )
                    onboardingCard(
                        icon: "airplane",
                        title: "Navigate Offline",
                        detail: "Pan vector maps and query the FTS5 and R-Tree place index with all radios off."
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
            }
            .frame(maxWidth: 760, alignment: .leading)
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
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(place.name)
                    .font(.headline)
                    .foregroundStyle(TalusTheme.slateInk)
                    .lineLimit(1)
                HStack(spacing: 8) {
                    if !place.category.isEmpty {
                        TalusBadge(place.category.capitalized, isEmphasized: true)
                    }
                    Text(String(format: "%.5f, %.5f", place.latitude, place.longitude))
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
            Spacer(minLength: 4)
            Button {
                model.selectedPlace = nil
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.title3)
                    .foregroundStyle(.secondary)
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

    private func attributionFooter(_ manifest: TripPackManifest) -> some View {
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
        .onTapGesture {
            model.activeSheet = .packIntegrity
        }
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
            Text(message)
                .font(.footnote)
                .foregroundStyle(.primary)
            Spacer()
            Button("Dismiss") {
                model.errorMessage = nil
            }
            .font(.footnote.weight(.semibold))
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
        }
        .padding(12)
        .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(Color.red.opacity(0.18), lineWidth: 1)
        )
    }

    private func infoBanner(_ message: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(TalusTheme.pine)
            Text(message)
                .font(.footnote)
            Spacer()
            Button("OK") {
                model.statusBanner = nil
            }
            .font(.footnote.weight(.semibold))
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
        }
        .padding(12)
        .background(TalusTheme.activeChipFill, in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }
}
#endif
