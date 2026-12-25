import SwiftUI

@main
struct TalusWatchApp: App {
    private let model: WatchModel

    init() {
        // The system can launch the app in the background to deliver a snapshot, before any view appears.
        let model = WatchModel()
        model.launch()
        self.model = model
    }

    var body: some Scene {
        WindowGroup {
            WatchRootView(model: model)
                .tint(Color("AccentColor"))
        }
    }
}
