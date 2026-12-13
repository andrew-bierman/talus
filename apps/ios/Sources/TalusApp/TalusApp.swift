import Foundation
import TalusPackCore

/// Cross-platform build descriptor for the Talus iOS/macOS SwiftUI client target.
public enum TalusAppBuildInfo {
    public static let defaultRigAddress = "http://talus.local:8090"
    public static let hotspotGatewayAddress = "http://192.168.4.1:8090"
    public static let cabinLanAddress = "http://192.168.1.10:8090"
    public static let simulatorLoopbackAddress = "http://127.0.0.1:8090"

    #if canImport(SwiftUI)
    public static let isSwiftUIAvailable = true
    #else
    public static let isSwiftUIAvailable = false
    #endif

    #if canImport(MapLibre)
    public static let isMapLibreLinked = true
    #else
    public static let isMapLibreLinked = false
    #endif
}

#if canImport(SwiftUI)
import SwiftUI

/// Topographic field palette with neutral Liquid Glass tint budgets (`<= 0.08` surface tint).
public enum TalusTheme {
    public static let pine = Color(red: 0x31 / 255.0, green: 0x56 / 255.0, blue: 0x44 / 255.0)
    public static let parchment = Color(red: 0xf5 / 255.0, green: 0xf2 / 255.0, blue: 0xe9 / 255.0)
    public static let mapGround = Color(red: 0xee / 255.0, green: 0xe8 / 255.0, blue: 0xd8 / 255.0)
    public static let slateInk = Color(red: 0x17 / 255.0, green: 0x2c / 255.0, blue: 0x23 / 255.0)
    public static let trailEarth = Color(red: 0x71 / 255.0, green: 0x52 / 255.0, blue: 0x3e / 255.0)
    public static let alpineWater = Color(red: 0x8c / 255.0, green: 0xb4 / 255.0, blue: 0xc0 / 255.0)

    /// Neutral hairline border (`0.08` opacity) used on glass cards and badges.
    public static let glassStroke = Color.primary.opacity(0.08)
    /// Subtle neutral surface fill (`0.06` opacity) keeping glass surfaces calm and legible.
    public static let glassTint = Color.primary.opacity(0.06)
    public static let activeChipFill = pine.opacity(0.08)
}

/// Non-wrapping metric, status, or rank pill obeying Apple HIG single-line badge sizing.
public struct TalusBadge: View {
    private let title: String
    private let systemImage: String?
    private let isEmphasized: Bool
    private let monospaced: Bool

    public init(
        _ title: String,
        systemImage: String? = nil,
        isEmphasized: Bool = false,
        monospaced: Bool = false
    ) {
        self.title = title
        self.systemImage = systemImage
        self.isEmphasized = isEmphasized
        self.monospaced = monospaced
    }

    public var body: some View {
        HStack(spacing: 4) {
            if let systemImage {
                Image(systemName: systemImage)
                    .font(.caption2.weight(.semibold))
            }
            Text(title)
                .font(monospaced ? .caption.monospacedDigit().weight(.medium) : .caption.weight(.medium))
        }
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
        .foregroundStyle(isEmphasized ? TalusTheme.pine : .primary)
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(
            isEmphasized ? TalusTheme.activeChipFill : TalusTheme.glassTint,
            in: Capsule()
        )
        .overlay(
            Capsule()
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }
}

/// Reusable `Scene` entry point for the iOS 18+ and macOS 15+ app targets.
public struct TalusFieldScene: Scene {
    @State private var model: TalusAppModel

    @MainActor
    public init(model: TalusAppModel? = nil) {
        _model = State(initialValue: model ?? TalusAppModel())
    }

    public var body: some Scene {
        WindowGroup {
            TalusRootView(model: model)
                .tint(TalusTheme.pine)
        }
        #if os(macOS)
        .defaultSize(width: 1080, height: 740)
        #endif
    }
}
#endif
