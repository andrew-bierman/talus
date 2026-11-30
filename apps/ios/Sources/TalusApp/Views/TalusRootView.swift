#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Primary offline field screen combining map canvas, transfer progress, place search, and rig connection controls.
public struct TalusRootView: View {
    @Bindable private var model: TalusAppModel

    public init(model: TalusAppModel) {
        self.model = model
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

                        VStack(spacing: 10) {
                            if let place = model.selectedPlace {
                                selectedPlaceOverlay(place)
                            }
                            attributionFooter(pack.manifest)
                        }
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
                    RigConnectionSheet(model: model)
                case .placeSearch:
                    PlaceSearchSheet(model: model)
                case .packIntegrity:
                    PackStatusSheet(model: model)
                }
            }
            .task {
                await model.onLaunch()
            }
        }
    }

    private var headerStatusStrip: some View {
        HStack(spacing: 10) {
            Label(
                model.rigBrowser.linkState.rawValue,
                systemImage: model.rigBrowser.linkState == .offline ? "airplane" : "wifi"
            )
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(
                model.rigBrowser.linkState == .offline
                    ? TalusTheme.trailEarth.opacity(0.16)
                    : TalusTheme.pine.opacity(0.15),
                in: Capsule()
            )
            .foregroundStyle(TalusTheme.slateInk)

            if let pack = model.installedPack {
                Label(
                    "\(pack.manifest.places.count) offline places",
                    systemImage: "mappin.and.ellipse"
                )
                .font(.caption)
                .foregroundStyle(.secondary)
            } else {
                Text("No verified trip pack installed")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Spacer()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(.thinMaterial)
    }

    private var emptyPackOnboarding: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Label("Offline Overlanding Library", systemImage: "map.fill")
                    .font(.headline)
                    .foregroundStyle(TalusTheme.pine)

                Text("Connect to your Talus appliance over vehicle or cabin Wi-Fi to stage and verify a regional PMTiles map and SQLite place index. Once verified, maps and place search work with all radios off.")
                    .font(.body)
                    .foregroundStyle(TalusTheme.slateInk)

                VStack(alignment: .leading, spacing: 10) {
                    onboardingStep(number: "1", text: "Join the Talus LAN or hotspot (`talus.local:8090`).")
                    onboardingStep(number: "2", text: "Download and verify `map.pmtiles` + `search.sqlite` via resumable HTTP Range.")
                    onboardingStep(number: "3", text: "Explore offline with zero WAN or rig dependency.")
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))

                Button {
                    model.activeSheet = .rigConnection
                } label: {
                    Label("Connect to Talus Rig", systemImage: "arrow.down.circle.fill")
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
            }
            .padding(24)
        }
    }

    private func onboardingStep(number: String, text: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(number)
                .font(.caption.bold())
                .foregroundStyle(.white)
                .frame(width: 22, height: 22)
                .background(TalusTheme.pine, in: Circle())
            Text(text)
                .font(.subheadline)
                .foregroundStyle(TalusTheme.slateInk)
        }
    }

    private func selectedPlaceOverlay(_ place: Place) -> some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(place.name)
                    .font(.headline)
                    .foregroundStyle(TalusTheme.slateInk)
                HStack(spacing: 8) {
                    if !place.category.isEmpty {
                        Text(place.category.capitalized)
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(TalusTheme.pine.opacity(0.15), in: Capsule())
                    }
                    Text(String(format: "%.5f, %.5f", place.latitude, place.longitude))
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
            }
            Spacer()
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
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
        .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
    }

    private func attributionFooter(_ manifest: TripPackManifest) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "info.circle")
                .font(.caption2)
            Text(manifest.combinedAttribution)
                .font(.caption2)
                .lineLimit(1)
            Spacer(minLength: 4)
            Text(manifest.map.license)
                .font(.caption2.weight(.medium))
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(.ultraThinMaterial, in: Capsule())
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
        }
        .padding(12)
        .background(Color.red.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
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
        }
        .padding(12)
        .background(TalusTheme.pine.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
    }
}
#endif
