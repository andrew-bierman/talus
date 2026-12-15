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
                    model.isTransferring ? "Staging Trip Pack" : "Trip Pack Paused",
                    systemImage: model.isTransferring ? "arrow.down.circle" : "pause.circle"
                )
                .font(.subheadline.weight(.semibold))

                Spacer()

                if model.isTransferring {
                    Button("Pause") {
                        model.pausePackDownload()
                    }
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                } else if model.hasResumableTransfer {
                    Button("Resume") {
                        model.startOrResumePackDownload()
                    }
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                }
            }

            if let progress = model.transferProgress {
                ProgressView(value: progress.fractionCompleted)
                HStack {
                    Text(progress.currentFile)
                        .font(.caption.monospaced())
                        .lineLimit(1)
                    Spacer()
                    TalusBadge(
                        "\(ByteCountFormatter.string(fromByteCount: progress.completedBytes, countStyle: .file)) / \(ByteCountFormatter.string(fromByteCount: progress.totalBytes, countStyle: .file))",
                        monospaced: true
                    )
                }
            } else if model.isTransferring {
                ProgressView()
                    .controlSize(.small)
            }
        }
        .padding(12)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }
}

/// Multi-Pack Switcher, Trip Pack Integrity, Checksum, Coverage, and Attribution sheet with 2-column iPad/Mac grids.
public struct PackStatusSheet: View {
    @Bindable private var model: TalusAppModel
    private let prefersTwoColumnsOverride: Bool?
    @Environment(\.dismiss) private var dismiss
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif
    @State private var isVerifying = false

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
                    if let pack = model.installedPack {
                        LazyVGrid(columns: cardGridColumns, spacing: 12) {
                            packSummaryCard(pack)
                            integrityCard
                        }
                    }

                    if model.installedPacks.count > 1 || (model.installedPack == nil && !model.installedPacks.isEmpty) {
                        installedPacksSwitcherSection
                    }

                    if let pack = model.installedPack {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Artifacts & SHA-256 Digests")
                                .font(.subheadline.weight(.semibold))

                            LazyVGrid(columns: cardGridColumns, spacing: 12) {
                                ForEach(pack.manifest.files, id: \.name) { file in
                                    artifactCard(file)
                                }
                            }
                        }

