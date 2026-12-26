#if canImport(SwiftUI)
import Accessibility
import SwiftUI
import TalusPackCore

/// Where the person is on the line they follow. The buttons stay in place however large the text is.
struct FollowPanel: View {
    let following: Following
    let units: DistanceUnitSystem
    let isRecording: Bool
    let isReceivingFixes: Bool
    let onReverse: () -> Void
    let onStop: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ViewThatFits(in: .vertical) {
                readout
                ScrollView { readout }
            }
            .frame(maxHeight: 220)
            .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 10) {
                Button(action: onReverse) {
                    Text("Reverse").frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.bordered)
                // The first fix chooses the direction, so there is nothing to turn round before it.
                .disabled(following.reversed == nil)
                .accessibilityIdentifier("follow.reverse")

                Button(action: onStop) {
                    Text("Stop following").frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("follow.stop")
            }
            .font(.subheadline.weight(.semibold))
        }
        .padding(12)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
        // Only the state is announced. The distance changes with every fix.
        .onChange(of: following.stateText) { _, state in
            AccessibilityNotification.Announcement(state).post()
        }
    }

    private var readout: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(following.title)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .accessibilityIdentifier("follow.title")
            HStack(spacing: 7) {
                Circle()
                    .fill(stateColor)
                    .frame(width: 10, height: 10)
                    .accessibilityHidden(true)
                Text(isReceivingFixes ? following.stateText : "GPS is paused")
                    .font(.headline)
                    .foregroundStyle(TalusTheme.slateInk)
                    .accessibilityIdentifier("follow.state")
            }
            if isReceivingFixes, let detail = following.detailText(units: units) {
                Text(detail)
                    .font(.subheadline.monospacedDigit().weight(.medium))
                    .foregroundStyle(TalusTheme.slateInk)
                    .accessibilityIdentifier("follow.detail")
            }
            #if os(iOS)
            Text(isRecording
                ? "The phone buzzes when you leave the line only while Talus is on screen."
                : "Keep Talus on screen. It follows you in the background only while a track records.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            #endif
            Text("Talus does not check closures, legal access or vehicle limits.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("follow.warning")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var stateColor: Color {
        guard isReceivingFixes else { return .secondary }
        return switch following.readout?.state {
        case nil: .secondary
        case .onLine: .green
        case .offLine: .orange
        case .arrived: .blue
        }
    }
}
#endif
