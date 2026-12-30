#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Sheet for Bonjour `talus.local` discovery, manual URL fallback, `/api/library` inspection, and pack download.
public struct RigConnectionSheet: View {
    @Bindable private var model: TalusAppModel
    private let prefersTwoColumnsOverride: Bool?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    private struct ConnectionPreset: Identifiable {
        let id: String
        let label: String
        let url: String
    }

    private static let presets: [ConnectionPreset] = fieldPresets + loopbackPresets

    private static let fieldPresets: [ConnectionPreset] = [
        ConnectionPreset(id: "mdns", label: "talus.local", url: TalusAppBuildInfo.defaultRigAddress),
        ConnectionPreset(id: "hotspot", label: "Hotspot 192.168.4.1", url: TalusAppBuildInfo.hotspotGatewayAddress),
        ConnectionPreset(id: "lan", label: "LAN 192.168.1.10", url: TalusAppBuildInfo.cabinLanAddress),
    ]

    // On a real phone 127.0.0.1 is the phone itself, which never runs the rig.
    #if os(macOS)
    private static let loopbackPresets = [
        ConnectionPreset(id: "loopback", label: "This Mac 127.0.0.1", url: TalusAppBuildInfo.simulatorLoopbackAddress),
    ]
    #elseif targetEnvironment(simulator)
    private static let loopbackPresets = [
        ConnectionPreset(id: "loopback", label: "Simulator 127.0.0.1", url: TalusAppBuildInfo.simulatorLoopbackAddress),
    ]
    #else
    private static let loopbackPresets: [ConnectionPreset] = []
    #endif

    public init(model: TalusAppModel, prefersTwoColumns: Bool? = nil) {
        self.model = model
        self.prefersTwoColumnsOverride = prefersTwoColumns
    }

