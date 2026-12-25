#if canImport(SwiftUI)
import Foundation
import TalusCompanionCore
import TalusPackCore

extension TalusAppModel {
    /// One model per process: the phone, CarPlay, and Apple Watch all show and change the same recording.
    @MainActor public static let shared = TalusAppModel()

    /// What the watch and CarPlay show, limited to `CompanionCodec.maximumWaypoints`.
    ///
    /// The distance of a recording is summed over every point, so read this at a throttled rate, not on every fix.
    public var companionSnapshot: CompanionSnapshot {
        CompanionSnapshot(
            activePackTitle: installedPack?.manifest.map.title,
            units: distanceUnits,
            waypoints: companionWaypoints(limit: CompanionCodec.maximumWaypoints).map(CompanionWaypoint.init),
            totalWaypointCount: waypoints.count,
            recording: companionRecording
        )
    }

    private var companionRecording: CompanionRecording? {
        activeRecordingTrack.map {
            CompanionRecording(
                name: $0.name,
                startedAt: $0.startedAt,
                distanceMeters: $0.distanceMeters,
                pointCount: $0.points.count
            )
        }
    }

    /// Live position only, never the pack centre, which would give wrong distances while driving or walking.
    public var companionOrigin: GeoCoordinate? {
        locationManager.freshFix?.coordinate
    }

    /// Keeps the phone's order even when only the nearest are chosen, so moving does not reshuffle an unchanged set.
    private func companionWaypoints(limit: Int) -> [FieldWaypoint] {
        guard waypoints.count > limit else { return waypoints }
        guard let origin = companionOrigin else { return Array(waypoints.prefix(limit)) }
        let nearest = waypoints.indices
            .map { (index: $0, distance: GeoMath.distanceMeters(from: origin, to: waypoints[$0].coordinate)) }
            .sorted { ($0.distance, $0.index) < ($1.distance, $1.index) }
            .prefix(limit)
        return nearest.map(\.index).sorted().map { waypoints[$0] }
    }

    /// Carries out a watch command. Repeating a command that already took effect is accepted and changes nothing.
    func answer(_ command: CompanionCommand, isInBackground: @MainActor () -> Bool) async -> CompanionReply {
        await onLaunch()
        guard command != .requestSnapshot else {
            guard !hasUnreadableWaypoints else {
                return CompanionReply(
                    accepted: false,
                    message: "Talus could not read the waypoints saved on iPhone. Open Talus on iPhone to see why.",
                    snapshot: nil,
                    recordingState: CompanionRecordingState(companionRecording)
                )
            }
            return CompanionReply(accepted: true, snapshot: companionSnapshot)
        }

        // A start or stop from the phone or an earlier message may still be writing; judge the state it leaves.
        while isChangingRecording {
            try? await Task.sleep(for: .milliseconds(50))
        }
        let previousError = errorMessage
        var refusal: String?
        switch command {
        case .startRecording where activeRecordingTrack == nil:
            if isInBackground() {
                refusal = "Open Talus on iPhone, then start recording."
            } else if await !startTrackRecording() {
                refusal = errorMessage ?? "Talus could not start recording. Try again on iPhone."
            }
        case .stopRecording where activeRecordingTrack != nil:
            await stopTrackRecording()
            if activeRecordingTrack != nil {
                refusal = errorMessage ?? "Talus could not stop recording. Try again on iPhone."
            }
        case .requestSnapshot, .startRecording, .stopRecording:
            break
        }
        // The watch shows the refusal, so it must not also wait on the phone as a banner.
        if refusal != nil { errorMessage = previousError }
        return CompanionReply(
            accepted: refusal == nil,
            message: refusal,
            // Without readable waypoints, a snapshot would erase the watch's good copy.
            snapshot: hasUnreadableWaypoints ? nil : companionSnapshot,
            recordingState: hasUnreadableWaypoints ? CompanionRecordingState(companionRecording) : nil
        )
    }
}
#endif
