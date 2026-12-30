import Foundation
import TalusPackCore

/// Proximity ring around a saved waypoint for Apple Watch & CarPlay arrival/approach readouts.
public enum CompanionProximityZone: String, Sendable, Equatable, Hashable, Codable, Comparable {
    case arrived
    case approaching
    case nearby
    case distant

    private var rank: Int {
        switch self {
        case .arrived: return 0
        case .approaching: return 1
        case .nearby: return 2
        case .distant: return 3
        }
    }

    public static func < (lhs: CompanionProximityZone, rhs: CompanionProximityZone) -> Bool {
        lhs.rank < rhs.rank
    }
}

/// Configurable distance thresholds and hysteresis margin for companion waypoint proximity alerts.
public struct CompanionProximityConfig: Sendable, Equatable, Hashable, Codable {
    public let arrivedRadiusMeters: Double
    public let approachingRadiusMeters: Double
    public let nearbyRadiusMeters: Double
    public let hysteresisMeters: Double
    public let minimumSpeedForETAMetersPerSecond: Double

    public static let `default` = CompanionProximityConfig()

    public init(
        arrivedRadiusMeters: Double = 50.0,
        approachingRadiusMeters: Double = 500.0,
        nearbyRadiusMeters: Double = 2_500.0,
        hysteresisMeters: Double = 25.0,
        minimumSpeedForETAMetersPerSecond: Double = 0.25
    ) {
        let arrived = max(1.0, arrivedRadiusMeters.isFinite ? arrivedRadiusMeters : 50.0)
        let approaching = max(arrived, approachingRadiusMeters.isFinite ? approachingRadiusMeters : 500.0)
        let nearby = max(approaching, nearbyRadiusMeters.isFinite ? nearbyRadiusMeters : 2_500.0)
        let hysteresis = max(0.0, hysteresisMeters.isFinite ? hysteresisMeters : 25.0)
        let minSpeed = max(0.05, minimumSpeedForETAMetersPerSecond.isFinite ? minimumSpeedForETAMetersPerSecond : 0.25)

        self.arrivedRadiusMeters = arrived
        self.approachingRadiusMeters = approaching
        self.nearbyRadiusMeters = nearby
        self.hysteresisMeters = hysteresis
        self.minimumSpeedForETAMetersPerSecond = minSpeed
    }
}

/// Ranked waypoint proximity readout for Apple Watch and CarPlay companion surfaces.
public struct CompanionProximityTarget: Sendable, Equatable, Identifiable {
    public let waypoint: CompanionWaypoint
    public let distanceMeters: Double
    public let bearingDegrees: Double
    public let zone: CompanionProximityZone
    public let estimatedTimeRemainingSeconds: TimeInterval?
    public let summary: String

    public init(
        waypoint: CompanionWaypoint,
        distanceMeters: Double,
        bearingDegrees: Double,
        zone: CompanionProximityZone,
        estimatedTimeRemainingSeconds: TimeInterval?,
        summary: String
    ) {
        self.waypoint = waypoint
        self.distanceMeters = distanceMeters
        self.bearingDegrees = bearingDegrees
        self.zone = zone
        self.estimatedTimeRemainingSeconds = estimatedTimeRemainingSeconds
        self.summary = summary
    }

    public var id: String { waypoint.id }
}

/// Emitted when a waypoint crosses from one `CompanionProximityZone` into another after hysteresis filtering.
public struct CompanionProximityTransition: Sendable, Equatable {
    public let waypoint: CompanionWaypoint
    public let previousZone: CompanionProximityZone
    public let currentZone: CompanionProximityZone
    public let distanceMeters: Double

    public init(
        waypoint: CompanionWaypoint,
        previousZone: CompanionProximityZone,
        currentZone: CompanionProximityZone,
        distanceMeters: Double
    ) {
        self.waypoint = waypoint
        self.previousZone = previousZone
        self.currentZone = currentZone
        self.distanceMeters = distanceMeters
    }
}

/// Stateful hysteresis proximity tracker for companion waypoint approach and arrival readouts.
public struct CompanionProximityEngine: Sendable, Equatable {
    public let config: CompanionProximityConfig
    private var lastZoneByWaypointID: [String: CompanionProximityZone] = [:]

    public init(config: CompanionProximityConfig = .default) {
        self.config = config
    }

    public mutating func reset() {
        lastZoneByWaypointID.removeAll()
    }

