#if canImport(SwiftUI)
import Foundation
import SwiftUI
import Testing
@testable import TalusApp
import TalusPackCore

@Suite("Duo fold, occlusion, and sheet reflow layout")
struct LayoutReflowTests {
    @Test("Sheet layout policy disables two-column reflow and two-pane split on compact width or accessibility Dynamic Type")
    func sheetPolicyBreakpoints() {
        let compact = TalusSheetLayoutPolicy(
            horizontalSizeClass: .compact,
            dynamicTypeIsAccessibility: false,
            hasSavedNavigationItems: true
        )
        #expect(!compact.usesTwoColumnReflow)
        #expect(!compact.usesTwoPaneArrangement)
        #expect(!compact.usesTwoPaneNavigationArrangement)
        #expect(compact.mapEdgePadding == 28)
        #expect(compact.trackEdgePadding == 48)
        #expect(compact.readableSheetMaxWidth == nil)

        let regularEmptyNav = TalusSheetLayoutPolicy(
            horizontalSizeClass: .regular,
            dynamicTypeIsAccessibility: false,
            hasSavedNavigationItems: false
        )
        #expect(regularEmptyNav.usesTwoColumnReflow)
        #expect(regularEmptyNav.usesTwoPaneArrangement)
        #expect(!regularEmptyNav.usesTwoPaneNavigationArrangement)
        #expect(regularEmptyNav.mapEdgePadding == 40)
        #expect(regularEmptyNav.trackEdgePadding == 64)
        #expect(regularEmptyNav.readableSheetMaxWidth == 1040)

        let regularWithSavedNav = TalusSheetLayoutPolicy(
            horizontalSizeClass: .regular,
            dynamicTypeIsAccessibility: false,
            hasSavedNavigationItems: true
        )
        #expect(regularWithSavedNav.usesTwoPaneNavigationArrangement)

        let regularAccessibility = TalusSheetLayoutPolicy(
            horizontalSizeClass: .regular,
            dynamicTypeIsAccessibility: true,
            hasSavedNavigationItems: true
        )
        #expect(!regularAccessibility.usesTwoColumnReflow)
        #expect(!regularAccessibility.usesTwoPaneArrangement)
        #expect(!regularAccessibility.usesTwoPaneNavigationArrangement)
        #expect(regularAccessibility.readableSheetMaxWidth == nil)
    }

    @Test("Fold division filtering ignores horizontal folds and inactive gutters")
    func foldDivisionFilteringAndGutter() {
        let horizontalFold = TalusFoldDivision(minX: 0, maxX: 800, width: 800, height: 24, isActive: true)
        let inactiveVertical = TalusFoldDivision(minX: 390, maxX: 410, width: 20, height: 700, isActive: false)
        let activeVertical = TalusFoldDivision(minX: 386, maxX: 414, width: 28, height: 700, isActive: true)

        #expect(!horizontalFold.isVertical)
        #expect(inactiveVertical.isVertical)
        #expect(activeVertical.isVertical)

        #expect(TalusFoldDivision.verticalDivision(from: [horizontalFold]) == nil)
        #expect(TalusFoldDivision.verticalDivision(from: [horizontalFold, inactiveVertical, activeVertical]) == activeVertical)
        #expect(TalusFoldDivision.verticalDivision(from: [horizontalFold, inactiveVertical]) == inactiveVertical)

        // Inactive fold must not widen the gutter so columns do not jump while folding.
        #expect(inactiveVertical.gutterWidth(baseSpacing: 12) == 12)
        #expect(activeVertical.gutterWidth(baseSpacing: 12) == 28)

        let even = inactiveVertical.columnWidths(totalWidth: 800, baseSpacing: 12)
        #expect(even.leading == 394)
        #expect(even.gutter == 12)
        #expect(even.trailing == 394)

        let split = activeVertical.columnWidths(totalWidth: 800, baseSpacing: 12)
        #expect(split.leading == 386)
        #expect(split.gutter == 28)
        #expect(split.trailing == 386)
    }

    @Test("Map HUD placement avoids active camera occlusions and ignores inactive ones")
    func mapHUDPlacementAroundOcclusions() {
        let inactiveOcclusion = TalusOcclusionRegion(minX: 0, minY: 0, maxX: 180, maxY: 60, isActive: false)
        let baseline = TalusMapHUDPlacement.topLeadingOffset(
            hudWidth: 340,
            hudHeight: 110,
            containerWidth: 800,
            containerHeight: 700,
            occlusions: [inactiveOcclusion],
            divisions: []
        )
        #expect(baseline.leading == 14)
        #expect(baseline.top == 14)

        let activeCamera = TalusOcclusionRegion(minX: 12, minY: 8, maxX: 160, maxY: 54, isActive: true)
        let displaced = TalusMapHUDPlacement.topLeadingOffset(
            hudWidth: 340,
            hudHeight: 110,
            containerWidth: 800,
            containerHeight: 700,
            occlusions: [activeCamera],
            divisions: []
        )
        #expect(displaced.leading == 14)
        #expect(displaced.top == 62)

        // On a short landscape window where shifting down would clip the bottom, shift trailing instead.
        let shortLandscape = TalusMapHUDPlacement.topLeadingOffset(
            hudWidth: 340,
            hudHeight: 110,
            containerWidth: 800,
            containerHeight: 160,
            occlusions: [activeCamera],
            divisions: []
        )
        #expect(shortLandscape.leading == 168)
        #expect(shortLandscape.top == 14)
    }
}

@MainActor
@Suite("Map and sheet views in compact and regular modes")
struct SheetViewConstructionTests {
    @Test("Sheets and banners construct cleanly for compact and regular/Duo overrides")
    func sheetViewsConstruct() throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-layout-tests-\(UUID().uuidString)", isDirectory: true)
        let model = TalusAppModel(
            packsDirectoryURL: tempDir.appendingPathComponent("Packs", isDirectory: true),
            navigationDirectoryURL: tempDir.appendingPathComponent("Navigation", isDirectory: true)
        )

        let banner = PackTransferBannerView(model: model, context: "test")
        let packCompact = PackStatusSheet(model: model, prefersTwoColumns: false)
        let packRegular = PackStatusSheet(model: model, prefersTwoColumns: true)
        let navCompact = FieldNavigationSheet(model: model, prefersTwoColumns: false)
        let navRegular = FieldNavigationSheet(model: model, prefersTwoColumns: true)
        let rigCompact = RigConnectionSheet(model: model, prefersTwoColumns: false)
        let rigRegular = RigConnectionSheet(model: model, prefersTwoColumns: true)
        let search = PlaceSearchSheet(model: model)

        _ = (banner, packCompact, packRegular, navCompact, navRegular, rigCompact, rigRegular, search)
    }
}
#endif
