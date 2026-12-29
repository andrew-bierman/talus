#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore

/// Offline GPS puck status, atomic GPX 1.1 track recorder/viewer with `ShareLink` export,
/// and 6-category waypoint pinning with live distance & true bearing readouts.
public struct FieldNavigationSheet: View {
    @Bindable private var model: TalusAppModel
    private let prefersTwoColumnsOverride: Bool?
    @Environment(\.dismiss) private var dismiss
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    @State private var draftTrackTitle = ""
    @State private var draftWaypointName = ""
    @State private var draftWaypointCategory: WaypointCategory = .camp
    @State private var draftWaypointNotes = ""
    @State private var draftLatitudeText = ""
    @State private var draftLongitudeText = ""
    @State private var didSeedInitialDraft = false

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
                    LazyVGrid(columns: cardGridColumns, spacing: 12) {
                        FieldGPSRecorderCard(model: model, draftTrackTitle: $draftTrackTitle)
                        FieldExportAndUnitsCard(model: model)
                    }

                    FieldPinWaypointCard(
                        model: model,
                        draftWaypointName: $draftWaypointName,
                        draftWaypointCategory: $draftWaypointCategory,
                        draftWaypointNotes: $draftWaypointNotes,
                        draftLatitudeText: $draftLatitudeText,
                        draftLongitudeText: $draftLongitudeText
                    )

                    if !model.waypoints.isEmpty {
                        FieldSavedWaypointsSection(model: model, cardGridColumns: cardGridColumns)
                    }

                    if !model.savedTracks.isEmpty {
                        FieldSavedTracksSection(
                            model: model,
                            cardGridColumns: cardGridColumns,
                            onDismiss: { dismiss() }
                        )
                    }
                }
                .padding(16)
            }
            .background(TalusTheme.parchment.ignoresSafeArea())
            .navigationTitle("Field Navigation & GPX")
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
            .onAppear {
                if !didSeedInitialDraft {
                    didSeedInitialDraft = true
                    prefillCoordinatesFromBestReference()
                }
            }
        }
    }

    private func prefillCoordinatesFromBestReference() {
        if let place = model.selectedPlace {
            draftWaypointName = place.name
            draftWaypointCategory = WaypointCategory.inferred(from: place.category)
            draftLatitudeText = String(format: "%.6f", place.latitude)
            draftLongitudeText = String(format: "%.6f", place.longitude)
        } else if let fix = model.locationManager.currentFix {
            draftLatitudeText = String(format: "%.6f", fix.coordinate.latitude)
            draftLongitudeText = String(format: "%.6f", fix.coordinate.longitude)
        } else if let bounds = model.installedPack?.manifest.map.bounds {
            draftLatitudeText = String(format: "%.6f", bounds.centerLatitude)
            draftLongitudeText = String(format: "%.6f", bounds.centerLongitude)
        }
    }
}
#endif
