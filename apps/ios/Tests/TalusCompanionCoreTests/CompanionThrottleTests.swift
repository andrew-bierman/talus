import Foundation
import Testing
@testable import TalusCompanionCore

@Suite("CompanionThrottle")
struct CompanionThrottleTests {
    @Test("Clamps negative minimumInterval to zero")
    func clampsNegativeInterval() {
        var throttle = CompanionThrottle(minimumInterval: -5)
        #expect(throttle.minimumInterval == 0)
        let t0 = Date(timeIntervalSince1970: 1_000)
        #expect(throttle.delayBeforeSending(now: t0) == nil)
        #expect(throttle.delayBeforeSending(now: t0) == nil)
    }

    @Test("Returns remaining delay within interval and allows send after interval")
    func enforcesMinimumInterval() {
        var throttle = CompanionThrottle(minimumInterval: 10)
        let t0 = Date(timeIntervalSince1970: 1_000)

        #expect(throttle.delayBeforeSending(now: t0) == nil)
        #expect(throttle.delayBeforeSending(now: t0.addingTimeInterval(3)) == 7)
        #expect(throttle.delayBeforeSending(now: t0.addingTimeInterval(9.5)) == 0.5)
        #expect(throttle.delayBeforeSending(now: t0.addingTimeInterval(10)) == nil)
        #expect(throttle.delayBeforeSending(now: t0.addingTimeInterval(12)) == 8)
    }

    @Test("Backwards clock jump does not block updates")
    func backwardsClockAllowed() {
        var throttle = CompanionThrottle(minimumInterval: 10)
        let t0 = Date(timeIntervalSince1970: 1_000)

        #expect(throttle.delayBeforeSending(now: t0) == nil)
        #expect(throttle.delayBeforeSending(now: t0.addingTimeInterval(-5)) == nil)
        #expect(throttle.delayBeforeSending(now: t0.addingTimeInterval(-2)) == 7)
    }
}
