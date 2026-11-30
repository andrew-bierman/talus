#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Inline progress banner for active or paused HTTP Range transfers.
public struct PackTransferBannerView: View {
    @Bindable private var model: TalusAppModel

    public init(model: TalusAppModel) {
        self.model = model
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label(
                    model.isTransferring ? "Staging Trip Pack…" : "Trip Pack Paused",
                    systemImage: model.isTransferring ? "arrow.down.circle" : "pause.circle"
                )
                .font(.subheadline.weight(.semibold))

                Spacer()

                if model.isTransferring {
                    Button("Pause") {
                        model.pausePackDownload()
                    }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                } else if model.hasResumableTransfer {
                    Button("Resume") {
                        model.startOrResumePackDownload()
                    }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                }
            }

            if let progress = model.transferProgress {
                ProgressView(value: progress.fractionCompleted)
                HStack {
                    Text(progress.currentFile)
                        .font(.caption.monospaced())
                    Spacer()
                    Text(
                        "\(ByteCountFormatter.string(fromByteCount: progress.completedBytes, countStyle: .file)) / \(ByteCountFormatter.string(fromByteCount: progress.totalBytes, countStyle: .file))"
                    )
                    .font(.caption.monospacedDigit())
                }
                .foregroundStyle(.secondary)
            } else if model.isTransferring {
                ProgressView()
                    .controlSize(.small)
            }
        }
        .padding(12)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
    }
}

/// Detailed Trip Pack Integrity, Checksum, Coverage, and Attribution sheet.
public struct PackStatusSheet: View {
    @Bindable private var model: TalusAppModel
    @Environment(\.dismiss) private var dismiss
    @State private var isVerifying = false

    public init(model: TalusAppModel) {
        self.model = model
    }

    public var body: some View {
        NavigationStack {
            List {
                if let pack = model.installedPack {
                    Section("Active Verified Pack") {
                        LabeledContent("Title", value: pack.manifest.map.title)
                        LabeledContent("Manifest Version", value: "v\(pack.manifest.version)")
                        LabeledContent("Pack Digest", value: String(pack.versionID.prefix(16)) + "…")
                        LabeledContent(
                            "Total Size",
                            value: ByteCountFormatter.string(fromByteCount: pack.manifest.totalBytes, countStyle: .file)
                        )
                        if let bounds = pack.manifest.map.bounds {
                            LabeledContent(
                                "Coverage (WGS84)",
                                value: String(
                                    format: "[%.2f, %.2f, %.2f, %.2f]",
                                    bounds.west,
                                    bounds.south,
                                    bounds.east,
                                    bounds.north
                                )
                            )
                        }
                    }

                    Section("Artifacts & SHA-256 Digests") {
                        ForEach(pack.manifest.files, id: \.name) { file in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text(file.name)
                                        .font(.subheadline.monospaced().weight(.medium))
                                    Spacer()
                                    Text(ByteCountFormatter.string(fromByteCount: file.bytes, countStyle: .file))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Text(file.sha256)
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.secondary)
                                    .textSelection(.enabled)
                            }
                            .padding(.vertical, 2)
                        }
                    }

                    Section("On-Device Integrity Check") {
                        if let report = model.integrityReport {
                            LabeledContent("SHA-256 Match", value: "Verified (\(report.verifiedByteCount) bytes)")
                            if let header = report.pmtilesHeader {
                                LabeledContent(
                                    "PMTiles Header",
                                    value: "v\(header.specVersion) · z\(header.minZoom)–z\(header.maxZoom)"
                                )
                            }
                            LabeledContent("SQLite quick_check", value: report.sqliteQuickCheckOK ? "ok" : "failed")
                        }

                        Button {
                            isVerifying = true
                            Task {
                                await model.runDeepIntegrityVerification()
                                isVerifying = false
                            }
                        } label: {
                            HStack {
                                Label("Re-Verify On-Disk Checksums & SQLite", systemImage: "checkmark.shield.fill")
                                Spacer()
                                if isVerifying {
                                    ProgressView()
                                        .controlSize(.small)
                                }
                            }
                        }
                        .disabled(isVerifying)
                    }

                    Section("Data Rights & Attribution") {
                        LabeledContent("Basemap Credit", value: pack.manifest.map.attribution)
                        LabeledContent("Basemap License", value: pack.manifest.map.license)
                        LabeledContent("Basemap Source", value: pack.manifest.map.source)
                        LabeledContent("Places Credit", value: pack.manifest.places.attribution)
                        LabeledContent("Places License", value: pack.manifest.places.license)
                        LabeledContent("Places Source", value: pack.manifest.places.source)
                        LabeledContent("Indexed Places", value: "\(pack.manifest.places.count)")
                    }
                } else {
                    Text("No verified trip pack is currently active.")
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("Pack & Attribution")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
#endif
