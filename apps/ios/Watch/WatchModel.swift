import Accessibility
import Foundation
import Observation
import TalusCompanionCore

/// Shows the phone's last snapshot, and asks the phone to act. The phone stays the source of truth.
@MainActor
@Observable
final class WatchModel {
    /// Waking Talus on the iPhone can take several seconds.
    static let replyTimeout: Duration = .seconds(15)

    let location: WatchLocationProvider
    private(set) var snapshot: CompanionSnapshot?
    /// What the phone records while no snapshot has ever arrived.
    private var recordingWithoutSnapshot: CompanionRecording?
    var recording: CompanionRecording? {
        if let snapshot { return snapshot.recording }
        return recordingWithoutSnapshot
    }
    /// Command the user is waiting for. No other command can be sent until it ends.
    private(set) var pendingCommand: CompanionCommand?
    /// Why the last command did not work, and what to do about it.
    private(set) var notice: String?

    @ObservationIgnored private let cache: CompanionSnapshotCache
    @ObservationIgnored private var link: (any PhoneLink)?
    @ObservationIgnored private var pendingID: UUID?
    @ObservationIgnored private var timeoutTask: Task<Void, Never>?
    @ObservationIgnored private var refreshThrottle = CompanionThrottle(minimumInterval: 10)
    @ObservationIgnored private var isActive = false

    #if DEBUG
    @ObservationIgnored private let testSession: WatchUITestSession?
    #endif

    init() {
        let defaultStorageURL = URL.applicationSupportDirectory.appending(path: "Talus", directoryHint: .isDirectory)
        #if DEBUG
        let session = WatchUITestSession.current
        testSession = session
        location = session.map { WatchLocationProvider(simulation: $0.location) } ?? WatchLocationProvider()
        let storageURL = session?.storageDirectoryURL ?? defaultStorageURL
        #else
        location = WatchLocationProvider()
        let storageURL = defaultStorageURL
        #endif
        cache = CompanionSnapshotCache(fileURL: storageURL.appending(path: "companion-snapshot.json"))
    }

    func launch() {
        guard link == nil else { return }
        snapshot = cache.load()
        let link = makeLink { [weak self] event in self?.handle(event) }
        self.link = link
        link.activate()
    }

    private func makeLink(onEvent: @escaping PhoneLinkEventHandler) -> any PhoneLink {
        #if DEBUG
        if let testSession {
            return ScriptedPhoneLink(session: testSession, onEvent: onEvent)
        }
        #endif
        return WatchConnectivityLink(onEvent: onEvent)
    }

    func setActive(_ active: Bool) {
        isActive = active
        updateLocation()
        refreshQuietly()
    }

    func toggleRecording() {
        perform(recording == nil ? .startRecording : .stopRecording)
    }

    func syncNow() {
        perform(.requestSnapshot)
    }

    // MARK: - Commands

    private func perform(_ command: CompanionCommand) {
        guard pendingCommand == nil, let link else { return }
        notice = nil
        guard link.isReachable else {
            show(PhoneLinkFailure.unreachable.message)
            return
        }
        let id = UUID()
        pendingID = id
        pendingCommand = command
        timeoutTask = Task { [weak self] in
            do {
                try await Task.sleep(for: Self.replyTimeout)
            } catch {
                return
            }
            self?.finish(id, command, with: .failure(.noAnswer))
        }
        link.send(command) { [weak self] result in
            self?.finish(id, command, with: result)
        }
    }

    private func finish(_ id: UUID, _ command: CompanionCommand, with result: Result<CompanionReply, PhoneLinkFailure>) {
        // An answer after the timeout still carries the newest state of the phone.
        if case .success(let reply) = result { receive(reply) }
        guard pendingID == id else { return }
        pendingID = nil
        pendingCommand = nil
        timeoutTask?.cancel()
        timeoutTask = nil

        switch result {
        case .success(let reply) where reply.accepted:
            notice = nil
        case .success(let reply):
            show(reply.message ?? Self.refusalFallback(for: command))
        case .failure(let failure):
            show(failure.message)
        }
    }

    private static func refusalFallback(for command: CompanionCommand) -> String {
        switch command {
        case .startRecording:
            return "iPhone could not start recording. Open Talus on iPhone and start it there."
        case .stopRecording:
            return "iPhone could not stop recording. Open Talus on iPhone and stop it there."
        case .requestSnapshot:
            return "iPhone could not send waypoints. Open Talus on iPhone, then try again."
        }
    }

    private func show(_ message: String) {
        notice = message
        AccessibilityNotification.Announcement(message).post()
    }

    /// Asks for the current state without blocking commands or reporting failures the user did not cause.
    private func refreshQuietly() {
        guard isActive, let link, link.isReachable, refreshThrottle.delayBeforeSending(now: Date()) == nil else { return }
        link.send(.requestSnapshot) { [weak self] result in
            guard case .success(let reply) = result else { return }
            self?.receive(reply)
        }
    }

    // MARK: - Snapshots

    private func handle(_ event: PhoneLinkEvent) {
        switch event {
        case .reachable:
            refreshQuietly()
        case .snapshot(let snapshot):
            receive(snapshot)
        case .unreadable(let message):
            show(message)
        }
    }

    private func receive(_ reply: CompanionReply) {
        if let new = reply.snapshot {
            receive(new)
        } else if let state = reply.recordingState {
            // Without a snapshot the phone could not read its waypoints, so the copy here stays.
            if let snapshot {
                guard snapshot.recording != state.recording else { return }
                receive(snapshot.replacingRecording(with: state))
            } else {
                recordingWithoutSnapshot = state.recording
            }
        }
    }

    private func receive(_ new: CompanionSnapshot) {
        if let snapshot {
            guard new != snapshot else { return }
            // A stored date in the future came from a wrong clock and must not block updates until it passes.
            let isStoredDatePlausible = snapshot.generatedAt.timeIntervalSinceNow <= 5 * 60
            if isStoredDatePlausible, new.generatedAt < snapshot.generatedAt { return }
        }
        // The state the message was about has changed.
        if (new.recording == nil) != (snapshot?.recording == nil) { notice = nil }
        snapshot = new
        updateLocation()
        do {
            try cache.save(new)
        } catch {
            show("Waypoints could not be saved on this watch. Free up storage, then sync again.")
        }
    }

    private func updateLocation() {
        // Without waypoints there is nothing to measure, so neither ask for permission nor use GPS.
        if isActive, snapshot?.waypoints.isEmpty == false {
            location.start()
        } else {
            location.stop()
        }
    }
}
