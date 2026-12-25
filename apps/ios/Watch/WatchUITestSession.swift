#if DEBUG
import Foundation
import TalusCompanionCore
import TalusPackCore

/// Isolated storage, position and phone for UI tests. Release builds compile this file out.
///
/// Requires `TALUS_WATCH_UI_TEST=<uuid>`; relaunching with the same value sees the same stored snapshot. Optional:
/// - `TALUS_WATCH_UI_TEST_SNAPSHOT`: `CompanionSnapshot` JSON, delivered at launch as if the phone published it.
/// - `TALUS_WATCH_UI_TEST_LOCATION`: `lat,lon[,ageSeconds]`, or `denied`. Without it no position is found.
/// - `TALUS_WATCH_UI_TEST_HEADING`: degrees from true north. Without it there is no compass reading.
/// - `TALUS_WATCH_UI_TEST_REPLIES`: JSON object from command name to `CompanionReply`. A command that is missing gets
///   no answer. Without the variable the phone is unreachable.
struct WatchUITestSession: Sendable {
    struct Location: Sendable {
        let isDenied: Bool
        let fix: WatchFix?
        let heading: Double?
    }

    let storageDirectoryURL: URL
    let snapshot: CompanionSnapshot?
    let location: Location
    let replies: [String: CompanionReply]?

    static var current: WatchUITestSession? {
        let environment = ProcessInfo.processInfo.environment
        guard let session = environment["TALUS_WATCH_UI_TEST"], let uuid = UUID(uuidString: session) else { return nil }
        let position = environment["TALUS_WATCH_UI_TEST_LOCATION"]
        return WatchUITestSession(
            storageDirectoryURL: URL.applicationSupportDirectory
                .appending(path: "TalusWatchUITests", directoryHint: .isDirectory)
                .appending(path: uuid.uuidString, directoryHint: .isDirectory),
            snapshot: decode(CompanionSnapshot.self, from: environment["TALUS_WATCH_UI_TEST_SNAPSHOT"]),
            location: Location(
                isDenied: position == "denied",
                fix: position.flatMap(parseFix),
                heading: environment["TALUS_WATCH_UI_TEST_HEADING"].flatMap(Double.init)
            ),
            replies: decode([String: CompanionReply].self, from: environment["TALUS_WATCH_UI_TEST_REPLIES"])
        )
    }

    /// Stops on a broken fixture, which would otherwise look like a missing one.
    private static func decode<T: Decodable>(_ type: T.Type, from json: String?) -> T? {
        guard let json else { return nil }
        do {
            return try JSONDecoder().decode(type, from: Data(json.utf8))
        } catch {
            fatalError("Invalid UI test fixture for \(type): \(error)")
        }
    }

    private static func parseFix(_ raw: String) -> WatchFix? {
        let values = raw.split(separator: ",").compactMap { Double($0) }
        guard values.count >= 2 else { return nil }
        let coordinate = GeoCoordinate(latitude: values[0], longitude: values[1])
        guard coordinate.isValid else { return nil }
        // Tests run longer than a fix stays fresh, so a fix without an age never goes stale.
        let age = values.count >= 3 ? values[2] : -3_600
        return WatchFix(
            coordinate: coordinate,
            horizontalAccuracyMeters: 4.5,
            timestamp: Date(timeIntervalSinceNow: -age)
        )
    }
}

/// Plays the phone from the scripted replies, so no paired iPhone is needed.
struct ScriptedPhoneLink: PhoneLink {
    let session: WatchUITestSession
    let onEvent: PhoneLinkEventHandler

    var isReachable: Bool { session.replies != nil }

    func activate() {
        let snapshot = session.snapshot
        let onEvent = onEvent
        Task { @MainActor in
            if let snapshot { onEvent(.snapshot(snapshot)) }
        }
    }

    func send(_ command: CompanionCommand, completion: @escaping PhoneLinkReplyHandler) {
        guard let reply = session.replies?[command.rawValue] else { return }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(300))
            completion(.success(reply))
        }
    }
}
#endif
