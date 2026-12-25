import Foundation
import TalusCompanionCore
import WatchConnectivity

enum PhoneLinkEvent: Sendable {
    case reachable
    case snapshot(CompanionSnapshot)
    /// The phone sent data this version cannot use; the text says what to do.
    case unreadable(String)
}

enum PhoneLinkFailure: Error, Sendable, Equatable {
    case unreachable
    case noAnswer
    case unreadable(String)

    var message: String {
        switch self {
        case .unreachable:
            return "iPhone is out of reach. Open Talus on iPhone, keep it nearby, then try again."
        case .noAnswer:
            return "iPhone did not answer. Open Talus on iPhone, then try again."
        case .unreadable(let message):
            return message
        }
    }
}

typealias PhoneLinkEventHandler = @MainActor @Sendable (PhoneLinkEvent) -> Void
typealias PhoneLinkReplyHandler = @MainActor @Sendable (Result<CompanionReply, PhoneLinkFailure>) -> Void

/// Connection to Talus on the paired iPhone. `completion` might never be called, so callers need their own timeout.
protocol PhoneLink: Sendable {
    var isReachable: Bool { get }
    func activate()
    func send(_ command: CompanionCommand, completion: @escaping PhoneLinkReplyHandler)
}

/// Not isolated to the main actor: WatchConnectivity calls its delegate and handlers on a background queue, and
/// closures that inherit main-actor isolation would trap there. Messages are decoded before the hop because
/// `[String: Any]` is not `Sendable`.
final class WatchConnectivityLink: NSObject, PhoneLink, WCSessionDelegate {
    private let onEvent: PhoneLinkEventHandler

    init(onEvent: @escaping PhoneLinkEventHandler) {
        self.onEvent = onEvent
        super.init()
    }

    var isReachable: Bool {
        let session = WCSession.default
        return session.activationState == .activated && session.isReachable
    }

    func activate() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        session.delegate = self
        session.activate()
    }

    func send(_ command: CompanionCommand, completion: @escaping PhoneLinkReplyHandler) {
        let finish: @Sendable (Result<CompanionReply, PhoneLinkFailure>) -> Void = { result in
            Task { @MainActor in completion(result) }
        }
        guard isReachable else {
            finish(.failure(.unreachable))
            return
        }
        let message: [String: Data]
        do {
            message = try CompanionCodec.encode(command)
        } catch {
            finish(.failure(.unreadable(error.localizedDescription)))
            return
        }
        WCSession.default.sendMessage(
            message,
            replyHandler: { @Sendable reply in
                do {
                    finish(.success(try CompanionCodec.decodeReply(reply)))
                } catch {
                    finish(.failure(.unreadable(error.localizedDescription)))
                }
            },
            errorHandler: { @Sendable error in
                let isUnreachable = (error as? WCError)?.code == .notReachable
                finish(.failure(isUnreachable ? .unreachable : .noAnswer))
            }
        )
    }

    // MARK: - WCSessionDelegate

    func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: (any Error)?
    ) {
        guard activationState == .activated else { return }
        deliver(session.receivedApplicationContext)
        if session.isReachable { emit(.reachable) }
    }

    func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        deliver(applicationContext)
    }

    func sessionReachabilityDidChange(_ session: WCSession) {
        if session.isReachable { emit(.reachable) }
    }

    private func deliver(_ context: [String: Any]) {
        // Empty until the phone publishes for the first time.
        guard !context.isEmpty else { return }
        do {
            emit(.snapshot(try CompanionCodec.decodeSnapshot(context)))
        } catch {
            emit(.unreadable(error.localizedDescription))
        }
    }

    private func emit(_ event: PhoneLinkEvent) {
        let onEvent = onEvent
        Task { @MainActor in onEvent(event) }
    }
}
