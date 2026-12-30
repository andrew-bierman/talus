import CoreLocation
import XCTest

/// End-to-end checks of the iOS app against a rig served from this process on 127.0.0.1.
///
/// Every test gets its own storage through `TALUS_UI_TEST_SESSION` and keeps it across relaunches. Tests rely on
/// SwiftUI elements only, so they pass with and without MapLibre linked.
@MainActor
final class TalusUITests: XCTestCase {
    // Created in setUp because XCTestCase initializers are not main-actor isolated.
    private var app: XCUIApplication!
    private var session = ""
    private var server: FixtureRigServer?

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
        session = UUID().uuidString
        // Opening the rig sheet starts Bonjour browsing, which can raise the Local Network prompt.
        _ = addUIInterruptionMonitor(withDescription: "System permission prompt") { alert in
            for label in ["Allow", "OK"] where alert.buttons[label].exists {
                alert.buttons[label].tap()
                return true
            }
            return false
        }
    }

    override func tearDown() async throws {
        app.terminate()
        server?.stop()
        server = nil
    }

    // MARK: - Tests

    func testFirstLaunchShowsEmptyStateAndLeadsToTheRig() throws {
        launch()

        assertAppears(element("root.emptyState"))
        XCTAssertFalse(element("map.offline").exists)
        XCTAssertFalse(app.buttons["toolbar.search"].exists, "Search needs an installed pack")

        let connect = app.buttons["root.connectRig"]
        scroll(to: connect)
        connect.tap()
        assertAppears(app.navigationBars["Connect to Rig"])
        closeSheet(titled: "Connect to Rig")
        assertAppears(element("root.emptyState"))
    }

    func testUnreachableRigExplainsTheFailureInsideTheSheet() throws {
        let stopped = try FixtureRigServer(pack: FixtureTripPack())
        stopped.stop()
        launch(["TALUS_UI_TEST_RIG_ADDRESS": stopped.baseURL])
        openSheet("toolbar.connectRig", titled: "Connect to Rig")

        let check = app.buttons["rig.check"]
        scroll(to: check)
        check.tap()
        let notice = element("sheet.notice.error")
        assertAppears(notice)
        assertLabel(of: notice, contains: "Could not reach the rig at 127.0.0.1")

        app.buttons["sheet.notice.dismiss"].tap()
        XCTAssertTrue(notice.waitForNonExistence(timeout: 5))

        let download = app.buttons["rig.download"]
        scroll(to: download)
        download.tap()
        assertAppears(notice)
        assertLabel(of: notice, contains: "Could not reach the rig at 127.0.0.1")
        XCTAssertFalse(element("sheet.transfer.resume").exists, "Nothing was staged, so there is nothing to resume")
        XCTAssertTrue(download.isEnabled, "The user must be able to try again")
    }

    func testEverySheetOpensAndCloses() throws {
        try launchWithInstalledPack()

        for (button, title) in [
            ("toolbar.navigation", "Field Navigation & GPX"),
            ("toolbar.search", "Offline Place Search"),
            ("toolbar.packs", "Pack & Attribution"),
            ("toolbar.connectRig", "Connect to Rig"),
        ] {
            openSheet(button, titled: title)
            closeSheet(titled: title)
        }
        assertPackIsShown()
    }

    func testAdaptiveLayoutSurvivesPortraitAndLandscapeRotation() throws {
        try launchWithInstalledPack()

        let map = element("map.offline")
        assertAppears(map)
        let portraitFrame = map.frame
        XCTAssertGreaterThan(portraitFrame.width, 0, "Map must have non-zero width in portrait")
        XCTAssertGreaterThan(portraitFrame.height, 0, "Map must have non-zero height in portrait")

        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }

        assertPackIsShown()
        let landscapeFrame = map.frame
        XCTAssertGreaterThan(landscapeFrame.width, 0, "Map must have non-zero width in landscape/wide layout")
        XCTAssertGreaterThan(landscapeFrame.height, 0, "Map must have non-zero height in landscape/wide layout")

        let windowFrame = app.windows.firstMatch.frame
        XCTAssertTrue(
            windowFrame.intersects(landscapeFrame),
            "Map frame \(landscapeFrame) must stay within window \(windowFrame)"
        )

        openSheet("toolbar.packs", titled: "Pack & Attribution")
        closeSheet(titled: "Pack & Attribution")

        XCUIDevice.shared.orientation = .portrait
        assertPackIsShown()
    }

    func testDownloadedPackSurvivesOfflineRelaunchAndStaysSearchable() throws {
        let rig = try startServer()
        launch(["TALUS_UI_TEST_RIG_ADDRESS": rig.baseURL])
        openSheet("toolbar.connectRig", titled: "Connect to Rig")
        let check = app.buttons["rig.check"]
        scroll(to: check)
        check.tap()
        assertLabel(of: element("sheet.notice.status"), contains: "trip pack ready")

        let download = app.buttons["rig.download"]
        scroll(to: download)
        download.tap()
        assertPackIsShown()

        rig.stop()
        relaunch(["TALUS_UI_TEST_RIG_ADDRESS": rig.baseURL])
        assertPackIsShown()
        XCTAssertFalse(element("root.emptyState").exists)

        openSheet("toolbar.packs", titled: "Pack & Attribution")
        let verify = app.buttons["integrity.verify"]
        scroll(to: verify)
        verify.tap()
        assertAppears(element("integrity.verified"))
        closeSheet(titled: "Pack & Attribution")

        openSheet("toolbar.search", titled: "Offline Place Search")
        search(for: "zzzz")
        assertAppears(element("search.noMatches"))
        app.buttons["Clear search"].tap()
        search(for: "Turquoise")
        let result = app.buttons["search.result.Turquoise Lake"]
        assertAppears(result)
        XCTAssertFalse(app.buttons["search.result.Leadville"].exists)
        result.tap()

        assertLabel(of: element("root.selectedPlace"), contains: "Turquoise Lake")
        XCTAssertFalse(app.navigationBars["Offline Place Search"].exists, "Choosing a place returns to the map")
    }

    /// Skipped unless the app was built with a pack in `SampleRegion` (scripts/sample-region.sh).
    func testSampleRegionCanBeTriedWithoutARig() throws {
        launch()
        assertAppears(element("root.emptyState"))
        let sample = app.buttons["root.trySample"]
        guard sample.waitForExistence(timeout: 2) else {
            throw XCTSkip("This build carries no sample region")
        }
        scroll(to: sample)
        sample.tap()
        assertAppears(app.navigationBars["Leadville, Colorado"])
        assertAppears(element("map.offline"))

        openSheet("toolbar.search", titled: "Offline Place Search")
        search(for: "Leadville")
        assertAppears(app.buttons["search.result.Leadville Junction"])
        closeSheet(titled: "Offline Place Search")

        relaunch()
        assertAppears(app.navigationBars["Leadville, Colorado"])
        XCTAssertFalse(element("root.emptyState").exists)
    }

    func testPausedDownloadResumesFromStagedBytes() throws {
        let rig = try startServer(stallMapAfterBytes: 192 * 1024)
        launch(["TALUS_UI_TEST_RIG_ADDRESS": rig.baseURL])
        openSheet("toolbar.connectRig", titled: "Connect to Rig")
        let download = app.buttons["rig.download"]
        scroll(to: download)
        download.tap()

        // Wait until a chunk is on disk; before that a pause has nothing to resume.
        let bytes = element("sheet.transfer.bytes")
        assertAppears(bytes)
        XCTAssertTrue(wait(for: bytes, toMatch: "NOT (label BEGINSWITH 'Zero')"), "No bytes were staged")

        let pause = app.buttons["sheet.transfer.pause"]
        scroll(to: pause)
        pause.tap()
        let resume = app.buttons["sheet.transfer.resume"]
        assertAppears(resume)
        XCTAssertFalse(element("sheet.notice.error").exists, "Pausing is not an error")

        // The interrupted transfer is still offered after the app was closed.
        relaunch(["TALUS_UI_TEST_RIG_ADDRESS": rig.baseURL])
        let rootResume = app.buttons["root.transfer.resume"]
        assertAppears(rootResume)
        rootResume.tap()
        assertPackIsShown()
        XCTAssertFalse(rootResume.exists)
        XCTAssertEqual(rig.mapRanges.count, 1, "Expected one ranged request, got \(rig.mapRanges)")
    }

    func testSavedWaypointSurvivesRelaunchAndIsDeletedOnlyAfterConfirmation() throws {
        try launchWithInstalledPack()
        openSheet("toolbar.navigation", titled: "Field Navigation & GPX")

        let name = app.textFields["waypoint.name"]
        scroll(to: name)
        name.tap()
        name.typeText("Snow Cache\n")
        let save = app.buttons["waypoint.save"]
        scroll(to: save)
        save.tap()
        assertLabel(of: element("sheet.notice.status"), contains: "Snow Cache")
        closeSheet(titled: "Field Navigation & GPX")
        assertLabel(of: element("root.selectedWaypoint"), contains: "Snow Cache")

        server?.stop()
        relaunch()
        openSheet("toolbar.navigation", titled: "Field Navigation & GPX")
        let delete = app.buttons["Delete Snow Cache"]
        scroll(to: delete)

        delete.tap()
        assertAppears(app.alerts.firstMatch)
        app.alerts.buttons["Cancel"].tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertTrue(delete.exists, "Cancel must keep the waypoint")

        delete.tap()
        assertAppears(app.alerts.firstMatch)
        app.alerts.buttons["Delete"].tap()
        XCTAssertTrue(delete.waitForNonExistence(timeout: 10))
    }

    func testRecordedTrackSurvivesRelaunch() throws {
        launch([
            "TALUS_INITIAL_SHEET": "fieldNavigation",
            "TALUS_SIMULATED_GPS": "39.2508,-106.2925,3100",
        ])
        assertAppears(app.navigationBars["Field Navigation & GPX"])
        let record = app.buttons["navigation.record"]
        scroll(to: record)
        record.tap()
        let finish = app.buttons["navigation.finishRecording"]
        assertAppears(finish)
        scroll(to: finish)
        finish.tap()
        assertLabel(of: element("sheet.notice.status"), contains: "Saved GPX")

        relaunch(["TALUS_INITIAL_SHEET": "fieldNavigation"])
        assertAppears(app.navigationBars["Field Navigation & GPX"])
        scroll(to: app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Delete Field Track'")).firstMatch)
    }

    func testDeniedLocationEndsTheEmptyRecordingAndSaysWhy() throws {
        app.resetAuthorizationStatus(for: .location)
        launch(["TALUS_INITIAL_SHEET": "fieldNavigation"])
        assertAppears(app.navigationBars["Field Navigation & GPX"])
        let record = app.buttons["navigation.record"]
        scroll(to: record)
        record.tap()

        // The button text uses a typographic apostrophe, so match only its start.
        let prompt = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        assertAppears(prompt)
        prompt.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Don'")).firstMatch.tap()

        let notice = element("sheet.notice.error")
        assertAppears(notice)
        assertLabel(of: notice, contains: "Location access is disabled")
        assertAppears(record)
        XCTAssertFalse(app.buttons["navigation.finishRecording"].exists, "No recording may be left running")
    }

    func testRecordingGoesOnWhileAnotherAppIsOpen() throws {
        moveDevice(latitude: 39.2500)
        app.resetAuthorizationStatus(for: .location)
        launch(["TALUS_INITIAL_SHEET": "fieldNavigation"])
        let record = app.buttons["navigation.record"]
        scroll(to: record)
        record.tap()
        allowLocation()
        let points = app.staticTexts.matching(NSPredicate(format: "label MATCHES '[0-9]+ pts'")).firstMatch
        XCTAssertTrue(wait(for: points, toMatch: "label != '0 pts'"), "No first point")
        let before = try XCTUnwrap(Int(points.label.prefix { $0.isNumber }))

        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10))
        // Without background updates only the last of these would arrive, on return.
        for step in 1...6 {
            moveDevice(latitude: 39.2500 + Double(step) / 1_000)
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 3))
        }
        app.activate()
        assertAppears(points)
        let after = try XCTUnwrap(Int(points.label.prefix { $0.isNumber }))
        XCTAssertGreaterThanOrEqual(after - before, 5, "Points were lost in the background")

        let finish = app.buttons["navigation.finishRecording"]
        scroll(to: finish)
        finish.tap()
        assertLabel(of: element("sheet.notice.status"), contains: "Saved GPX")
    }

    func testOpenedRouteIsFollowedAcrossARelaunch() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("Ridge.gpx")
        try Data("""
        <gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
          <rte><rtept lat="39.2500" lon="-106.3000"/><rtept lat="39.2700" lon="-106.3000"/></rte>
        </gpx>
        """.utf8).write(to: file)
        moveDevice(latitude: 39.2505)
        app.resetAuthorizationStatus(for: .location)
        try launchWithInstalledPack()
        server?.stop()

        app.open(file)
        assertLabel(of: element("import.summary"), contains: "1 track")
        app.buttons["import.save"].tap()
        assertLabel(of: element("root.notice.status"), contains: "Imported 1 track")

        openSheet("toolbar.navigation", titled: "Field Navigation & GPX")
        let follow = app.buttons["Follow Ridge"]
        scroll(to: follow)
        follow.tap()
        allowLocation()
        assertLabel(of: element("follow.state"), contains: "On the line")
        assertLabel(of: element("follow.title"), contains: "To the end · Ridge")
        assertLabel(of: element("follow.warning"), contains: "Talus does not check closures")

        moveDevice(latitude: 39.2600, longitude: -106.2950)
        assertLabel(of: element("follow.state"), contains: "Off the line")
        assertLabel(of: element("follow.detail"), contains: " W · ")

        relaunch()
        assertPackIsShown()
        assertLabel(of: element("follow.title"), contains: "To the end · Ridge")
        moveDevice(latitude: 39.2610)
        assertLabel(of: element("follow.state"), contains: "On the line")

        relaunch(textSize: "UICTContentSizeCategoryAccessibilityXXXL")
        assertPackIsShown()
        moveDevice(latitude: 39.2700)
        assertLabel(of: element("follow.state"), contains: "You have arrived")
        for control in [element("follow.state"), app.buttons["follow.reverse"], app.buttons["follow.stop"]] {
            XCTAssertTrue(control.isHittable, "\(control) is out of reach with the largest text")
            XCTAssertTrue(app.frame.contains(control.frame), "\(control) is cut off with the largest text")
        }
        app.buttons["follow.stop"].tap()
        XCTAssertTrue(element("follow.state").waitForNonExistence(timeout: 5))
    }

    // MARK: - App lifecycle

    private func startServer(stallMapAfterBytes: Int? = nil) throws -> FixtureRigServer {
        let started = try FixtureRigServer(pack: FixtureTripPack(), stallMapAfterBytes: stallMapAfterBytes)
        server = started
        return started
    }

    private func launch(_ environment: [String: String] = [:], textSize: String? = nil) {
        app.launchArguments = textSize.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? []
        app.launchEnvironment = environment.merging(["TALUS_UI_TEST_SESSION": session]) { _, new in new }
        app.launch()
    }

    private func relaunch(_ environment: [String: String] = [:], textSize: String? = nil) {
        app.terminate()
        launch(environment, textSize: textSize)
    }

    private func launchWithInstalledPack() throws {
        let rig = try startServer()
        launch(["TALUS_MANIFEST_URL": rig.manifestURL, "TALUS_AUTO_DOWNLOAD": "1"])
        assertPackIsShown()
    }

    // MARK: - Location

    private func moveDevice(latitude: Double, longitude: Double = -106.3000) {
        XCUIDevice.shared.location = XCUILocation(location: CLLocation(latitude: latitude, longitude: longitude))
    }

    private func allowLocation() {
        let prompt = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        assertAppears(prompt)
        prompt.buttons["Allow While Using App"].tap()
    }

    // MARK: - Interaction

    private func element(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func openSheet(_ button: String, titled title: String) {
        let opener = app.buttons[button]
        assertAppears(opener)
        opener.tap()
        assertAppears(app.navigationBars[title])
    }

    private func closeSheet(titled title: String) {
        app.buttons["sheet.close"].tap()
        XCTAssertTrue(app.navigationBars[title].waitForNonExistence(timeout: 10), "\(title) did not close")
    }

    private func search(for query: String) {
        let field = app.textFields["search.field"]
        assertAppears(field)
        field.tap()
        field.typeText("\(query)\n")
    }

    /// Lazy grids create cards only near the visible area, so this scrolls before expecting the element to exist.
    private func scroll(to target: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        _ = target.waitForExistence(timeout: 2)
        for _ in 0..<12 where !(target.exists && target.isHittable) {
            app.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(target.exists && target.isHittable, "Could not scroll to \(target)", file: file, line: line)
    }

    // MARK: - Assertions

    private func assertPackIsShown(file: StaticString = #filePath, line: UInt = #line) {
        assertAppears(app.navigationBars[FixtureTripPack.title], file: file, line: line)
        assertAppears(element("map.offline"), file: file, line: line)
    }

    private func assertAppears(_ target: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(target.waitForExistence(timeout: 20), "\(target) did not appear", file: file, line: line)
    }

    private func assertLabel(
        of target: XCUIElement,
        contains text: String,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        assertAppears(target, file: file, line: line)
        XCTAssertTrue(
            wait(for: target, toMatch: "label CONTAINS %@", text),
            "Expected a label containing '\(text)', got '\(target.label)'",
            file: file,
            line: line
        )
    }

    private func wait(for target: XCUIElement, toMatch format: String, _ arguments: String...) -> Bool {
        let predicate = NSPredicate(format: format, argumentArray: arguments)
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: target)
        return XCTWaiter().wait(for: [expectation], timeout: 10) == .completed
    }
}
