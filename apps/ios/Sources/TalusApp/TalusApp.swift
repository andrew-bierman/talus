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
import Accessibility
import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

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
                    .accessibilityHidden(true)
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

/// Row of badges that scrolls sideways when large text makes it wider than its card.
struct TalusBadgeRow<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                content
            }
        }
    }
}

enum TalusFormatting {
    /// Formats a byte count with Apple's value-type `.byteCount(style: .file)` without allocating `ByteCountFormatter`.
    static func fileBytes(_ bytes: Int64) -> String {
        bytes.formatted(.byteCount(style: .file))
    }
}

@MainActor
enum TalusClipboard {
    static func copy(_ text: String) {
        #if canImport(UIKit) && !os(watchOS)
        UIPasteboard.general.string = text
        #elseif canImport(AppKit)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #endif
    }
}

/// Compact 1-tap copy control with Reduce Motion-aware confirmation and haptic feedback.
struct TalusCopyButton: View {
    let value: String
    let accessibilityLabelText: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var copied = false
    @State private var feedbackCount = 0

    init(_ value: String, accessibilityLabel: String) {
        self.value = value
        self.accessibilityLabelText = accessibilityLabel
    }

    var body: some View {
        Button {
            TalusClipboard.copy(value)
            feedbackCount += 1
            if reduceMotion {
                copied = true
            } else {
                withAnimation(.snappy(duration: 0.2)) {
                    copied = true
                }
            }
        } label: {
            Label(
                copied ? "Copied" : "Copy",
                systemImage: copied ? "checkmark" : "doc.on.doc"
            )
            .font(.caption.weight(.medium))
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .foregroundStyle(copied ? TalusTheme.pine : .secondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(copied ? "\(accessibilityLabelText), copied" : accessibilityLabelText)
        .sensoryFeedback(.success, trigger: feedbackCount)
        .task(id: feedbackCount) {
            guard feedbackCount > 0 else { return }
            try? await Task.sleep(for: .seconds(1.8))
            guard !Task.isCancelled else { return }
            if reduceMotion {
                copied = false
            } else {
                withAnimation(.easeOut(duration: 0.2)) {
                    copied = false
                }
            }
        }
    }
}

/// The model's current error or confirmation.
///
/// Sheets cover the root view, so each sheet shows its own copy next to the control that caused the message.
struct TalusNoticeView: View {
    let model: TalusAppModel
    /// Prefix for accessibility identifiers, telling the root copy from the copy in a sheet.
    let context: String

    var body: some View {
        if let errorMessage = model.errorMessage {
            notice(
                errorMessage,
                identifier: "\(context).notice.error",
                systemImage: "exclamationmark.triangle.fill",
                tint: .red,
                fill: Color.red.opacity(0.08),
                stroke: Color.red.opacity(0.18),
                dismissTitle: "Dismiss"
            ) {
                model.errorMessage = nil
            }
        } else if let recoveryNotice = model.recoveryNotice {
            notice(
                recoveryNotice,
                identifier: "\(context).notice.recovery",
                systemImage: "checkmark.circle.fill",
                tint: TalusTheme.pine,
                fill: TalusTheme.activeChipFill,
                stroke: TalusTheme.glassStroke,
                dismissTitle: "OK"
            ) {
                model.recoveryNotice = nil
            }
        } else if let statusBanner = model.statusBanner {
            notice(
                statusBanner,
                identifier: "\(context).notice.status",
                systemImage: "checkmark.circle.fill",
                tint: TalusTheme.pine,
                fill: TalusTheme.activeChipFill,
                stroke: TalusTheme.glassStroke,
                dismissTitle: "OK"
            ) {
                model.statusBanner = nil
            }
        }
    }

    private func notice(
        _ message: String,
        identifier: String,
        systemImage: String,
        tint: Color,
        fill: Color,
        stroke: Color,
        dismissTitle: String,
        dismiss: @escaping () -> Void
    ) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: systemImage)
                .foregroundStyle(tint)
                .accessibilityHidden(true)
            Text(message)
                .font(.footnote)
                .foregroundStyle(.primary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(identifier)
            Spacer()
            Button(dismissTitle, action: dismiss)
                .font(.footnote.weight(.semibold))
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
                .accessibilityIdentifier("\(context).notice.dismiss")
        }
        .padding(12)
        .background(fill, in: RoundedRectangle(cornerRadius: 12))
        .background(TalusTheme.parchment, in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(stroke, lineWidth: 1)
        )
        .padding(.horizontal, 16)
        .padding(.top, 10)
    }
}

