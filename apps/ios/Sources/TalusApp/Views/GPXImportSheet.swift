#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Shows what a GPX file holds. Only its Save button stores anything.
struct GPXImportSheet: View {
    let model: TalusAppModel

    var body: some View {
        NavigationStack {
            List {
                if let opened = model.pendingImport {
                    Section {
                        Text(opened.summary)
                            .accessibilityIdentifier("import.summary")
                        if model.installedPack == nil {
                            Text("You will see them on the map once a trip pack is installed.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                    if !opened.tracks.isEmpty {
                        Section("Tracks") {
                            ForEach(opened.tracks) { track in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(track.name)
                                        .font(.subheadline.weight(.semibold))
                                        .lineLimit(2)
                                    Text(GeoMath.formatDistance(meters: track.distanceMeters, units: model.distanceUnits))
                                        .font(.caption.monospacedDigit())
                                        .foregroundStyle(.secondary)
                                }
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(TalusTheme.parchment.ignoresSafeArea())
            .talusSheetNotice(model)
            .navigationTitle("Import GPX")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { model.activeSheet = nil }
                        .disabled(model.isSavingImport)
                        .accessibilityIdentifier("import.cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.isSavingImport ? "Saving…" : "Save") {
                        Task { await model.saveImport() }
                    }
                    .disabled(model.isSavingImport)
                    .accessibilityIdentifier("import.save")
                }
            }
        }
        .interactiveDismissDisabled(model.isSavingImport)
        .talusSheetFrame()
    }
}
#endif