    private var layoutPolicy: TalusAdaptiveLayoutPolicy {
        #if os(iOS)
        TalusAdaptiveLayoutPolicy(
            horizontalSizeClass: TalusLayoutSizeClass(horizontalSizeClass),
            verticalSizeClass: .regular,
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
        if let prefersTwoColumnsOverride {
            return prefersTwoColumnsOverride
        }
        return layoutPolicy.usesTwoColumnReflow
    }

    private var archiveGridColumns: [GridItem] {
        [GridItem(.flexible())]
    }

    public var body: some View {
        NavigationStack {
            Group {
                if usesTwoColumnGrid {
                    twoPaneContent
                } else {
                    unifiedScrollContent
                }
            }
            .background(TalusTheme.parchment.ignoresSafeArea())
            .talusSheetNotice(model)
            .navigationTitle("Connect to Rig")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.ultraThinMaterial, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                        .keyboardShortcut(.cancelAction)
                        .accessibilityIdentifier("sheet.close")
                }
            }
            .talusToolbarVerticalBehaviorDisabled()
            .onAppear {
                model.rigBrowser.startBonjourDiscovery()
            }
            .onDisappear {
                model.rigBrowser.stopBonjourDiscovery()
            }
        }
        .talusSheetFrame()
    }

    @ViewBuilder
    private var twoPaneContent: some View {
        #if os(iOS) && compiler(>=6.4)
        if #available(iOS 27.1, *) {
            ArrangementView {
                connectionSetupPane
            } secondary: {
                libraryAndTransferPane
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
            connectionSetupPane
            Divider()
            libraryAndTransferPane
        }
    }

    private var connectionSetupPane: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                discoveryCard
                connectionFormCard
            }
            .padding(16)
        }
    }

    private var libraryAndTransferPane: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if let inventory = model.rigInventory {
                    rigInventorySection(inventory)
                }

                transferCard
            }
            .padding(16)
        }
    }

    private var unifiedScrollContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                discoveryCard
                connectionFormCard

                if let inventory = model.rigInventory {
                    rigInventorySection(inventory)
                }

                transferCard
            }
            .padding(16)
        }
    }

    private var discoveryBadgeTitle: String {
        if !model.rigBrowser.discoveredRigs.isEmpty {
            return "\(model.rigBrowser.discoveredRigs.count) found"
        }
        return model.rigBrowser.isBrowsing ? "Scanning" : "Not scanning"
    }

    private var discoveryCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Local Rig Discovery")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                TalusBadge(
                    discoveryBadgeTitle,
                    systemImage: "dot.radiowaves.left.and.right",
                    monospaced: true
                )
            }

            if model.rigBrowser.discoveredRigs.isEmpty, model.rigBrowser.isBrowsing {
                HStack(spacing: 10) {
                    ProgressView()
                        .controlSize(.small)
                    Text("Listening for talus.local via Bonjour (_http._tcp).")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            } else {
                ForEach(model.rigBrowser.discoveredRigs) { rig in
                    Button {
                        model.rigAddress = rig.suggestedURL
                        model.customManifestURL = ""
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(rig.name)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(.primary)
                                Text(rig.suggestedURL)
                                    .font(.caption.monospaced())
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if model.rigAddress == rig.suggestedURL {
                                TalusBadge("Selected", systemImage: "checkmark", isEmphasized: true)
                            }
                        }
                        .padding(10)
                        .background(TalusTheme.glassTint, in: RoundedRectangle(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(model.rigAddress == rig.suggestedURL ? .isSelected : [])
                }
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(Self.presets) { preset in
                        let isSelected = model.rigAddress == preset.url && model.customManifestURL.isEmpty
                        Button {
                            model.rigAddress = preset.url
                            model.customManifestURL = ""
                        } label: {
                            Text(preset.label)
                                .font(.caption.weight(.medium))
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
            }

            Text(
                model.rigBrowser.browseNote
                    ?? "Phone hotspots often block multicast mDNS. Pick a preset or enter the rig's LAN IP directly when Bonjour does not answer."
            )
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .padding(14)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }

    private var connectionFormCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Appliance Endpoint")
                .font(.subheadline.weight(.semibold))

            TextField("Rig base URL (http://talus.local:8090)", text: $model.rigAddress)
                .textFieldStyle(.roundedBorder)
                .submitLabel(.go)
                .onSubmit { Task { await model.probeRig() } }
                .accessibilityLabel("Rig base URL")
                .accessibilityIdentifier("rig.address")
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .keyboardType(.URL)
                #endif

            TextField("Optional manifest URL override", text: $model.customManifestURL)
                .textFieldStyle(.roundedBorder)
                .accessibilityLabel("Manifest URL override, optional")
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .keyboardType(.URL)
                #endif

            Button {
                Task { await model.probeRig() }
            } label: {
                HStack {
                    Label("Check Rig Readiness", systemImage: "network")
                    Spacer()
                    if model.isCheckingRig {
                        ProgressView()
                            .controlSize(.small)
                    }
                }
            }
            .buttonStyle(.bordered)
            .disabled(model.rigAddress.allSatisfy(\.isWhitespace) || model.isCheckingRig)
            .accessibilityIdentifier("rig.check")
        }
        .padding(14)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }

    private func rigInventorySection(_ inventory: LibraryInventory) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Text("Rig Library")
                    .font(.subheadline.weight(.semibold))
                    .accessibilityIdentifier("rig.library")
                Spacer()
                TalusBadge(
                    model.rigHealth?.status ?? "unknown",
                    systemImage: "checkmark.circle",
                    isEmphasized: model.rigHealth?.isReady == true
                )
                TalusBadge("\(inventory.entries.count) archives", monospaced: true)
            }

            if !inventory.services.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(inventory.services.keys.sorted(), id: \.self) { service in
                            TalusBadge(service)
                        }
                    }
                }
            }

            LazyVGrid(columns: archiveGridColumns, spacing: 12) {
                ForEach(inventory.entries) { entry in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(entry.title)
                            .font(.subheadline.weight(.medium))
                            .lineLimit(1)
                        TalusBadgeRow {
                            TalusBadge(
                                TalusFormatting.fileBytes(entry.bytes),
                                monospaced: true
                            )
                            TalusBadge(entry.license)
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12)
                            .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
                    )
                }
            }
        }
    }

    private var hasDownloadAddress: Bool {
        !model.rigAddress.allSatisfy(\.isWhitespace) || !model.customManifestURL.allSatisfy(\.isWhitespace)
    }

    private var transferCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Trip Pack Transfer")
                .font(.subheadline.weight(.semibold))

            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text("Manifest URL")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Spacer()
                    TalusCopyButton(model.effectiveManifestURLString, accessibilityLabel: "Copy manifest URL")
                }
                Text(model.effectiveManifestURLString)
                    .font(.caption.monospaced())
                    .textSelection(.enabled)
            }

            // The root view's progress banner is hidden behind this sheet.
            if model.isTransferring || model.hasResumableTransfer {
                PackTransferBannerView(model: model, context: "sheet")
            }

            Button {
                model.startOrResumePackDownload()
            } label: {
                Label(
                    model.hasResumableTransfer ? "Resume Trip Pack Download" : "Download & Verify Trip Pack",
                    systemImage: "arrow.down.doc.fill"
                )
                .font(.headline)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
            }
            .buttonStyle(.borderedProminent)
            .disabled(model.isTransferring || !hasDownloadAddress)
            .accessibilityIdentifier("rig.download")

            if model.transferNeedsSpace {
                // The active pack cannot be removed, so the pack list helps only when others are stored.
                if model.installedPacks.contains(where: { $0.versionID != model.installedPack?.versionID }) {
                    Button {
                        model.activeSheet = .packIntegrity
                    } label: {
                        Label("Remove Stored Packs", systemImage: "externaldrive.badge.minus")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("rig.managePacks")
                } else {
                    Text("Free up space in this device's storage settings, then try again.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            Text("Files stage in a .partial directory with If-Match and HTTP Range headers, and activate only after SHA-256 verification.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(14)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }
}
#endif
