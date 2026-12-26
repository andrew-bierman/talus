import Foundation

/// The track a person follows, and where they are on it.
public struct Following: Sendable {
    /// What it takes to follow the same line again after a relaunch.
    public struct Resumption: Codable, Sendable, Equatable {
        let trackID: String
        let pointLimit: Int?
        let reversed: Bool?
        /// How far along the line the person was, rounded so that it is not stored on every fix.
        let position: Double?
    }

    /// What the map draws: the whole track, or the part of the recording that leads back.
    public let track: GPXTrack
    /// `nil` until the first fix shows which end is nearer.
    public private(set) var reversed: Bool?
    public private(set) var readout: FollowReadout?
    private let line: FollowLine
    /// How many points of the recording the line holds. Later ones are the way back.
    private let pointLimit: Int?
    private var resumeAt: Double?

    /// Follows a saved track from the end that is nearer. `nil` when it has no points.
    public init?(_ track: GPXTrack) {
        self.init(track, pointLimit: nil, reversed: nil)
    }

    /// Follows a recording back to its start. Points recorded from now on do not extend the line.
    public init?(backAlong recording: GPXTrack) {
        self.init(recording, pointLimit: recording.points.count, reversed: true)
    }

    /// Takes up a line again. `nil` when its track is gone.
    public init?(_ resumption: Resumption, tracks: [GPXTrack]) {
        guard let track = tracks.first(where: { $0.id == resumption.trackID }) else { return nil }
        self.init(track, pointLimit: resumption.pointLimit, reversed: resumption.reversed)
        resumeAt = resumption.position
    }

    private init?(_ track: GPXTrack, pointLimit: Int?, reversed: Bool?) {
        let followed = pointLimit.map(track.prefix) ?? track
        guard let line = FollowLine(segments: followed.segments.map { $0.map(\.coordinate) }) else { return nil }
        self.track = followed
        self.line = line
        self.pointLimit = pointLimit
        self.reversed = reversed
    }

    public var resumption: Resumption {
        Resumption(
            trackID: track.id,
            pointLimit: pointLimit,
            reversed: reversed,
            position: (readout?.furthest ?? resumeAt).map { ($0 / 50).rounded() * 50 }
        )
    }

    /// Returns whether this fix shows that the person has just left the line.
    public mutating func move(to place: GeoCoordinate, accuracyMeters: Double) -> Bool {
        let way = reversed ?? line.startsNearerItsEnd(from: place)
        let before = readout?.state
        let next = line.follow(place, accuracyMeters: accuracyMeters, reversed: way, previous: readout, resumeAt: resumeAt)
        reversed = way
        readout = next
        return before == .onLine && next.state == .offLine
    }

    /// Does nothing before the first fix has chosen a direction.
    public mutating func turnAround() {
        guard let way = reversed else { return }
        reversed = !way
        readout = readout?.turnedRound()
    }

    public var title: String {
        switch reversed {
        case nil: track.name
        case true?: "To the start · \(track.name)"
        case false?: "To the end · \(track.name)"
        }
    }

    public var stateText: String {
        switch readout?.state {
        case nil: "Waiting for GPS"
        case .onLine: "On the line"
        case .offLine: "Off the line"
        case .arrived: "You have arrived"
        }
    }

    public func detailText(units: DistanceUnitSystem) -> String? {
        guard let readout, readout.state != .arrived else { return nil }
        let left = "\(GeoMath.formatDistance(meters: readout.metersLeft, units: units)) left"
        guard readout.state == .offLine else { return left }
        let away = GeoMath.formatDistance(meters: readout.metersToLine, units: units)
        let direction = GeoMath.cardinalDirection(forBearingDegrees: readout.bearingToLine).rawValue
        return "Line is \(away) \(direction) · \(left)"
    }
}
