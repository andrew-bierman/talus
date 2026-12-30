#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Offline FTS5 + R-Tree place search sheet with scrollable category chips and data attribution.
public struct PlaceSearchSheet: View {
    @Bindable private var model: TalusAppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    #endif
    @State private var selectedCategoryChip = "all"
    @State private var sheetDetent: PresentationDetent = .large
    @State private var lastSubmittedKey = ""

    private struct CategoryChip: Identifiable {
        let id: String
        let label: String
        let queryToken: String?
    }

    private static let categoryChips: [CategoryChip] = [
        CategoryChip(id: "all", label: "All Places", queryToken: nil),
        CategoryChip(id: "camp", label: "Camp", queryToken: "camp"),
        CategoryChip(id: "alpine", label: "Alpine", queryToken: "alpine"),
        CategoryChip(id: "pass", label: "Pass & Saddle", queryToken: "pass"),
        CategoryChip(id: "harbour", label: "Harbour & Lake", queryToken: "harbour"),
        CategoryChip(id: "town", label: "Town & Village", queryToken: "town"),
    ]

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

    /// Medium/large detents are for compact iPhone sheets; form sheets on regular displays size to content instead.
    private var usesCompactDetents: Bool {
        !layoutPolicy.usesFormSheetPresentation
    }

    public var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass")
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                        TextField("Town, trailhead, camp, pass, or hut", text: $model.searchQuery)
                            .autocorrectionDisabled()
                            .submitLabel(.search)
                            .onSubmit { submitSearch() }
                            .accessibilityIdentifier("search.field")
                        if !model.searchQuery.isEmpty {
                            Button {
                                model.searchQuery = ""
                                selectedCategoryChip = "all"
                                lastSubmittedKey = ""
                                Task { await model.executePlaceSearch() }
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .foregroundStyle(.secondary)
                                    .talusHitTarget()
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Clear search")
                        }
                        Button("Search") { submitSearch() }
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                        .disabled(
                            model.installedPack == nil
                                || model.searchQuery.allSatisfy(\.isWhitespace)
                        )
                    }

                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(Self.categoryChips) { chip in
                                let isSelected = selectedCategoryChip == chip.id
                                Button {
                                    selectCategory(chip)
                                } label: {
                                    Text(chip.label)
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
                        .padding(.vertical, 2)
                    }

                    Toggle("Limit to map coverage bounds (R-Tree)", isOn: $model.constrainSearchToBounds)
                        .font(.subheadline)
                        .onChange(of: model.constrainSearchToBounds) { _, _ in
                            if !model.searchQuery.allSatisfy(\.isWhitespace) {
                                submitSearch()
                            }
                        }
                } footer: {
                    if let pack = model.installedPack {
                        Text("\(pack.manifest.places.count) named point features indexed locally in search.sqlite.")
                    } else {
                        Text("No trip pack is active. Download or activate one to search its places.")
                    }
                }

