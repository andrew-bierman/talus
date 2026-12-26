import Foundation
import Testing
@testable import TalusApp

@Suite("Adaptive navigation & Duo layout policy")
struct AdaptiveNavigationTests {
    @Test("Compact width uses single-column layout and keeps overlay full width")
    func compactLayoutPolicy() {
        let policy = TalusAdaptiveLayoutPolicy(horizontalSizeClass: .compact, verticalSizeClass: .regular)
        #expect(!policy.usesTwoColumnReflow)
        #expect(!policy.usesSplitNavigation)
        #expect(policy.onboardingColumnCount == 1)
        #expect(policy.overlayMaxWidth == nil)
        #expect(policy.onboardingMaxWidth == 560)
    }

    @Test("Regular width enables two-column reflow, split navigation, and capped overlay width")
    func regularLayoutPolicy() {
        let policy = TalusAdaptiveLayoutPolicy(horizontalSizeClass: .regular, verticalSizeClass: .regular)
        #expect(policy.usesTwoColumnReflow)
        #expect(policy.usesSplitNavigation)
        #expect(policy.onboardingColumnCount == 2)
        #expect(policy.overlayMaxWidth == 640)
        #expect(policy.onboardingMaxWidth == 760)
    }

    @Test("Accessibility Dynamic Type forces single-column reflow even on regular width")
    func accessibilityDynamicTypeDisablesTwoColumnReflow() {
        let policy = TalusAdaptiveLayoutPolicy(
            horizontalSizeClass: .regular,
            verticalSizeClass: .regular,
            dynamicTypeIsAccessibility: true
        )
        #expect(policy.usesSplitNavigation)
        #expect(!policy.usesTwoColumnReflow)
        #expect(policy.onboardingColumnCount == 1)
        #expect(policy.overlayMaxWidth == nil)
    }

    @Test("Tab availability and fallback respect installed pack state")
    func tabAvailabilityAndFallback() {
        let policy = TalusAdaptiveLayoutPolicy(horizontalSizeClass: .regular)

        #expect(TalusAdaptiveTab.map.isAvailable(hasInstalledPack: false, installedPackCount: 0))
        #expect(TalusAdaptiveTab.rig.isAvailable(hasInstalledPack: false, installedPackCount: 0))
        #expect(!TalusAdaptiveTab.search.isAvailable(hasInstalledPack: false, installedPackCount: 0))
        #expect(!TalusAdaptiveTab.navigation.isAvailable(hasInstalledPack: false, installedPackCount: 0))
        #expect(!TalusAdaptiveTab.packs.isAvailable(hasInstalledPack: false, installedPackCount: 0))
        #expect(TalusAdaptiveTab.packs.isAvailable(hasInstalledPack: false, installedPackCount: 1))

        #expect(policy.fallbackTab(for: .search, hasInstalledPack: false, installedPackCount: 0) == .map)
        #expect(policy.fallbackTab(for: .navigation, hasInstalledPack: false, installedPackCount: 0) == .map)
        #expect(policy.fallbackTab(for: .packs, hasInstalledPack: false, installedPackCount: 1) == .packs)
        #expect(policy.fallbackTab(for: .search, hasInstalledPack: true, installedPackCount: 1) == .search)
    }

    @Test("Split view selection refills on regular-width expand and preserves compact selection")
    func splitSelectionTransition() {
        let policy = TalusAdaptiveLayoutPolicy(horizontalSizeClass: .regular)
        #expect(policy.effectiveSplitSelection(nil, isRegularWidth: true) == .map)
        #expect(policy.effectiveSplitSelection(.packs, isRegularWidth: true) == .packs)
        #expect(policy.effectiveSplitSelection(nil, isRegularWidth: false) == nil)
        #expect(policy.preferredCompactColumn(hasInstalledPack: true) == .detail)
        #expect(policy.preferredCompactColumn(hasInstalledPack: false) == .sidebar)
    }
}

#if canImport(SwiftUI)
import SwiftUI

@MainActor
@Suite("Adaptive SwiftUI layout containers")
struct AdaptiveSwiftUILayoutTests {
    @Test("Two-column reflow layout clamps column count and fold gutter")
    func reflowLayoutConfiguration() {
        let clampedLow = TalusTwoColumnReflowLayout(columns: 0, spacing: 12, foldGutterWidth: -8)
        #expect(clampedLow.columns == 1)
        #expect(clampedLow.foldGutterWidth == 0)

        let clampedHigh = TalusTwoColumnReflowLayout(columns: 4, spacing: 12, foldGutterWidth: 28)
        #expect(clampedHigh.columns == 2)
        #expect(clampedHigh.foldGutterWidth == 28)
        #expect(TalusColumnKey.defaultValue == nil)
    }

    @Test("TalusRootView and adaptive containers construct cleanly on MainActor")
    func adaptiveContainersConstruct() {
        let model = TalusAppModel()
        let root = TalusRootView(model: model)
        let split = TalusAdaptiveSplitContainer(selection: .constant(.map)) {
            Text("Sidebar")
        } detail: {
            Text("Detail")
        }
        let tabs = TalusSidebarAdaptableTabView(selection: .constant(.map)) {
            Tab("Map", systemImage: "map", value: TalusAdaptiveTab.map) {
                Text("Map")
            }
        }
        _ = (root, split, tabs)
    }
}
#endif
