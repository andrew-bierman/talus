import SwiftUI
import TalusApp

@main
struct TalusIOSApp: App {
    init() {
        #if os(iOS)
        PhoneCompanionBridge.shared.activate()
        #endif
    }

    var body: some Scene {
        TalusFieldScene(model: .shared)
    }
}