                if model.isSearching && !model.hasExecutedSearch {
                    HStack(spacing: 10) {
                        ProgressView()
                            .controlSize(.small)
                        Text("Searching the installed pack…")
                            .foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                } else if model.hasExecutedSearch {
                    Section {
                        if model.searchResults.isEmpty {
                            Text(
                                model.constrainSearchToBounds
                                    ? "No matching places inside the map coverage. Turn off the coverage limit to search the whole index."
                                    : "No matching places in the installed pack."
                            )
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("search.noMatches")
                        } else {
                            let metadataLayout = dynamicTypeSize.isAccessibilitySize
                                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                                : AnyLayout(HStackLayout(spacing: 8))
                            ForEach(Array(model.searchResults.enumerated()), id: \.element.id) { index, place in
                                let navReadout = model.distanceAndBearingReadout(
                                    to: GeoCoordinate(latitude: place.latitude, longitude: place.longitude)
                                )
                                let formattedCoord = GeoMath.formatCoordinatePair(
                                    latitude: place.latitude,
                                    longitude: place.longitude,
                                    decimals: 4
                                )
                                Button {
                                    model.selectPlace(place)
                                } label: {
                                    HStack(spacing: 10) {
                                        TalusBadge("#\(index + 1)", monospaced: true)
                                        VStack(alignment: .leading, spacing: 4) {
                                            highlightedPlaceName(place.name)
                                                .font(.body.weight(.medium))
                                                .foregroundStyle(.primary)
                                                .lineLimit(2)
                                                .fixedSize(horizontal: false, vertical: true)
                                            metadataLayout {
                                                if !place.category.isEmpty {
                                                    TalusBadge(place.category.capitalized, isEmphasized: true)
                                                }
                                                if let navReadout {
                                                    TalusBadge(
                                                        navReadout,
                                                        systemImage: "location.north.fill",
                                                        monospaced: true
                                                    )
                                                } else {
                                                    Text(formattedCoord)
                                                        .font(.caption.monospacedDigit())
                                                        .foregroundStyle(.secondary)
                                                        .lineLimit(1)
                                                        .minimumScaleFactor(0.85)
                                                }
                                            }
                                            if navReadout != nil {
                                                Text(formattedCoord)
                                                    .font(.caption2.monospacedDigit())
                                                    .foregroundStyle(.secondary)
                                                    .lineLimit(1)
                                                    .minimumScaleFactor(0.85)
                                            }
                                        }
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        Image(systemName: "location.magnifyingglass")
                                            .foregroundStyle(TalusTheme.pine)
                                            .accessibilityHidden(true)
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityElement(children: .combine)
                                .accessibilityIdentifier("search.result.\(place.name)")
                            }
                        }
                    } header: {
                        HStack(spacing: 6) {
                            Text("Matches")
                            if model.isSearching {
                                ProgressView()
                                    .controlSize(.mini)
                            }
                            Spacer()
                            TalusBadge("\(model.searchResults.count)", monospaced: true)
                        }
                    }
                }

                if let pack = model.installedPack {
                    Section("Attribution & License") {
                        Text(pack.manifest.places.attribution)
                            .font(.footnote)
                        LabeledContent("License") {
                            TalusBadge(pack.manifest.places.license)
                        }
                        .font(.footnote)
                        LabeledContent("Source", value: pack.manifest.places.source)
                            .font(.caption)
                    }
                }
            }
            #if os(iOS)
            .listStyle(.insetGrouped)
            #endif
            .talusSheetNotice(model)
            .navigationTitle("Offline Place Search")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.ultraThinMaterial, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .keyboardShortcut(.cancelAction)
                        .accessibilityIdentifier("sheet.close")
                }
            }
            .talusToolbarVerticalBehaviorDisabled()
            .onAppear {
                selectedCategoryChip = Self.chipID(matching: model.searchQuery)
                if model.hasExecutedSearch {
                    lastSubmittedKey = currentSearchKey
                }
            }
            .task(id: model.searchQuery) {
                selectedCategoryChip = Self.chipID(matching: model.searchQuery)
                let trimmed = model.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmed.isEmpty {
                    lastSubmittedKey = ""
                    if model.hasExecutedSearch {
                        await model.executePlaceSearch()
                    }
                    return
                }
                guard model.installedPack != nil, trimmed.count >= 2 else { return }
                let targetKey = currentSearchKey
                guard targetKey != lastSubmittedKey else { return }
                do {
                    try await Task.sleep(for: .milliseconds(150))
                } catch {
                    return
                }
                guard !Task.isCancelled, currentSearchKey == targetKey, targetKey != lastSubmittedKey else { return }
                lastSubmittedKey = targetKey
                await model.executePlaceSearch()
            }
        }
        .talusSheetFrame()
        .talusCompactSheetDetents(isCompact: usesCompactDetents, selection: $sheetDetent)
    }

    private var currentSearchKey: String {
        let packID = model.installedPack?.id ?? ""
        let trimmed = model.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        return "\(packID)|\(trimmed)|\(model.constrainSearchToBounds)"
    }

    private func highlightedPlaceName(_ name: String) -> Text {
        let ranges = PlaceSearchTextMatcher.prefixMatchRanges(in: name, query: model.searchQuery)
        guard !ranges.isEmpty else {
            return Text(name)
        }
        var attributed = AttributedString(name)
        for range in ranges {
            if let lower = AttributedString.Index(range.lowerBound, within: attributed),
               let upper = AttributedString.Index(range.upperBound, within: attributed) {
                attributed[lower..<upper].foregroundColor = TalusTheme.pine
                attributed[lower..<upper].font = .body.weight(.semibold)
            }
        }
        return Text(attributed)
    }

    private static func chipID(matching query: String) -> String {
        let normalized = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return categoryChips.first { $0.queryToken == normalized }?.id ?? "all"
    }

    private func submitSearch() {
        selectedCategoryChip = Self.chipID(matching: model.searchQuery)
        lastSubmittedKey = currentSearchKey
        Task { await model.executePlaceSearch() }
    }

    private func selectCategory(_ chip: CategoryChip) {
        if let token = chip.queryToken {
            model.searchQuery = token
        } else if Self.chipID(matching: model.searchQuery) != "all" {
            // Leaving a category clears the query it filled in; text the user typed stays.
            model.searchQuery = ""
        }
        submitSearch()
    }
}

private extension View {
    @ViewBuilder
    func talusCompactSheetDetents(isCompact: Bool, selection: Binding<PresentationDetent>) -> some View {
        if isCompact {
            presentationDetents([.medium, .large], selection: selection)
        } else {
            self
        }
    }
}
#endif