extension View {
    /// Pins the model's current notice above a sheet's scrolling content.
    func talusSheetNotice(_ model: TalusAppModel) -> some View {
        safeAreaInset(edge: .top, spacing: 0) {
            TalusNoticeView(model: model, context: "sheet")
        }
    }

    /// Gives a sheet a usable size on macOS, where scrolling content otherwise collapses to a sliver.
    func talusSheetFrame() -> some View {
        #if os(macOS)
        return frame(minWidth: 560, idealWidth: 720, minHeight: 480, idealHeight: 640)
        #else
        return self
        #endif
    }

    /// Caps wide-display content width so text and overlays stay legible on Duo inner displays, iPad, and macOS.
    func talusReadableContentWidth(_ maxWidth: CGFloat? = 680) -> some View {
        frame(maxWidth: maxWidth ?? .infinity)
    }

    /// Extends a small control label to the 44-point minimum touch target on iOS.
    func talusHitTarget() -> some View {
        #if os(iOS)
        return frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        #else
        return contentShape(Rectangle())
        #endif
    }

    /// Speaks new notices to VoiceOver, which would otherwise not mention a banner appearing.
    func talusAnnouncesNotices(of model: TalusAppModel) -> some View {
        onChange(of: model.errorMessage) { _, message in
            if let message { AccessibilityNotification.Announcement(message).post() }
        }
        .onChange(of: model.recoveryNotice) { _, message in
            if let message { AccessibilityNotification.Announcement(message).post() }
        }
        .onChange(of: model.statusBanner) { _, message in
            if let message { AccessibilityNotification.Announcement(message).post() }
        }
    }
}

#if os(macOS)
/// Menu bar access to every sheet, with the same availability rules as the toolbar.
private struct TalusFieldMenuItems: View {
    let model: TalusAppModel

    var body: some View {
        Button("Search Places…") { model.activeSheet = .placeSearch }
            .keyboardShortcut("f")
            .disabled(model.installedPack == nil)
        Button("Field Navigation…") { model.activeSheet = .fieldNavigation }
            .keyboardShortcut("l")
            .disabled(model.installedPack == nil)
        Button("Packs & Integrity…") { model.activeSheet = .packIntegrity }
            .keyboardShortcut("i")
            .disabled(model.installedPacks.isEmpty)
        Divider()
        Button("Connect to Rig…") { model.activeSheet = .rigConnection }
            .keyboardShortcut("k")
    }
}
#endif

/// Reusable `Scene` entry point for the iOS 18+ and macOS 15+ app targets.
public struct TalusFieldScene: Scene {
    @State private var model: TalusAppModel

    @MainActor
    public init(model: TalusAppModel? = nil) {
        _model = State(initialValue: model ?? .shared)
    }

    public var body: some Scene {
        WindowGroup {
            TalusRootView(model: model)
                .tint(TalusTheme.pine)
        }
        #if os(macOS)
        .defaultSize(width: 1080, height: 740)
        .commands {
            // Every window would share one model, so a second one would mirror the first and its sheets.
            CommandGroup(replacing: .newItem) {}
            CommandMenu("Field") {
                TalusFieldMenuItems(model: model)
            }
        }
        #endif
    }
}
#endif
