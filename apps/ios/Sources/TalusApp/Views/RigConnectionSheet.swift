#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Sheet for Bonjour `talus.local` discovery, manual URL fallback, `/api/library` inspection, and pack download.
public struct RigConnectionSheet: View {
    @Bindable private var model: TalusAppModel
    @Environment(\.dismiss) private var dismiss

    public init(model: TalusAppModel) {
        self.model = model
    }

    public var body: some View {
        NavigationStack {
            Form {
                Section {
                    if model.rigBrowser.discoveredRigs.isEmpty {
                        HStack(spacing: 10) {
                            ProgressView()
                                .controlSize(.small)
                            Text("Listening for `talus.local` via Bonjour (`_http._tcp`)…")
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
                                            .font(.body.weight(.medium))
                                        Text(rig.suggestedURL)
                                            .font(.caption.monospaced())
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if model.rigAddress == rig.suggestedURL {
                                        Image(systemName: "checkmark.circle.fill")
                                            .foregroundStyle(TalusTheme.pine)
                                    }
                                }
                            }
                        }
                    }

                    HStack(spacing: 8) {
                        Button("Use talus.local") {
                            model.rigAddress = TalusAppBuildInfo.defaultRigAddress
                            model.customManifestURL = ""
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)

                        Button("Simulator 127.0.0.1") {
                            model.rigAddress = TalusAppBuildInfo.simulatorLoopbackAddress
                            model.customManifestURL = ""
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }
                } header: {
                    Text("Local Rig Discovery")
                } footer: {
                    Text(
                        model.rigBrowser.browseNote
                            ?? "Mobile hotspots often filter multicast mDNS. Enter the rig's LAN IP (for example http://192.168.4.1:8090) when Bonjour does not resolve."
                    )
                }

                Section("Appliance Connection") {
                    TextField("Rig base URL (http://talus.local:8090)", text: $model.rigAddress)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                        #endif

                    TextField("Optional manifest URL override", text: $model.customManifestURL)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                        #endif

                    Button {
                        Task { await model.probeRig() }
                    } label: {
                        HStack {
                            Text("Check Rig Readiness (`/health` & `/api/library`)")
                            Spacer()
                            if model.isCheckingRig {
                                ProgressView()
                                    .controlSize(.small)
                            }
                        }
                    }
                    .disabled(model.rigAddress.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.isCheckingRig)
                }

                if let inventory = model.rigInventory {
                    Section("Rig Inventory") {
                        LabeledContent("Health", value: model.rigHealth?.status ?? "unknown")
                        LabeledContent("Installed Archives", value: "\(inventory.entries.count)")
                        if !inventory.services.isEmpty {
                            LabeledContent(
                                "Services",
                                value: inventory.services.keys.sorted().joined(separator: ", ")
                            )
                        }
                        ForEach(inventory.entries) { entry in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(entry.title)
                                    .font(.subheadline.weight(.medium))
                                Text("\(ByteCountFormatter.string(fromByteCount: entry.bytes, countStyle: .file)) · \(entry.license)")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }

                Section {
                    LabeledContent("Resolved Manifest") {
                        Text(model.effectiveManifestURLString)
                            .font(.caption.monospaced())
                            .multilineTextAlignment(.trailing)
                    }

                    Button {
                        model.startOrResumePackDownload()
                    } label: {
                        Label(
                            model.hasResumableTransfer ? "Resume Trip Pack Download" : "Download & Verify Trip Pack",
                            systemImage: "arrow.down.doc.fill"
                        )
                        .font(.headline)
                    }
                    .disabled(model.isTransferring)
                } header: {
                    Text("Trip Pack Transfer")
                } footer: {
                    Text("Downloads stage in a `.partial` directory using `If-Match` and HTTP `Range` headers, and only replace the active pack after full SHA-256 verification.")
                }
            }
            .navigationTitle("Connect to Rig")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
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
}
#endif