    /// Evaluates proximity zones, transitions, and optional ETAs for `waypoints` from `origin`.
    public mutating func evaluate(
        waypoints: [CompanionWaypoint],
        from origin: GeoCoordinate?,
        speedMetersPerSecond: Double? = nil,
        units: DistanceUnitSystem = .metric,
        limit: Int = .max
    ) -> (targets: [CompanionProximityTarget], transitions: [CompanionProximityTransition]) {
        guard limit > 0, let origin = CompanionWaypointList.usableOrigin(origin) else {
            return ([], [])
        }

        let validWaypoints = waypoints.filter {
            GeoCoordinate(latitude: $0.latitude, longitude: $0.longitude).isValid
        }
        let validIDs = Set(validWaypoints.map(\.id))
        lastZoneByWaypointID = lastZoneByWaypointID.filter { validIDs.contains($0.key) }

        let usableSpeed: Double? = speedMetersPerSecond.flatMap { speed in
            speed.isFinite && speed >= config.minimumSpeedForETAMetersPerSecond ? speed : nil
        }

        var targets: [CompanionProximityTarget] = []
        targets.reserveCapacity(validWaypoints.count)
        var transitions: [CompanionProximityTransition] = []

        for waypoint in validWaypoints {
            let distance = GeoMath.distanceMeters(from: origin, to: waypoint.coordinate)
            let bearing = GeoMath.initialBearingDegrees(from: origin, to: waypoint.coordinate)
            let previous = lastZoneByWaypointID[waypoint.id]
            let zone = classify(distanceMeters: distance, previousZone: previous)

            if let previous, previous != zone {
                transitions.append(
                    CompanionProximityTransition(
                        waypoint: waypoint,
                        previousZone: previous,
                        currentZone: zone,
                        distanceMeters: distance
                    )
                )
            }
            lastZoneByWaypointID[waypoint.id] = zone

            let eta: TimeInterval? = zone == .arrived
                ? 0.0
                : usableSpeed.map { distance / $0 }

            let summary = formatSummary(
                zone: zone,
                distanceMeters: distance,
                bearingDegrees: bearing,
                etaSeconds: eta,
                units: units
            )

            targets.append(
                CompanionProximityTarget(
                    waypoint: waypoint,
                    distanceMeters: distance,
                    bearingDegrees: bearing,
                    zone: zone,
                    estimatedTimeRemainingSeconds: eta,
                    summary: summary
                )
            )
        }

        targets.sort {
            ($0.distanceMeters, $0.waypoint.name, $0.id) < ($1.distanceMeters, $1.waypoint.name, $1.id)
        }
        transitions.sort {
            ($0.currentZone, $0.distanceMeters, $0.waypoint.id) < ($1.currentZone, $1.distanceMeters, $1.waypoint.id)
        }

        return (Array(targets.prefix(limit)), transitions)
    }

    /// Stateless single-frame evaluation for Watch and CarPlay snapshot views.
    public static func targets(
        for snapshot: CompanionSnapshot,
        from origin: GeoCoordinate?,
        speedMetersPerSecond: Double? = nil,
        config: CompanionProximityConfig = .default,
        limit: Int = .max
    ) -> [CompanionProximityTarget] {
        var engine = CompanionProximityEngine(config: config)
        return engine.evaluate(
            waypoints: snapshot.waypoints,
            from: origin,
            speedMetersPerSecond: speedMetersPerSecond,
            units: snapshot.units,
            limit: limit
        ).targets
    }

    private func classify(
        distanceMeters: Double,
        previousZone: CompanionProximityZone?
    ) -> CompanionProximityZone {
        // Entering a closer ring always happens immediately at the threshold;
        // leaving a ring requires clearing threshold + hysteresis to avoid GPS jitter flapping.
        if distanceMeters <= config.arrivedRadiusMeters {
            return .arrived
        }
        if previousZone == .arrived, distanceMeters <= config.arrivedRadiusMeters + config.hysteresisMeters {
            return .arrived
        }
        if distanceMeters <= config.approachingRadiusMeters {
            return .approaching
        }
        if previousZone == .approaching, distanceMeters <= config.approachingRadiusMeters + config.hysteresisMeters {
            return .approaching
        }
        if distanceMeters <= config.nearbyRadiusMeters {
            return .nearby
        }
        if previousZone == .nearby, distanceMeters <= config.nearbyRadiusMeters + config.hysteresisMeters {
            return .nearby
        }
        return .distant
    }

    private func formatSummary(
        zone: CompanionProximityZone,
        distanceMeters: Double,
        bearingDegrees: Double,
        etaSeconds: TimeInterval?,
        units: DistanceUnitSystem
    ) -> String {
        if zone == .arrived {
            return distanceMeters < 0.5
                ? "Arrived"
                : "Arrived · \(GeoMath.formatDistance(meters: distanceMeters, units: units))"
        }
        let base = "\(GeoMath.formatDistance(meters: distanceMeters, units: units)) · \(GeoMath.formatBearing(degrees: bearingDegrees))"
        guard let etaSeconds, etaSeconds.isFinite, etaSeconds > 0 else {
            return base
        }
        return "\(base) · \(Self.formatCompactETA(seconds: etaSeconds))"
    }

    static func formatCompactETA(seconds: TimeInterval) -> String {
        let clamped = max(1, Int(seconds.rounded()))
        if clamped < 60 {
            return "<1m"
        }
        let totalMinutes = Int((Double(clamped) / 60.0).rounded())
        if totalMinutes < 60 {
            return "\(totalMinutes)m"
        }
        let hours = totalMinutes / 60
        let minutes = totalMinutes % 60
        return minutes == 0 ? "\(hours)h" : "\(hours)h \(minutes)m"
    }
}
