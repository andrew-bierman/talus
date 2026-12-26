import Foundation

/// Cross-platform representation of SwiftUI's horizontal/vertical size classes for testable layout decisions.
public enum TalusLayoutSizeClass: String, Sendable, Equatable, Hashable {
    case compact
    case regular
}

/// Top-level sections in Talus's adaptive navigation and `.sidebarAdaptable` tab hierarchy.
public enum TalusAdaptiveTab: String, CaseIterable, Identifiable, Hashable, Sendable {
    case map
    case navigation
    case search
    case packs
    case rig

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .map: "Map"
        case .navigation: "Field Navigation"
        case .search: "Search Places"
        case .packs: "Packs & Integrity"
        case .rig: "Connect Rig"
        }
    }

    public var systemImage: String {
        switch self {
        case .map: "map"
        case .navigation: "location.north.line"
        case .search: "magnifyingglass"
        case .packs: "square.stack.3d.up"
        case .rig: "antenna.radiowaves.left.and.right"
        }
    }

    public var accessibilityIdentifier: String {
        switch self {
        case .map: "tab.map"
        case .navigation: "toolbar.navigation"
        case .search: "toolbar.search"
        case .packs: "toolbar.packs"
        case .rig: "toolbar.connectRig"
        }
    }

    /// Mirrors Talus's pack availability rules: map and rig connection are always available,
    /// search/navigation require an active pack, and pack management requires at least one stored pack.
    public func isAvailable(hasInstalledPack: Bool, installedPackCount: Int) -> Bool {
        switch self {
        case .map, .rig:
            true
        case .navigation, .search:
            hasInstalledPack
        case .packs:
            hasInstalledPack || installedPackCount > 0
        }
    }
}

/// Preferred column when `NavigationSplitView` collapses to compact width.
public enum TalusCompactColumn: String, Sendable, Equatable {
    case sidebar
    case detail
}

/// Pure-Swift layout and navigation policy driven by SwiftUI size classes and Dynamic Type,
/// avoiding device-model, orientation, or `UIScreen.main` assumptions.
public struct TalusAdaptiveLayoutPolicy: Sendable, Equatable {
    public let horizontalSizeClass: TalusLayoutSizeClass
    public let verticalSizeClass: TalusLayoutSizeClass
    public let dynamicTypeIsAccessibility: Bool

    public init(
        horizontalSizeClass: TalusLayoutSizeClass,
        verticalSizeClass: TalusLayoutSizeClass = .regular,
        dynamicTypeIsAccessibility: Bool = false
    ) {
        self.horizontalSizeClass = horizontalSizeClass
        self.verticalSizeClass = verticalSizeClass
        self.dynamicTypeIsAccessibility = dynamicTypeIsAccessibility
    }

    /// Two-column card reflow is enabled on regular horizontal width unless accessibility Dynamic Type is active.
    public var usesTwoColumnReflow: Bool {
        horizontalSizeClass == .regular && !dynamicTypeIsAccessibility
    }

    /// Multi-column `NavigationSplitView` / sidebar presentation is active on regular horizontal width.
    public var usesSplitNavigation: Bool {
        horizontalSizeClass == .regular
    }

    /// Number of columns for card grids (onboarding, pack cards, navigation cards).
    public var onboardingColumnCount: Int {
        usesTwoColumnReflow ? 2 : 1
    }

    /// Caps wide-display floating overlays so line lengths stay readable on Duo inner display, iPad, and macOS.
    public var overlayMaxWidth: Double? {
        usesTwoColumnReflow ? 640 : nil
    }

    /// Caps onboarding copy width on large displays while filling compact width naturally.
    public var onboardingMaxWidth: Double {
        usesTwoColumnReflow ? 760 : 560
    }

    /// Returns a valid tab when the current selection becomes unavailable (e.g., active pack removed).
    public func fallbackTab(
        for selected: TalusAdaptiveTab,
        hasInstalledPack: Bool,
        installedPackCount: Int
    ) -> TalusAdaptiveTab {
        if selected.isAvailable(hasInstalledPack: hasInstalledPack, installedPackCount: installedPackCount) {
            return selected
        }
        return .map
    }

    /// Keeps `NavigationSplitView` selection consistent across compact <-> regular transitions:
    /// re-fills `.map` on expand if nil, and clears regular-only selection on collapse when desired.
    public func effectiveSplitSelection(
        _ current: TalusAdaptiveTab?,
        isRegularWidth: Bool
    ) -> TalusAdaptiveTab? {
        if isRegularWidth {
            return current ?? .map
        }
        return current
    }

    /// Chooses whether a collapsed split view should show the map detail or the sidebar list.
    public func preferredCompactColumn(hasInstalledPack: Bool) -> TalusCompactColumn {
        hasInstalledPack ? .detail : .sidebar
    }
}

#if canImport(SwiftUI)
import SwiftUI

extension TalusLayoutSizeClass {
    public init(_ sizeClass: UserInterfaceSizeClass?) {
        self = sizeClass == .regular ? .regular : .compact
    }
}

/// Layout value key allowing cards in `TalusTwoColumnReflowLayout` to pin to column 0 or 1,
/// or leave `nil` to flow automatically in reading order.
public struct TalusColumnKey: LayoutValueKey {
    public nonisolated static let defaultValue: Int? = nil
}

extension View {
    /// Pins a child view to a specific column (`0` or `1`) inside `TalusTwoColumnReflowLayout`.
    public func talusReflowColumn(_ column: Int?) -> some View {
        layoutValue(key: TalusColumnKey.self, value: column)
    }

