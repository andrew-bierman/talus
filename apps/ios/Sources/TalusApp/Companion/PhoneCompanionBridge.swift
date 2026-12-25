#if canImport(SwiftUI) && os(iOS)
import Foundation
import os
import TalusCompanionCore
import UIKit
import WatchConnectivity

/// Keeps the Apple Watch app up to date and carries out its commands.
@MainActor
public final class PhoneCompanionBridge {
    public static let shared = PhoneCompanionBridge(model: .shared)

    /// Recording distance changes with every fix; the watch does not need each one.
    private static let minimumPublishInterval: TimeInterval = 5

    private let model: TalusAppModel
    private let logger = Logger(subsystem: "com.biermancollective.talus.app", category: "companion")
    private var sessionDelegate: PhoneSessionDelegate?
    private var observer: CompanionModelObserver?
    private var lastPublished: CompanionSnapshot?

    init(model: TalusAppModel) {
        self.model = model
    }

    /// Call at process launch: a watch message can start the app in the background, without any window.
    public func activate() {
        guard WCSession.isSupported(), sessionDelegate == nil else { return }
        let delegate = PhoneSessionDelegate(
            onSessionChanged: { [weak self] in self?.republish() },
            onCommand: { [weak self] command in await self?.reply(to: command) ?? [:] }
        )
        sessionDelegate = delegate
        WCSession.default.delegate = delegate
        WCSession.default.activate()

        Task {
            // Before loading finishes the model is empty, and publishing that would erase the watch's waypoints.
            await model.onLaunch()
            let observer = CompanionModelObserver(
                model: model, minimumInterval: Self.minimumPublishInterval
            ) { [weak self] snapshot, _ in
                self?.publish(snapshot)
            }
            self.observer = observer
            observer.start()
        }
    }

    /// Sends everything again, because another watch or a new install has none of what was published before.
    private func republish() {
        guard observer != nil else { return }
        lastPublished = nil
        publish(model.companionSnapshot)
    }

    /// A failure is only logged: `lastPublished` stays as it was, so the next change sends everything.
    private func publish(_ snapshot: CompanionSnapshot) {
        guard !model.hasUnreadableWaypoints else { return }
        if let lastPublished, lastPublished.hasSameContent(as: snapshot) { return }
        let session = WCSession.default
        guard session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else { return }
        do {
            try session.updateApplicationContext(try CompanionCodec.encodeFitting(snapshot))
            lastPublished = snapshot
        } catch {
            logger.error("Could not update the watch: \(error.localizedDescription, privacy: .public)")
        }
    }

    private func reply(to command: Result<CompanionCommand, any Error>) async -> [String: Data] {
        let reply: CompanionReply
        switch command {
        case .success(let command):
            reply = await model.answer(command) { UIApplication.shared.applicationState == .background }
        case .failure(let error):
            reply = CompanionReply(accepted: false, message: error.localizedDescription, snapshot: nil)
        }
        if let snapshot = reply.snapshot { publish(snapshot) }
        do {
            return try CompanionCodec.encodeFitting(reply)
        } catch {
            logger.error("Could not encode a reply: \(error.localizedDescription, privacy: .public)")
            return [:]
        }
    }
}

/// Receives WatchConnectivity callbacks on its background queue and passes on only `Sendable` values.
private final class PhoneSessionDelegate: NSObject, WCSessionDelegate, Sendable {
    private let onSessionChanged: @MainActor @Sendable () -> Void
    private let onCommand: @MainActor @Sendable (Result<CompanionCommand, any Error>) async -> [String: Data]

    init(
        onSessionChanged: @escaping @MainActor @Sendable () -> Void,
        onCommand: @escaping @MainActor @Sendable (Result<CompanionCommand, any Error>) async -> [String: Data]
    ) {
        self.onSessionChanged = onSessionChanged
        self.onCommand = onCommand
    }

    func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: (any Error)?
    ) {
        notifySessionChanged()
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}

    /// The user switched to another watch, which needs its own activation.
    func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }

    /// Reports pairing and installing the watch app, after which it has nothing to show yet.
    func sessionWatchStateDidChange(_ session: WCSession) {
        notifySessionChanged()
    }

    func session(
        _ session: WCSession,
        didReceiveMessage message: [String: Any],
        replyHandler: @escaping ([String: Any]) -> Void
    ) {
        let command = Result { try CompanionCodec.decodeCommand(message) }
        let handler = ReplyHandler(send: replyHandler)
        let answer = onCommand
        Task { @MainActor in
            handler.send(await answer(command))
        }
    }

    private func notifySessionChanged() {
        let callback = onSessionChanged
        Task { @MainActor in callback() }
    }
}

/// WatchConnectivity allows the reply from any thread but does not mark the handler `Sendable`.
private struct ReplyHandler: @unchecked Sendable {
    let send: ([String: Any]) -> Void
}
#endif
