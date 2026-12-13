import Foundation
import TalusPackCore

/// Cross-platform build descriptor for the Talus iOS/macOS SwiftUI client target.
public enum TalusAppBuildInfo {
    public static let defaultRigAddress = "http://talus.local:8090"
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

/// Topographic field palette aligned with Talus web and Android companions.
public enum TalusTheme {
    public static let pine = Color(red: 0x31 / 255.0, green: 0x56 / 255.0, blue: 0x44 / 255.0)
    public static let parchment = Color(red: 0xf5 / 255.0, green: 0xf2 / 255.0, blue: 0xe9 / 255.0)
    public static let mapGround = Color(red: 0xee / 255.0, green: 0xe8 / 255.0, blue: 0xd8 / 255.0)
    public static let slateInk = Color(red: 0x17 / 255.0, green: 0x2c / 255.0, blue: 0x23 / 255.0)
    public static let trailEarth = Color(red: 0x71 / 255.0, green: 0x52 / 255.0, blue: 0x3e / 255.0)
    public static let alpineWater = Color(red: 0x8c / 255.0, green: 0xb4 / 255.0, blue: 0xc0 / 255.0)
}

/// Reusable `Scene` entry point for the Xcode 27.2 iOS/macOS app wrapper (`@main struct TalusIOSApp: App`).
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
