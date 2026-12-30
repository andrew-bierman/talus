#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Inline progress banner for active or paused HTTP Range transfers.
public struct PackTransferBannerView: View {
    private let model: TalusAppModel
    /// Prefix for accessibility identifiers, telling the root copy from the copy in a sheet.
    private let context: String
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(model: TalusAppModel, context: String = "root") {
        self.model = model
        self.context = context
    }

    private var title: String {
        guard model.isTransferring else { return "Trip Pack Paused" }
        if model.isPausingTransfer { return "Pausing Trip Pack" }
        // Hashing a large pack takes a while after the last byte arrives.
        if let progress = model.transferProgress, progress.completedBytes >= progress.totalBytes {
            return "Verifying Trip Pack"
        }
        return "Staging Trip Pack"
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label(
                    title,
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
                    .disabled(model.isPausingTransfer)
                    .accessibilityLabel("Pause trip pack download")
                    .accessibilityIdentifier("\(context).transfer.pause")
                } else if model.hasResumableTransfer {
                    Button("Resume") {
                        model.resumePackDownload()
                    }
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .buttonStyle(.borderedProminent)
                    .accessibilityLabel("Resume trip pack download")
                    .accessibilityIdentifier("\(context).transfer.resume")
                }
            }

            if let progress = model.transferProgress {
                ProgressView(value: progress.fractionCompleted)
                    .accessibilityLabel("Trip pack download")
                ViewThatFits(in: .horizontal) {
                    HStack {
                        progressFileLabel(progress)
                        Spacer()
                        progressBytesBadge(progress)
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        progressFileLabel(progress)
                        progressBytesBadge(progress)
                    }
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

    private func progressFileLabel(_ progress: TransferProgress) -> some View {
        Text(progress.currentFile)
            .font(.caption.monospaced())
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
    }

    private func progressBytesBadge(_ progress: TransferProgress) -> some View {
        TalusBadge(
            "\(TalusFormatting.fileBytes(progress.completedBytes)) / \(TalusFormatting.fileBytes(progress.totalBytes))",
            monospaced: true
        )
        .contentTransition(reduceMotion ? .identity : .numericText())
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("\(context).transfer.bytes")
    }
}

/// Multi-Pack Switcher, Trip Pack Integrity, Checksum, Coverage, and Attribution sheet with 2-column iPad/Mac/Duo grids.
public struct PackStatusSheet: View {
    @Bindable private var model: TalusAppModel
    private let prefersTwoColumnsOverride: Bool?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif
    @State private var packPendingRemoval: InstalledPack?
    @State private var foldDivision: TalusFoldDivision?

    public init(model: TalusAppModel, prefersTwoColumns: Bool? = nil) {
        self.model = model
        self.prefersTwoColumnsOverride = prefersTwoColumns
    }

    private var layoutPolicy: TalusSheetLayoutPolicy {
        #if os(iOS)
        TalusSheetLayoutPolicy(
            horizontalSizeClass: TalusLayoutSizeClass(horizontalSizeClass),
            dynamicTypeIsAccessibility: dynamicTypeSize.isAccessibilitySize
        )
        #else
        TalusSheetLayoutPolicy(
            horizontalSizeClass: .regular,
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
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let pack = model.installedPack {
                        adaptiveCardGrid {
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

                            adaptiveCardGrid {
                                ForEach(pack.manifest.files, id: \.name) { file in
                                    artifactCard(file)
                                }
                            }
                        }

                        VStack(alignment: .leading, spacing: 10) {
                            Text("Data Rights & Attribution")
                                .font(.subheadline.weight(.semibold))

                            adaptiveCardGrid {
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
                .frame(
                    maxWidth: activeFoldGutter > 0 ? .infinity : (layoutPolicy.readableSheetMaxWidth ?? .infinity),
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
            .background(TalusTheme.parchment.ignoresSafeArea())
            .talusSheetNotice(model)
            .alert(
                "Remove this offline pack?",
                isPresented: Binding(
                    get: { packPendingRemoval != nil },
                    set: { if !$0 { packPendingRemoval = nil } }
                ),
                presenting: packPendingRemoval
            ) { pack in
                Button("Remove", role: .destructive) {
                    Task { await model.deleteInstalledPack(versionID: pack.versionID) }
                }
                Button("Cancel", role: .cancel) {}
            } message: { pack in
                Text("\(pack.manifest.map.title) will be deleted from this device. Getting it back requires a connection to the rig.")
            }
            .navigationTitle(model.installedPacks.count > 1 ? "Offline Packs & Integrity" : "Pack & Attribution")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.ultraThinMaterial, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .keyboardShortcut(.cancelAction)
                        .accessibilityIdentifier("sheet.close")
                }
            }
        }
        .talusSheetFrame()
    }

    private var installedPacksSwitcherSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Installed Offline Packs")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                TalusBadge("\(model.installedPacks.count) on device", systemImage: "internaldrive", monospaced: true)
            }

            adaptiveCardGrid {
                ForEach(model.installedPacks) { candidate in
                    installedPackCard(candidate)
                }
            }
        }
    }

    private func installedPackCard(_ candidate: InstalledPack) -> some View {
        let isActive = model.installedPack?.versionID == candidate.versionID
        let isBusy = model.busyPackVersionID == candidate.versionID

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

            TalusBadgeRow {
                TalusBadge(
                    TalusFormatting.fileBytes(candidate.manifest.totalBytes),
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
                    .accessibilityLabel("Activate \(candidate.manifest.map.title)")

                    if isBusy {
                        ProgressView()
                            .controlSize(.small)
                    }

                    Spacer()

                    Button(role: .destructive) {
                        packPendingRemoval = candidate
                    } label: {
                        Label("Remove", systemImage: "trash")
                            .font(.caption.weight(.medium))
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityLabel("Remove \(candidate.manifest.map.title)")
                }
                .disabled(model.busyPackVersionID != nil)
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

            TalusBadgeRow {
                TalusBadge(
                    TalusFormatting.fileBytes(pack.manifest.totalBytes),
                    monospaced: true
                )
                TalusBadge("\(pack.manifest.places.count) places", monospaced: true)
            }

            LabeledContent("Pack Digest") {
                HStack(spacing: 4) {
                    Text(String(pack.versionID.prefix(16)) + "…")
                        .font(.caption.monospaced())
                    TalusCopyButton(pack.versionID, accessibilityLabel: "Copy pack SHA-256 digest")
                }
            }
            .font(.caption)

            if let bounds = pack.manifest.map.bounds {
                LabeledContent("Coverage (WGS84)") {
                    Text(
                        "[\(GeoMath.formatFixed(bounds.west, decimals: 2)), \(GeoMath.formatFixed(bounds.south, decimals: 2)), \(GeoMath.formatFixed(bounds.east, decimals: 2)), \(GeoMath.formatFixed(bounds.north, decimals: 2))]"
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
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("integrity.verified")
                } else if model.integrityFailure != nil {
                    TalusBadge("Failed", systemImage: "xmark.shield")
                }
            }

            if let report = model.integrityReport {
                TalusBadgeRow {
                    if let header = report.pmtilesHeader {
                        TalusBadge("PMTiles v\(header.specVersion) · z\(header.minZoom)–z\(header.maxZoom)", monospaced: true)
                    }
                    TalusBadge("SQLite \(report.sqliteQuickCheckOK ? "ok" : "error")")
                }
                Text("Verified \(TalusFormatting.fileBytes(report.verifiedByteCount)) across all staged pack files.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else if let failure = model.integrityFailure {
                Text("\(failure) Connect to the rig and download this pack again to repair it.")
                    .font(.caption)
                    .foregroundStyle(.red)
            } else {
                Text("Recompute SHA-256 digests, validate the 127-byte PMTiles v3 header, and run SQLite quick_check.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Spacer(minLength: 4)

            Button {
                Task { await model.runDeepIntegrityVerification() }
            } label: {
                HStack {
                    Label("Re-Verify Checksums & SQLite", systemImage: "checkmark.shield.fill")
                    Spacer()
                    if model.isVerifyingIntegrity {
                        ProgressView()
                            .controlSize(.small)
                    }
                }
            }
            .buttonStyle(.bordered)
            .disabled(model.isVerifyingIntegrity)
            .accessibilityIdentifier("integrity.verify")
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
                    TalusFormatting.fileBytes(file.bytes),
                    monospaced: true
                )
            }
            HStack(alignment: .top, spacing: 8) {
                Text(file.sha256)
                    .font(.caption2.monospaced())
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .lineLimit(2)
                Spacer(minLength: 4)
                TalusCopyButton(file.sha256, accessibilityLabel: "Copy \(file.name) SHA-256 digest")
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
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

#if os(iOS) && compiler(>=6.4)
struct DuoFoldDivisionModifier: ViewModifier {
    let onChangeDivision: @MainActor (TalusFoldDivision?) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 27.1, *) {
            content.onGeometryChange(for: TalusFoldDivision?.self) { proxy in
                let candidates = proxy.reservedRegions(kind: .division, options: .includeInactive).map { region in
                    TalusFoldDivision(
                        minX: region.frame.minX,
                        maxX: region.frame.maxX,
                        width: region.frame.width,
                        height: region.frame.height,
                        isActive: region.isActive
                    )
                }
                return TalusFoldDivision.verticalDivision(from: candidates)
            } action: { newValue in
                onChangeDivision(newValue)
            }
        } else {
            content
        }
    }
}
#endif
#endif
