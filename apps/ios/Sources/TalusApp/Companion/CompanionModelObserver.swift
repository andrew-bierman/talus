#if canImport(SwiftUI)
import Foundation
import Observation
import TalusCompanionCore
import TalusPackCore

/// Tells a companion surface when what it shows has changed.
///
/// Calls `onChange` immediately on start, then at most once per interval. The last change is always delivered.
@MainActor
public final class CompanionModelObserver {
    private let model: TalusAppModel
    private let minimumInterval: TimeInterval
    private let onChange: @MainActor (CompanionSnapshot, GeoCoordinate?) -> Void
    private var throttle: CompanionThrottle
    private var isRunning = false
    private var lastDelivered: (snapshot: CompanionSnapshot, origin: GeoCoordinate?)?
    private var pendingUpdate: Task<Void, Never>?
    /// Identifies the newest tracking registration; registrations cannot be cancelled, so older ones are ignored.
    private var trackingID = 0

    public init(
        model: TalusAppModel,
        minimumInterval: TimeInterval,
        onChange: @escaping @MainActor (CompanionSnapshot, GeoCoordinate?) -> Void
    ) {
        self.model = model
        self.minimumInterval = minimumInterval
        self.onChange = onChange
        self.throttle = CompanionThrottle(minimumInterval: minimumInterval)
    }

    public func start() {
        guard !isRunning else { return }
        isRunning = true
        throttle = CompanionThrottle(minimumInterval: minimumInterval)
        updateWhenDue()
    }

    public func stop() {
        isRunning = false
        trackingID += 1
        pendingUpdate?.cancel()
        pendingUpdate = nil
        lastDelivered = nil
    }

    private func updateWhenDue() {
        guard isRunning else { return }
        if let delay = throttle.delayBeforeSending(now: Date()) {
            scheduleUpdate(after: delay)
        } else {
            update()
        }
    }

    private func scheduleUpdate(after delay: TimeInterval) {
        pendingUpdate?.cancel()
        pendingUpdate = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            self?.updateWhenDue()
        }
    }

    /// Tracking is registered again only here, so changes between updates cost nothing.
    private func update() {
        pendingUpdate?.cancel()
        pendingUpdate = nil
        trackingID += 1
        let id = trackingID
        let (snapshot, origin) = withObservationTracking {
            (model.companionSnapshot, model.companionOrigin)
        } onChange: { [weak self] in
            // Runs just before the change is stored, so read the new values in a later main-actor turn.
            Task { @MainActor [weak self] in
                self?.trackedStateChanged(id: id)
            }
        }
        // A position that grows old changes no stored property, so nothing else would report that it is gone.
        if let expiry = model.locationManager.freshFixExpiry {
            scheduleUpdate(after: max(0, expiry.timeIntervalSinceNow) + 0.1)
        }

        if let last = lastDelivered, last.origin == origin, last.snapshot.hasSameContent(as: snapshot) { return }
        lastDelivered = (snapshot, origin)
        onChange(snapshot, origin)
    }

    private func trackedStateChanged(id: Int) {
        guard id == trackingID else { return }
        updateWhenDue()
    }
}
#endif
