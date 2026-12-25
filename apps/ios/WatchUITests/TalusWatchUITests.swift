import XCTest

/// End-to-end checks of the watch app with a scripted phone, position and compass.
///
/// Every test gets its own storage through `TALUS_WATCH_UI_TEST` and keeps it across relaunches. The app's Debug
/// builds read the variables below; `Watch/WatchUITestSession.swift` documents their formats.
@MainActor
final class TalusWatchUITests: XCTestCase {
    private enum Variable {
        static let session = "TALUS_WATCH_UI_TEST"
        /// `CompanionSnapshot` JSON, delivered at launch as if the phone published it.
        static let snapshot = "TALUS_WATCH_UI_TEST_SNAPSHOT"
        /// `lat,lon[,ageSeconds]`, or `denied`. Without it no position is found.
        static let location = "TALUS_WATCH_UI_TEST_LOCATION"
        /// Degrees from true north. Without it there is no compass reading.
        static let heading = "TALUS_WATCH_UI_TEST_HEADING"
        /// Command name to `CompanionReply` JSON. A missing command gets no answer; without the variable the phone
        /// is unreachable.
        static let replies = "TALUS_WATCH_UI_TEST_REPLIES"
    }

    private static let position = "39.0,-106.0"

    // Created in setUp because XCTestCase initializers are not main-actor isolated.
    private var app: XCUIApplication!
    private var session = ""

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
        session = UUID().uuidString
    }

    override func tearDown() async throws {
        app.terminate()
    }

    // MARK: - Waypoints

    func testNeverSyncedWatchSaysToOpenTheIPhoneApp() {
        launch()

        let message = element("root.neverSynced")
        scroll(to: message)
        assertLabel(of: message, contains: "Open Talus on your iPhone to sync waypoints")
        XCTAssertFalse(element("root.noWaypoints").exists)
    }

    func testSyncedPhoneWithoutWaypointsIsNotReportedAsNeverSynced() throws {
        launch([Variable.snapshot: try json(snapshot(waypoints: []))])

        let message = element("root.noWaypoints")
        scroll(to: message)
        assertLabel(of: message, contains: "Pin waypoints in Talus on iPhone")
        XCTAssertFalse(element("root.neverSynced").exists)
    }

    func testWaypointsAreSortedNearestFirstWithDistanceAndBearing() throws {
        launch([
            Variable.snapshot: try json(snapshot(totalWaypointCount: 230)),
            Variable.location: Self.position,
        ])

        let labels = scrollThroughWaypoints(expecting: 3)
        XCTAssertEqual(labels.map(\.identifier), ["waypoint.near", "waypoint.east", "waypoint.far"])
        XCTAssertTrue(labels[0].label.contains("Near Spring"), labels[0].label)
        XCTAssertTrue(labels[0].label.contains("1.11 km · 000° N"), labels[0].label)
        XCTAssertTrue(labels[1].label.contains("1.73 km · 090° E"), labels[1].label)
        XCTAssertTrue(labels[2].label.contains("3.34 km · 000° N"), labels[2].label)

        let partial = element("sync.partial")
        scroll(to: partial)
        assertLabel(of: partial, contains: "3 of 230")
    }

    func testDetailArrowAccountsForTheCompassHeading() throws {
        launch([
            Variable.snapshot: try json(snapshot()),
            Variable.location: Self.position,
            Variable.heading: "270",
        ])
        openWaypoint("east")

        // Due east seen while facing west is straight behind.
        assertLabel(of: element("detail.arrow"), contains: "6 o'clock")
        assertLabel(of: element("detail.distance"), contains: "1.73 km")
        let bearing = element("detail.bearing")
        scroll(to: bearing)
        assertLabel(of: bearing, contains: "090° E")
        let elevation = element("detail.elevation")
        scroll(to: elevation)
        assertLabel(of: elevation, contains: "3105 m")
    }

    func testWithoutCompassTheBearingIsTextAndThereIsNoArrow() throws {
        launch([Variable.snapshot: try json(snapshot()), Variable.location: Self.position])
        openWaypoint("near")

        assertLabel(of: element("detail.bearing"), contains: "000° N")
        XCTAssertFalse(element("detail.arrow").exists)
        scroll(to: element("detail.noHeading"))
    }

    func testDeniedLocationSaysHowToTurnItOn() throws {
        launch([
            Variable.snapshot: try json(snapshot()),
            Variable.location: "denied",
            Variable.heading: "0",
        ])
        openWaypoint("near")

        let notice = element("location.notice")
        scroll(to: notice)
        assertLabel(of: notice, contains: "Settings")
        XCTAssertFalse(element("detail.arrow").exists)
        XCTAssertFalse(element("detail.distance").exists)
    }

    func testOldPositionIsLabelled() throws {
        launch([Variable.snapshot: try json(snapshot()), Variable.location: "\(Self.position),600"])

        let notice = element("location.notice")
        scroll(to: notice)
        assertLabel(of: notice, contains: "Last position")
    }

    func testCachedSnapshotSurvivesRelaunch() throws {
        launch([Variable.snapshot: try json(snapshot()), Variable.location: Self.position])
        scroll(to: app.buttons["waypoint.near"])

        app.terminate()
        launch([Variable.location: Self.position])

        let waypoint = app.buttons["waypoint.near"]
        scroll(to: waypoint)
        assertLabel(of: waypoint, contains: "1.11 km")
        XCTAssertFalse(element("root.neverSynced").exists)
    }

    // MARK: - Recording

    func testRecordingStartsAndStopsThroughThePhone() throws {
        let start = Date()
        let recording: [String: Any] = [
            "name": "Morning Loop",
            "startedAt": start.timeIntervalSinceReferenceDate,
            "distanceMeters": 1_250,
            "pointCount": 40,
        ]
        launch([
            Variable.snapshot: try json(snapshot(generatedAt: start)),
            Variable.replies: try json([
                "startRecording": reply(
                    snapshot: snapshot(generatedAt: start.addingTimeInterval(1), recording: recording)
                ),
                "stopRecording": reply(snapshot: snapshot(generatedAt: start.addingTimeInterval(2))),
            ]),
        ])

        let toggle = app.buttons["recording.toggle"]
        assertLabel(of: toggle, contains: "Record Track")
        toggle.tap()
        assertLabel(of: toggle, contains: "Stop Recording")
        assertLabel(of: toggle, contains: "Morning Loop")
        assertLabel(of: toggle, contains: "1.25 km")

        assertEnabled(toggle)
        toggle.tap()
        assertLabel(of: toggle, contains: "Record Track")
        XCTAssertFalse(element("notice").exists)
    }

    func testRefusalShowsThePhonesMessage() throws {
        let refusal = "Open Talus on iPhone to start recording."
        launch([
            Variable.snapshot: try json(snapshot()),
            Variable.replies: try json(["startRecording": ["accepted": false, "message": refusal] as [String: Any]]),
        ])

        let toggle = app.buttons["recording.toggle"]
        assertAppears(toggle)
        toggle.tap()
        assertLabel(of: element("notice"), contains: refusal)
        assertLabel(of: toggle, contains: "Record Track")
        assertEnabled(toggle)
    }

    func testUnreachablePhoneSaysWhatToDo() throws {
        launch([Variable.snapshot: try json(snapshot())])

        let toggle = app.buttons["recording.toggle"]
        assertAppears(toggle)
        toggle.tap()
        assertLabel(of: element("notice"), contains: "Open Talus on iPhone")
        assertLabel(of: toggle, contains: "Record Track")
        assertEnabled(toggle)
    }

    func testCommandWithoutAnAnswerBlocksSecondTapsAndThenEnds() throws {
        launch([Variable.snapshot: try json(snapshot()), Variable.replies: "{}"])

        let toggle = app.buttons["recording.toggle"]
        assertAppears(toggle)
        toggle.tap()
        assertLabel(of: toggle, contains: "Starting")
        XCTAssertFalse(toggle.isEnabled, "A second tap must not send the command again")

        // The app gives up after 15 seconds.
        XCTAssertTrue(element("notice").waitForExistence(timeout: 40))
        assertLabel(of: element("notice"), contains: "did not answer")
        assertEnabled(toggle)
    }

    // MARK: - Fixtures

    private func snapshot(
        generatedAt: Date = Date(),
        waypoints: [[String: Any]]? = nil,
        totalWaypointCount: Int? = nil,
        recording: [String: Any]? = nil
    ) -> [String: Any] {
        // Farthest first, so an unsorted list fails the order check.
        let waypoints = waypoints ?? [
            waypoint("far", "Far Camp", "camp", latitude: 39.03, longitude: -106.0),
            waypoint("east", "East Pass", "pass", latitude: 39.0, longitude: -105.98, elevationMeters: 3_105),
            waypoint("near", "Near Spring", "water", latitude: 39.01, longitude: -106.0),
        ]
        var snapshot: [String: Any] = [
            "schemaVersion": 1,
            "generatedAt": generatedAt.timeIntervalSinceReferenceDate,
            "activePackTitle": "Sawatch Range",
            "units": "metric",
            "waypoints": waypoints,
            "totalWaypointCount": totalWaypointCount ?? waypoints.count,
        ]
        snapshot["recording"] = recording
        return snapshot
    }

    private func waypoint(
        _ id: String,
        _ name: String,
        _ category: String,
        latitude: Double,
        longitude: Double,
        elevationMeters: Double? = nil
    ) -> [String: Any] {
        var waypoint: [String: Any] = [
            "id": id, "name": name, "category": category, "latitude": latitude, "longitude": longitude,
        ]
        waypoint["elevationMeters"] = elevationMeters
        return waypoint
    }

    private func reply(snapshot: [String: Any]) -> [String: Any] {
        ["accepted": true, "snapshot": snapshot]
    }

    private func json(_ object: [String: Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: object), as: UTF8.self)
    }

    // MARK: - Interaction

    private func launch(_ environment: [String: String] = [:]) {
        app.launchEnvironment = environment.merging([Variable.session: session]) { _, new in new }
        app.launch()
    }

    private func element(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func openWaypoint(_ id: String) {
        let row = app.buttons["waypoint.\(id)"]
        scroll(to: row)
        row.tap()
        XCTAssertTrue(row.waitForNonExistence(timeout: 10), "The waypoint did not open")
    }

    /// The list creates rows only near the visible area, so this scrolls before expecting the element to exist.
    private func scroll(to target: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        _ = target.waitForExistence(timeout: 5)
        for _ in 0..<10 where !(target.exists && target.isHittable) {
            app.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(target.exists && target.isHittable, "Could not scroll to \(target)", file: file, line: line)
    }

    /// Identifiers and labels of the waypoint rows from top to bottom, including rows that leave the screen meanwhile.
    private func scrollThroughWaypoints(expecting count: Int) -> [(identifier: String, label: String)] {
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'waypoint.'"))
        var found: [(identifier: String, label: String)] = []
        for attempt in 0..<10 {
            if attempt == 0 {
                _ = rows.firstMatch.waitForExistence(timeout: 20)
            } else {
                app.swipeUp(velocity: .slow)
            }
            // One snapshot per pass, because rows can be recycled between separate queries.
            let visible = rows.allElementsBoundByIndex
                .compactMap { try? $0.snapshot() }
                .sorted { $0.frame.minY < $1.frame.minY }
            for row in visible where !found.contains(where: { $0.identifier == row.identifier }) {
                found.append((row.identifier, row.label))
            }
            if found.count >= count { break }
        }
        XCTAssertEqual(found.count, count, "Found \(found)")
        return found
    }

    // MARK: - Assertions

    private func assertAppears(_ target: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(target.waitForExistence(timeout: 20), "\(target) did not appear", file: file, line: line)
    }

    private func assertEnabled(_ target: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(wait(for: target, toMatch: "isEnabled == true"), "\(target) stayed disabled", file: file, line: line)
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
