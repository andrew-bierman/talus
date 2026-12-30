import Foundation
import Testing
@testable import TalusCompanionCore
import TalusPackCore

@Suite("CompanionProximityEngine")
struct CompanionProximityEngineTests {
    @Test("Classifies arrived, approaching, nearby, and distant zones with ETAs and snapshot helper")
    func zoneClassificationAndETA() {
        // ~111,195 m per degree of latitude
        let arrivedWp = makeWaypoint("w-arrived", name: "Camp", latitude: 40.0001, longitude: -105.0) // ~11 m
        let approachingWp = makeWaypoint("w-approach", name: "Spring", latitude: 40.0025, longitude: -105.0) // ~278 m
        let nearbyWp = makeWaypoint("w-nearby", name: "Trailhead", latitude: 40.0150, longitude: -105.0) // ~1.67 km
        let distantWp = makeWaypoint("w-distant", name: "Pass", latitude: 40.0800, longitude: -105.0) // ~8.9 km

        let snapshot = makeSnapshot(waypoints: [distantWp, nearbyWp, approachingWp, arrivedWp])
        let targets = snapshot.proximityTargets(from: trailhead, speedMetersPerSecond: 2.0)

        #expect(targets.map(\.id) == ["w-arrived", "w-approach", "w-nearby", "w-distant"])
        #expect(targets[0].zone == .arrived)
        #expect(targets[0].estimatedTimeRemainingSeconds == 0.0)
        #expect(targets[0].summary.hasPrefix("Arrived"))

        #expect(targets[1].zone == .approaching)
        #expect((targets[1].estimatedTimeRemainingSeconds ?? 0) > 100)
        #expect(targets[1].summary.contains("000° N"))
        #expect(targets[1].summary.hasSuffix("2m"))

        #expect(targets[2].zone == .nearby)
        #expect(targets[3].zone == .distant)
        #expect(targets[3].summary.contains("h "))
    }

    @Test("Applies hysteresis when stepping out of a proximity zone and emits transitions cleanly")
    func hysteresisPreventsZoneFlapping() {
        let wp = makeWaypoint("camp", name: "Camp", latitude: 40.0, longitude: -105.0)
        var engine = CompanionProximityEngine(
            config: CompanionProximityConfig(
                arrivedRadiusMeters: 50,
                approachingRadiusMeters: 500,
                nearbyRadiusMeters: 2_500,
                hysteresisMeters: 25
            )
        )

        // Frame 1: 30 m north -> enters .arrived (no prior zone, so no transition emitted yet).
        let f1 = engine.evaluate(waypoints: [wp], from: GeoCoordinate(latitude: 40.00027, longitude: -105.0))
        #expect(f1.targets.first?.zone == .arrived)
        #expect(f1.transitions.isEmpty)

        // Frame 2: 60 m north -> inside 50 + 25 = 75 m hysteresis band, stays .arrived without flapping.
        let f2 = engine.evaluate(waypoints: [wp], from: GeoCoordinate(latitude: 40.00054, longitude: -105.0))
        #expect(f2.targets.first?.zone == .arrived)
        #expect(f2.transitions.isEmpty)

        // Frame 3: 100 m north -> exceeds 75 m, transitions .arrived -> .approaching.
        let f3 = engine.evaluate(waypoints: [wp], from: GeoCoordinate(latitude: 40.00090, longitude: -105.0))
        #expect(f3.targets.first?.zone == .approaching)
        #expect(f3.transitions.count == 1)
        #expect(f3.transitions.first?.previousZone == .arrived)
        #expect(f3.transitions.first?.currentZone == .approaching)

        // Frame 4: step right back to 45 m -> re-entering a closer ring triggers immediately.
        let f4 = engine.evaluate(waypoints: [wp], from: GeoCoordinate(latitude: 40.00040, longitude: -105.0))
        #expect(f4.targets.first?.zone == .arrived)
        #expect(f4.transitions.count == 1)
        #expect(f4.transitions.first?.previousZone == .approaching)
        #expect(f4.transitions.first?.currentZone == .arrived)
    }

    @Test("Handles invalid origins, low speeds, limit <= 0, and compact ETA formatting")
    func edgeCasesAndETAFormatting() {
        let wp = makeWaypoint("w1", latitude: 40.01, longitude: -105.0)
        var engine = CompanionProximityEngine()

        let nilOrigin = engine.evaluate(waypoints: [wp], from: nil)
        #expect(nilOrigin.targets.isEmpty)

        let badOrigin = engine.evaluate(waypoints: [wp], from: GeoCoordinate(latitude: 95, longitude: -105))
        #expect(badOrigin.targets.isEmpty)

        let zeroLimit = engine.evaluate(waypoints: [wp], from: trailhead, limit: 0)
        #expect(zeroLimit.targets.isEmpty)

        // Speed below threshold yields nil ETA and omits ETA suffix from summary.
        let slow = engine.evaluate(waypoints: [wp], from: trailhead, speedMetersPerSecond: 0.05)
        #expect(slow.targets.first?.estimatedTimeRemainingSeconds == nil)
        #expect(!(slow.targets.first?.summary.contains("m") ?? false) || slow.targets.first?.summary.contains("km") == true)

        #expect(CompanionProximityEngine.formatCompactETA(seconds: 25) == "<1m")
        #expect(CompanionProximityEngine.formatCompactETA(seconds: 600) == "10m")
        #expect(CompanionProximityEngine.formatCompactETA(seconds: 3_600) == "1h")
        #expect(CompanionProximityEngine.formatCompactETA(seconds: 5_400) == "1h 30m")
    }
}