                        VStack(alignment: .leading, spacing: 10) {
                            Text("Data Rights & Attribution")
                                .font(.subheadline.weight(.semibold))

                            LazyVGrid(columns: cardGridColumns, spacing: 12) {
                                attributionCard(
                                    heading: "Basemap",
                                    credit: pack.manifest.map.attribution,
                                    license: pack.manifest.map.license,
                                    source: pack.manifest.map.source
                                )
                                attributionCard(
                                    heading: "Places (\(pack.manifest.places.count))",
                                    credit: pack.manifest.places.attribution,
                                    license: pack.manifest.places.license,
                                    source: pack.manifest.places.source
                                )
                            }
                        }
                    } else if model.installedPacks.isEmpty {
                        Text("No verified trip pack is active.")
                            .foregroundStyle(.secondary)
                            .padding(8)
                    }
                }
                .padding(16)
            }
            .background(TalusTheme.parchment.ignoresSafeArea())
            .navigationTitle(model.installedPacks.count > 1 ? "Offline Packs & Integrity" : "Pack & Attribution")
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
        }
    }

    private var installedPacksSwitcherSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Installed Offline Packs")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                TalusBadge("\(model.installedPacks.count) on device", systemImage: "internaldrive", monospaced: true)
            }

            LazyVGrid(columns: cardGridColumns, spacing: 12) {
                ForEach(model.installedPacks) { candidate in
                    installedPackCard(candidate)
                }
            }
        }
    }

    private func installedPackCard(_ candidate: InstalledPack) -> some View {
        let isActive = model.installedPack?.versionID == candidate.versionID

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(candidate.manifest.map.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(TalusTheme.slateInk)
                    .lineLimit(1)
                Spacer()
                if isActive {
                    TalusBadge("Active", systemImage: "checkmark.circle.fill", isEmphasized: true)
                } else {
                    TalusBadge("Stored")
                }
            }

            HStack(spacing: 6) {
                TalusBadge(
                    ByteCountFormatter.string(fromByteCount: candidate.manifest.totalBytes, countStyle: .file),
                    monospaced: true
                )
                TalusBadge("\(candidate.manifest.places.count) places", monospaced: true)
                TalusBadge(String(candidate.versionID.prefix(10)), monospaced: true)
            }

            if !isActive {
                HStack(spacing: 8) {
                    Button {
                        Task { await model.switchActivePack(to: candidate.versionID) }
                    } label: {
                        Label("Activate Pack", systemImage: "arrow.triangle.2.circlepath")
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)

                    Spacer()

                    Button(role: .destructive) {
                        Task { await model.deleteInstalledPack(versionID: candidate.versionID) }
                    } label: {
                        Label("Remove", systemImage: "trash")
                            .font(.caption.weight(.medium))
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(
                    isActive ? TalusTheme.pine.opacity(0.32) : TalusTheme.glassStroke,
                    lineWidth: 1
                )
        )
    }

    private func packSummaryCard(_ pack: InstalledPack) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Active Verified Pack")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                TalusBadge("v\(pack.manifest.version)", isEmphasized: true, monospaced: true)
            }

            Text(pack.manifest.map.title)
                .font(.headline)
                .foregroundStyle(TalusTheme.slateInk)

            HStack(spacing: 6) {
                TalusBadge(
                    ByteCountFormatter.string(fromByteCount: pack.manifest.totalBytes, countStyle: .file),
                    monospaced: true
                )
                TalusBadge("\(pack.manifest.places.count) places", monospaced: true)
            }

            LabeledContent("Pack Digest") {
                Text(String(pack.versionID.prefix(16)) + "…")
                    .font(.caption.monospaced())
            }
            .font(.caption)

            if let bounds = pack.manifest.map.bounds {
                LabeledContent("Coverage (WGS84)") {
                    Text(
                        String(
                            format: "[%.2f, %.2f, %.2f, %.2f]",
                            bounds.west,
                            bounds.south,
                            bounds.east,
                            bounds.north
                        )
                    )
                    .font(.caption.monospacedDigit())
                }
                .font(.caption)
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

    private var integrityCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("On-Device Integrity")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                if let report = model.integrityReport {
                    TalusBadge(
                        report.sqliteQuickCheckOK ? "Verified" : "Failed",
                        systemImage: report.sqliteQuickCheckOK ? "checkmark.shield" : "xmark.shield",
                        isEmphasized: report.sqliteQuickCheckOK
                    )
                }
            }

            if let report = model.integrityReport {
                HStack(spacing: 6) {
                    if let header = report.pmtilesHeader {
                        TalusBadge("PMTiles v\(header.specVersion) · z\(header.minZoom)–z\(header.maxZoom)", monospaced: true)
                    }
                    TalusBadge("SQLite \(report.sqliteQuickCheckOK ? "ok" : "error")")
                }
                Text("Verified \(ByteCountFormatter.string(fromByteCount: report.verifiedByteCount, countStyle: .file)) across all staged pack files.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                Text("Recompute SHA-256 digests, validate the 127-byte PMTiles v3 header, and run SQLite quick_check.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Spacer(minLength: 4)

            Button {
                isVerifying = true
                Task {
                    await model.runDeepIntegrityVerification()
                    isVerifying = false
                }
            } label: {
                HStack {
                    Label("Re-Verify Checksums & SQLite", systemImage: "checkmark.shield.fill")
                    Spacer()
                    if isVerifying {
                        ProgressView()
                            .controlSize(.small)
                    }
                }
            }
            .buttonStyle(.bordered)
            .disabled(isVerifying)
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }

    private func artifactCard(_ file: PackFile) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(file.name)
                    .font(.subheadline.monospaced().weight(.medium))
                    .lineLimit(1)
                Spacer()
                TalusBadge(
                    ByteCountFormatter.string(fromByteCount: file.bytes, countStyle: .file),
                    monospaced: true
                )
            }
            Text(file.sha256)
                .font(.caption2.monospaced())
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
                .lineLimit(2)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }

    private func attributionCard(heading: String, credit: String, license: String, source: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(heading)
                    .font(.subheadline.weight(.medium))
                Spacer()
                TalusBadge(license)
            }
            Text(credit)
                .font(.footnote)
                .foregroundStyle(.primary)
            Text(source)
                .font(.caption.monospaced())
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }
}
#endif
