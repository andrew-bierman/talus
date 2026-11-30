#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Offline FTS5 + R-Tree place search sheet with visible OSM & Protomaps data attribution.
public struct PlaceSearchSheet: View {
    @Bindable private var model: TalusAppModel
    @Environment(\.dismiss) private var dismiss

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
                        TextField("Find a town, trailhead, camp, or hut…", text: $model.searchQuery)
                            .autocorrectionDisabled()
                            .onSubmit {
                                Task { await model.executePlaceSearch() }
                            }
                        if !model.searchQuery.isEmpty {
                            Button {
                                model.searchQuery = ""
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
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                        .disabled(model.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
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
                        Text("\(pack.manifest.places.count) named point features indexed locally in `search.sqlite` (no network used).")
                    }
                }

                if model.hasExecutedSearch {
                    Section("Matches (\(model.searchResults.count))") {
                        if model.searchResults.isEmpty {
                            Text("No matching places in the installed pack.")
                                .foregroundStyle(.secondary)
                        } else {
                            ForEach(model.searchResults) { place in
                                Button {
                                    model.selectPlace(place)
                                } label: {
                                    HStack {
                                        VStack(alignment: .leading, spacing: 3) {
                                            Text(place.name)
                                                .font(.body.weight(.medium))
                                                .foregroundStyle(.primary)
                                            HStack(spacing: 8) {
                                                if !place.category.isEmpty {
                                                    Text(place.category.capitalized)
                                                        .font(.caption)
                                                        .foregroundStyle(TalusTheme.pine)
                                                }
                                                Text(String(format: "%.4f, %.4f", place.latitude, place.longitude))
                                                    .font(.caption.monospacedDigit())
                                                    .foregroundStyle(.secondary)
                                            }
                                        }
                                        Spacer()
                                        Image(systemName: "location.magnifyingglass")
                                            .foregroundStyle(TalusTheme.pine)
                                    }
                                }
                            }
                        }
                    }
                }

                if let pack = model.installedPack {
                    Section("Attribution & License") {
                        Text(pack.manifest.places.attribution)
                            .font(.footnote)
                        LabeledContent("License", value: pack.manifest.places.license)
                            .font(.footnote)
                        LabeledContent("Source", value: pack.manifest.places.source)
                            .font(.caption)
                    }
                }
            }
            .navigationTitle("Offline Place Search")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
#endif
