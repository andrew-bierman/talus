#if canImport(SwiftUI)
import SwiftUI

struct TalusEmptyPackOnboardingView: View {
    let onboardingColumns: [GridItem]
    let maxWidth: CGFloat
    let onConnectRig: () -> Void
    /// `nil` in a build without a bundled sample region.
    let onTrySample: (() -> Void)?
    let isInstallingSample: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("Offline Field Library")
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(TalusTheme.slateInk)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("root.emptyState")

                Text("Download regional PMTiles basemaps and SQLite place indexes from your Talus appliance over local Wi-Fi. After SHA-256 verification, maps, search, GPS track recording, and waypoints run on device without internet or server access.")
                    .font(.body)
                    .foregroundStyle(TalusTheme.slateInk)

                if let onTrySample {
                    Button(action: onTrySample) {
                        Label(
                            isInstallingSample ? "Opening Sample Region…" : "Try the Sample Region",
                            systemImage: "map"
                        )
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                    }
                    .buttonStyle(.bordered)
                    .disabled(isInstallingSample)
                    .accessibilityIdentifier("root.trySample")

                    Text("No rig yet? Leadville, Colorado is included in the app, with its offline map and place search.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }

                LazyVGrid(columns: onboardingColumns, alignment: .leading, spacing: 12) {
                    onboardingCard(
                        icon: "wifi",
                        title: "Connect on Local Wi-Fi",
                        detail: "Discover talus.local via Bonjour or enter the rig's LAN IP when hotspots filter multicast."
                    )
                    onboardingCard(
                        icon: "arrow.down.doc",
                        title: "Stage with HTTP Range",
                        detail: "Interrupted transfers keep partial bytes and resume with If-Match and Content-Range checks."
                    )
                    onboardingCard(
                        icon: "checkmark.shield",
                        title: "Switch Packs Offline",
                        detail: "Store multiple regional trip packs on device and switch active coverage atomically."
                    )
                    onboardingCard(
                        icon: "location.north.line",
                        title: "Record GPX & Waypoints",
                        detail: "Follow your live GPS puck, read true bearing to waypoints, and export GPX 1.1 tracks offline."
                    )
                }

                Button(action: onConnectRig) {
                    Label("Connect to Talus Rig", systemImage: "antenna.radiowaves.left.and.right")
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("root.connectRig")
            }
            .frame(maxWidth: maxWidth, alignment: .leading)
            .padding(24)
            .frame(maxWidth: .infinity)
        }
    }

    private func onboardingCard(icon: String, title: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(title, systemImage: icon)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(TalusTheme.slateInk)
            Text(detail)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
    }
}
#endif
