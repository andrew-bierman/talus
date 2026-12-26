#if canImport(SwiftUI)
import Foundation
import TalusPackCore
#if os(iOS)
import UIKit
#endif

extension TalusAppModel {
    public func follow(_ track: GPXTrack) {
        startFollowing(Following(track))
    }

    /// Leads back to where the live recording began, while it goes on.
    public func followBack() {
        startFollowing(activeRecordingTrack.flatMap { Following(backAlong: $0) })
    }

    private func startFollowing(_ next: Following?) {
        guard let next else { return }
        errorMessage = nil
        following = next
        selectedTrackID = next.track.id
        selectedPlace = nil
        selectedWaypoint = nil
        mapFocusRequest += 1
        activeSheet = nil
        startFollowingFixes()
    }

    func resumeFollowing() {
        guard let saved = defaults.data(forKey: Self.followingDefaultsKey) else { return }
        guard let resumption = try? JSONDecoder().decode(Following.Resumption.self, from: saved),
              let resumed = Following(resumption, tracks: savedTracks)
        else {
            defaults.removeObject(forKey: Self.followingDefaultsKey)
            return
        }
        following = resumed
        selectedTrackID = resumed.track.id
        startFollowingFixes()
    }

    private func startFollowingFixes() {
        if let fix = locationManager.freshFix { moveAlongLine(fix) }
        guard !locationManager.isReceivingFixes else { return }
        locationManager.startUpdating()
        if !locationManager.isUpdatingLocation { errorMessage = locationManager.lastLocationError }
    }

    public func reverseFollowing() {
        following?.turnAround()
        if let fix = locationManager.freshFix { moveAlongLine(fix) }
    }

    public func stopFollowing() {
        following = nil
    }

    func moveAlongLine(_ fix: FieldGPSFix) {
        guard var next = following else { return }
        let hasLeftLine = next.move(to: fix.coordinate, accuracyMeters: fix.horizontalAccuracyMeters)
        following = next
        if hasLeftLine { vibrate() }
    }

    /// iOS ignores this while another app is open or the screen is locked. `FollowPanel` says so.
    private func vibrate() {
        #if os(iOS)
        UINotificationFeedbackGenerator().notificationOccurred(.warning)
        #endif
    }
}
#endif
