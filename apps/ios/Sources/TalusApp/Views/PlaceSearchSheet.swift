#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Offline FTS5 + R-Tree place search sheet with scrollable category chips and data attribution.
public struct PlaceSearchSheet: View {
    @Bindable private var model: TalusAppModel
    @Environment(\.dismiss) private var dismiss
    @State private var selectedCategoryChip = "all"
    @State private var sheetDetent: PresentationDetent = .large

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

    public var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass")
                            .foregroundStyle(.secondary)
                        TextField("Town, trailhead, camp, pass, or hut", text: $model.searchQuery)
                            .autocorrectionDisabled()
                            .onSubmit {
                                selectedCategoryChip = "all"
                                Task { await model.executePlaceSearch() }
                            }
                        if !model.searchQuery.isEmpty {
                            Button {
                                model.searchQuery = ""
                                selectedCategoryChip = "all"
                                Task { await model.executePlaceSearch() }
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                        }
                        Button("Search") {
                            Task { await model.executePlaceSearch() }
                        }
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                        .disabled(model.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }

                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(Self.categoryChips) { chip in
                                let isSelected = selectedCategoryChip == chip.id
                                Button {
                                    selectedCategoryChip = chip.id
                                    if let token = chip.queryToken {
                                        model.searchQuery = token
                                        Task { await model.executePlaceSearch() }
                                    }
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
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.vertical, 2)
                    }

                    Toggle("Limit to map coverage bounds (R-Tree)", isOn: $model.constrainSearchToBounds)
                        .font(.subheadline)
                        .onChange(of: model.constrainSearchToBounds) { _, _ in
                            if !model.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                Task { await model.executePlaceSearch() }
                            }
                        }
                } footer: {
                    if let pack = model.installedPack {
                        Text("\(pack.manifest.places.count) named point features indexed locally in search.sqlite.")
                    }
                }

                if model.hasExecutedSearch {
                    Section {
                        if model.searchResults.isEmpty {
                            Text("No matching places in the installed pack.")
                                .foregroundStyle(.secondary)
                        } else {
                            ForEach(Array(model.searchResults.enumerated()), id: \.element.id) { index, place in
                                Button {
                                    model.selectPlace(place)
                                } label: {
                                    HStack(spacing: 10) {
                                        TalusBadge("#\(index + 1)", monospaced: true)
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text(place.name)
                                                .font(.body.weight(.medium))
                                                .foregroundStyle(.primary)
                                                .lineLimit(2)
                                                .fixedSize(horizontal: false, vertical: true)
                                            HStack(spacing: 8) {
                                                if !place.category.isEmpty {
                                                    TalusBadge(place.category.capitalized, isEmphasized: true)
                                                }
                                                Text(String(format: "%.4f, %.4f", place.latitude, place.longitude))
                                                    .font(.caption.monospacedDigit())
                                                    .foregroundStyle(.secondary)
                                                    .lineLimit(1)
                                                    .fixedSize(horizontal: true, vertical: false)
                                            }
                                        }
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        Image(systemName: "location.magnifyingglass")
                                            .foregroundStyle(TalusTheme.pine)
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    } header: {
                        HStack {
                            Text("Matches")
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
            .navigationTitle("Offline Place Search")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.ultraThinMaterial, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
            .onAppear {
                let normalized = model.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                if let matched = Self.categoryChips.first(where: { $0.queryToken == normalized }) {
                    selectedCategoryChip = matched.id
                }
            }
        }
        .presentationDetents([.medium, .large], selection: $sheetDetent)
    }
}
#endif
