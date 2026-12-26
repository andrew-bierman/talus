#if canImport(SwiftUI)
import Foundation
import SwiftUI
import Testing
@testable import TalusApp
import TalusPackCore

@MainActor
@Suite("Root and modal sheet presentation wiring")
struct SheetPresentationTests {
    private static func makeModel() -> TalusAppModel {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-sheet-tests-\(UUID().uuidString)", isDirectory: true)
        return TalusAppModel(
            packsDirectoryURL: tempDir.appendingPathComponent("Packs", isDirectory: true),
            navigationDirectoryURL: tempDir.appendingPathComponent("Navigation", isDirectory: true)
        )
    }

    @Test("Every modal destination constructs its sheet and uses policy-driven form sizing")
    func modalSheetsConstructWithAdaptiveSizing() throws {
        let model = Self.makeModel()
        let regular = TalusAdaptiveLayoutPolicy(
            horizontalSizeClass: .regular,
            verticalSizeClass: .regular
        )
        let compact = TalusAdaptiveLayoutPolicy(
            horizontalSizeClass: .compact,
            verticalSizeClass: .regular
        )

        let root = TalusRootView(model: model)
        let destinations: [TalusSheetDestination] = [
            .rigConnection, .placeSearch, .packIntegrity, .fieldNavigation, .gpxImport,
        ]

        for destination in destinations {
            let regularSheet: AnyView
            let compactSheet: AnyView
            switch destination {
            case .rigConnection:
                regularSheet = AnyView(
                    RigConnectionSheet(model: model, prefersTwoColumns: true)
                        .talusPresentationSizing(regular)
                )
                compactSheet = AnyView(
                    RigConnectionSheet(model: model, prefersTwoColumns: false)
                        .talusPresentationSizing(compact)
                )
            case .placeSearch:
                regularSheet = AnyView(PlaceSearchSheet(model: model).talusPresentationSizing(regular))
                compactSheet = AnyView(PlaceSearchSheet(model: model).talusPresentationSizing(compact))
            case .packIntegrity:
                regularSheet = AnyView(
                    PackStatusSheet(model: model, prefersTwoColumns: true)
                        .talusPresentationSizing(regular)
                )
                compactSheet = AnyView(
                    PackStatusSheet(model: model, prefersTwoColumns: false)
                        .talusPresentationSizing(compact)
                )
            case .fieldNavigation:
                regularSheet = AnyView(
                    FieldNavigationSheet(model: model, prefersTwoColumns: true)
                        .talusPresentationSizing(regular)
                )
                compactSheet = AnyView(
                    FieldNavigationSheet(model: model, prefersTwoColumns: false)
                        .talusPresentationSizing(compact)
                )
            case .gpxImport:
                regularSheet = AnyView(GPXImportSheet(model: model).talusPresentationSizing(regular))
                compactSheet = AnyView(GPXImportSheet(model: model).talusPresentationSizing(compact))
            }
            _ = (regularSheet, compactSheet)
        }

        _ = root
    }

    @Test("Split container accepts installed-pack state for compact column preference")
    func splitContainerTracksInstalledPack() {
        let withPack = TalusAdaptiveSplitContainer(
            selection: .constant(.map),
            hasInstalledPack: true
        ) {
            Text("Sidebar")
        } detail: {
            Text("Map")
        }
        let onboarding = TalusAdaptiveSplitContainer(
            selection: .constant(nil),
            hasInstalledPack: false
        ) {
            Text("Sidebar")
        } detail: {
            Text("Onboarding")
        }
        _ = (withPack, onboarding)
    }
}
#endif
