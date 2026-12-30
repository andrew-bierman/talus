import Foundation

/// Rows under one header, after the car's section limit is applied.
public struct CarPlayListGroup: Sendable, Equatable {
    public let header: String?
    public let rows: [CarPlayRow]

    /// Joins every row into one group when the car allows too few sections, so none are lost.
    public static func groups(for sections: [CarPlaySection], maximumSectionCount: Int) -> [CarPlayListGroup] {
        guard maximumSectionCount > 0 else { return [] }
        guard sections.count > maximumSectionCount else {
            return sections.map { CarPlayListGroup(header: $0.header, rows: $0.rows) }
        }
        var totalRows = 0
        for section in sections { totalRows += section.rows.count }
        var combined: [CarPlayRow] = []
        combined.reserveCapacity(totalRows)
        for section in sections { combined.append(contentsOf: section.rows) }
        return [CarPlayListGroup(header: nil, rows: combined)]
    }
}

/// Tracks whether CarPlay turned GPS on, so that it only ever turns off updates it started itself.
public struct CarPlayGPSLease: Sendable, Equatable {
    public private(set) var isHeld = false
    private var wasAuthorized = false

    public init() {}

    /// Call on connection and whenever GPS state changes. Returns `true` when the caller should start GPS.
    ///
    /// Starts only when access is first seen as granted: GPS paused later on the phone stays paused, and
    /// GPS resumed there belongs to the phone.
    public mutating func shouldStart(isAuthorized: Bool, isUpdating: Bool, isReceivingFixes: Bool) -> Bool {
        if !isUpdating { isHeld = false }
        let isNewlyAuthorized = isAuthorized && !wasAuthorized
        wasAuthorized = isAuthorized
        guard isNewlyAuthorized, !isReceivingFixes else { return false }
        isHeld = true
        return true
    }

    /// Returns `true` when the caller should stop GPS.
    public mutating func shouldStopOnRelease(isNeededElsewhere: Bool) -> Bool {
        defer { isHeld = false }
        return isHeld && !isNeededElsewhere
    }
}
