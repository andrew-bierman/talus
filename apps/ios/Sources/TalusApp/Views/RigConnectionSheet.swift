#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Sheet for Bonjour `talus.local` discovery, manual URL fallback, `/api/library` inspection, and pack download.
public struct RigConnectionSheet: View {
    @Bindable private var model: TalusAppModel
    private let prefersTwoColumnsOverride: Bool?
    @Environment(\.dismiss) private var dismiss
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    private struct ConnectionPreset: Identifiable {
        let id: String
        let label: String
        let url: String
    }

    private static let presets: [ConnectionPreset] = [
        ConnectionPreset(id: "mdns", label: "talus.local", url: TalusAppBuildInfo.defaultRigAddress),
        ConnectionPreset(id: "hotspot", label: "Hotspot 192.168.4.1", url: TalusAppBuildInfo.hotspotGatewayAddress),
        ConnectionPreset(id: "lan", label: "LAN 192.168.1.10", url: TalusAppBuildInfo.cabinLanAddress),
        ConnectionPreset(id: "loopback", label: "Simulator 127.0.0.1", url: TalusAppBuildInfo.simulatorLoopbackAddress),
    ]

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

    private var archiveGridColumns: [GridItem] {
        usesTwoColumnGrid
            ? [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)]
            : [GridItem(.flexible())]
    }

    public var body: some View {
        NavigationStack {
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
            .background(TalusTheme.parchment.ignoresSafeArea())
            .navigationTitle("Connect to Rig")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.ultraThinMaterial, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .onAppear {
                model.rigBrowser.startBonjourDiscovery()
            }
            .onDisappear {
                model.rigBrowser.stopBonjourDiscovery()
            }
        }
    }

    private var discoveryCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Local Rig Discovery")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                TalusBadge(
                    model.rigBrowser.discoveredRigs.isEmpty ? "Scanning" : "\(model.rigBrowser.discoveredRigs.count) found",
                    systemImage: "dot.radiowaves.left.and.right",
                    monospaced: true
                )
            }

            if model.rigBrowser.discoveredRigs.isEmpty {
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
                        }
                        .buttonStyle(.plain)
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
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .keyboardType(.URL)
                #endif

            TextField("Optional manifest URL override", text: $model.customManifestURL)
                .textFieldStyle(.roundedBorder)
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
            .disabled(model.rigAddress.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.isCheckingRig)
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
                        HStack(spacing: 6) {
                            TalusBadge(
                                ByteCountFormatter.string(fromByteCount: entry.bytes, countStyle: .file),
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

    private var transferCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Trip Pack Transfer")
                .font(.subheadline.weight(.semibold))

            VStack(alignment: .leading, spacing: 4) {
                Text("Manifest URL")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Text(model.effectiveManifestURLString)
                    .font(.caption.monospaced())
                    .textSelection(.enabled)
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
            .disabled(model.isTransferring)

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
