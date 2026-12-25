import Testing
@testable import TalusCompanionCore

@Suite("CarPlay layout and GPS decisions")
struct CarPlayDecisionTests {
    @Test("A car that allows one section still gets every row", arguments: [0, 1, 2])
    func sectionLimit(limit: Int) {
        let sections = CarPlayContent.sections(
            for: makeSnapshot(waypoints: [makeWaypoint("a"), makeWaypoint("b")]), from: nil, maximumItemCount: 10
        )
        let groups = CarPlayListGroup.groups(for: sections, maximumSectionCount: limit)
        #expect(groups.count == limit)
        if limit > 0 { #expect(groups.flatMap(\.rows) == sections.flatMap(\.rows)) }
    }

    @Test("Unreadable waypoints are not reported as having none")
    func unreadableWaypoints() {
        func title(unreadable: Bool) -> String? {
            CarPlayContent.sections(
                for: makeSnapshot(), from: nil, maximumItemCount: 10, hasUnreadableWaypoints: unreadable
            ).last?.rows.first?.title
        }
        #expect(title(unreadable: false) == "No Waypoints")
        #expect(title(unreadable: true) == "Waypoints Unavailable")
    }

    @Test("GPS starts once when access is granted, and CarPlay stops only what it started")
    func leaseLifecycle() {
        var lease = CarPlayGPSLease()
        let step1 = lease.shouldStart(isAuthorized: false, isUpdating: false, isReceivingFixes: false)
        #expect(!step1)
        let step2 = lease.shouldStart(isAuthorized: true, isUpdating: false, isReceivingFixes: false)
        #expect(step2)
        let step3 = lease.shouldStart(isAuthorized: true, isUpdating: true, isReceivingFixes: true)
        #expect(!step3)
        let step4 = lease.shouldStopOnRelease(isNeededElsewhere: false)
        #expect(step4)
        #expect(!lease.isHeld)
    }

    @Test("GPS the phone already uses, paused, or needs is left alone")
    func leaseRespectsThePhone() {
        var alreadyRunning = CarPlayGPSLease()
        let step5 = alreadyRunning.shouldStart(isAuthorized: true, isUpdating: true, isReceivingFixes: true)
        #expect(!step5)
        let step6 = alreadyRunning.shouldStopOnRelease(isNeededElsewhere: false)
        #expect(!step6)

        var paused = CarPlayGPSLease()
        let step7 = paused.shouldStart(isAuthorized: true, isUpdating: false, isReceivingFixes: false)
        #expect(step7)
        let step8 = paused.shouldStart(isAuthorized: true, isUpdating: false, isReceivingFixes: false)
        #expect(!step8)
        let step9 = paused.shouldStart(isAuthorized: true, isUpdating: true, isReceivingFixes: true)
        #expect(!step9)
        let step10 = paused.shouldStopOnRelease(isNeededElsewhere: false)
        #expect(!step10, "Resumed on the phone, so it belongs there")

        var recording = CarPlayGPSLease()
        let step11 = recording.shouldStart(isAuthorized: true, isUpdating: false, isReceivingFixes: false)
        #expect(step11)
        let step12 = recording.shouldStopOnRelease(isNeededElsewhere: true)
        #expect(!step12)
    }
}
