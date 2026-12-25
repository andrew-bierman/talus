import Foundation

/// Spaces out updates. The caller sends when told to, and otherwise retries after the returned delay.
public struct CompanionThrottle: Sendable, Equatable {
    public let minimumInterval: TimeInterval
    private var lastSent: Date?

    public init(minimumInterval: TimeInterval) {
        self.minimumInterval = max(0, minimumInterval)
    }

    /// Returns `nil` and marks `now` as sent when an update may go out, or the seconds left to wait.
    public mutating func delayBeforeSending(now: Date) -> TimeInterval? {
        if let lastSent {
            let elapsed = now.timeIntervalSince(lastSent)
            // A clock set backwards must not block updates until it catches up.
            if elapsed >= 0, elapsed < minimumInterval { return minimumInterval - elapsed }
        }
        lastSent = now
        return nil
    }
}