    /// Reserves space along a safe-area edge without double-applying `GeometryProxy.safeAreaInsets`.
    public func talusSafeAreaBar<BarContent: View>(
        edge: VerticalEdge,
        alignment: HorizontalAlignment = .center,
        spacing: CGFloat = 0,
        @ViewBuilder content: () -> BarContent
    ) -> some View {
        safeAreaInset(edge: edge, alignment: alignment, spacing: spacing, content: content)
    }
}

/// Size-class-driven two-column card reflow layout preserving single-column reading and VoiceOver order.
/// Supports an optional `foldGutterWidth` so a central vertical fold can widen the inter-column gutter.
public struct TalusTwoColumnReflowLayout: Layout {
    public var columns: Int
    public var spacing: CGFloat
    public var foldGutterWidth: CGFloat

    public init(columns: Int = 2, spacing: CGFloat = 12, foldGutterWidth: CGFloat = 0) {
        self.columns = max(1, min(2, columns))
        self.spacing = spacing
        self.foldGutterWidth = max(0, foldGutterWidth)
    }

    public func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGSize {
        let width = proposal.width ?? 320
        let frames = computeFrames(width: width, subviews: subviews)
        let maxY = frames.map(\.maxY).max() ?? 0
        return CGSize(width: width, height: maxY)
    }

    public func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) {
        let frames = computeFrames(width: bounds.width, subviews: subviews)
        for (index, subview) in subviews.enumerated() where index < frames.count {
            let rect = frames[index]
            subview.place(
                at: CGPoint(x: bounds.minX + rect.minX, y: bounds.minY + rect.minY),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: rect.width, height: rect.height)
            )
        }
    }

    private func computeFrames(width: CGFloat, subviews: Subviews) -> [CGRect] {
        guard !subviews.isEmpty else { return [] }

        if columns == 1 {
            var y: CGFloat = 0
            return subviews.map { subview in
                let size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
                let rect = CGRect(x: 0, y: y, width: width, height: size.height)
                y = rect.maxY + spacing
                return rect
            }
        }

        let effectiveGutter = max(spacing, foldGutterWidth)
        let columnWidth = max(0, (width - effectiveGutter) / 2)
        var columnY: [CGFloat] = [0, 0]
        var result: [CGRect] = []
        result.reserveCapacity(subviews.count)

        for subview in subviews {
            let targetColumn: Int
            if let pinned = subview[TalusColumnKey.self], pinned == 0 || pinned == 1 {
                targetColumn = pinned
            } else {
                targetColumn = columnY[0] <= columnY[1] ? 0 : 1
            }

            let x = targetColumn == 0 ? 0 : columnWidth + effectiveGutter
            let y = columnY[targetColumn]
            let size = subview.sizeThatFits(ProposedViewSize(width: columnWidth, height: nil))
            let rect = CGRect(x: x, y: y, width: columnWidth, height: size.height)
            result.append(rect)
            columnY[targetColumn] = rect.maxY + spacing
        }

        return result
    }
}

/// Adaptive `NavigationSplitView` wrapper for regular-width displays (iPhone Duo inner display, iPad, macOS)
/// that collapses cleanly to a single `NavigationStack` on compact iPhone widths without discarding state.
public struct TalusAdaptiveSplitContainer<Sidebar: View, Detail: View>: View {
    @Binding private var selection: TalusAdaptiveTab?
    @State private var columnVisibility: NavigationSplitViewVisibility = .all
    @State private var preferredCompactColumn: NavigationSplitViewColumn = .detail
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    private let sidebar: () -> Sidebar
    private let detail: () -> Detail

    public init(
        selection: Binding<TalusAdaptiveTab?>,
        @ViewBuilder sidebar: @escaping () -> Sidebar,
        @ViewBuilder detail: @escaping () -> Detail
    ) {
        _selection = selection
        self.sidebar = sidebar
        self.detail = detail
    }

    private var isRegularWidth: Bool {
        #if os(iOS)
        horizontalSizeClass == .regular
        #else
        true
        #endif
    }

    public var body: some View {
        NavigationSplitView(
            columnVisibility: $columnVisibility,
            preferredCompactColumn: $preferredCompactColumn
        ) {
            sidebar()
                // Omit max: so fold-aligned poses can widen the sidebar to the fold naturally.
                .navigationSplitViewColumnWidth(min: 250, ideal: 290)
        } detail: {
            detail()
        }
        .navigationSplitViewStyle(.balanced)
        #if os(iOS)
        .onChange(of: horizontalSizeClass) { _, newValue in
            let regular = newValue == .regular
            let policy = TalusAdaptiveLayoutPolicy(horizontalSizeClass: regular ? .regular : .compact)
            selection = policy.effectiveSplitSelection(selection, isRegularWidth: regular)
        }
        #endif
    }
}

/// Adaptive `.sidebarAdaptable` `TabView` container for iOS 18+ / iOS 27+ Duo & large-display sidebar support,
/// keeping a clean fallback when the sidebar is not shown.
public struct TalusSidebarAdaptableTabView<Content: TabContent>: View where Content.TabValue == TalusAdaptiveTab {
    @Binding private var selection: TalusAdaptiveTab
    private let content: () -> Content

    public init(
        selection: Binding<TalusAdaptiveTab>,
        @TabContentBuilder<TalusAdaptiveTab> content: @escaping () -> Content
    ) {
        _selection = selection
        self.content = content
    }

    public var body: some View {
        #if os(iOS) && compiler(>=6.4)
        if #available(iOS 27.0, *) {
            TabView(selection: $selection) {
                content()
            }
            .tabViewStyle(.sidebarAdaptable)
            .defaultTabBarPlacement(.sidebar)
        } else {
            TabView(selection: $selection) {
                content()
            }
            .tabViewStyle(.sidebarAdaptable)
        }
        #else
        TabView(selection: $selection) {
            content()
        }
        .tabViewStyle(.sidebarAdaptable)
        #endif
    }
}
#endif
