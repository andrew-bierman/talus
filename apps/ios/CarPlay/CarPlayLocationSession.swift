import Observation
import TalusApp
import TalusCompanionCore

/// Keeps GPS on while the car is connected, then puts it back as the phone left it.
@MainActor
final class CarPlayLocationSession {
    private let locationManager: FieldLocationManager
    private var lease = CarPlayGPSLease()
    private var isActive = false

    init(locationManager: FieldLocationManager) {
        self.locationManager = locationManager
    }

    func begin() {
        guard !isActive else { return }
        isActive = true
        locationManager.reportsWhileStationary = true
        track()
    }

    func end(isNeededElsewhere: Bool) {
        guard isActive else { return }
        isActive = false
        locationManager.reportsWhileStationary = false
        if lease.shouldStopOnRelease(isNeededElsewhere: isNeededElsewhere) {
            locationManager.stopUpdating()
        }
    }

    private func track() {
        guard isActive else { return }
        // Never ask for access here: the prompt would appear on the phone while the user is driving.
        if lease.shouldStart(
            isAuthorized: locationManager.authorizationSummary.isAuthorized,
            isUpdating: locationManager.isUpdatingLocation,
            isReceivingFixes: locationManager.isReceivingFixes
        ) {
            locationManager.startUpdating()
        }
        withObservationTracking {
            _ = locationManager.authorizationSummary
            _ = locationManager.isUpdatingLocation
        } onChange: { [weak self] in
            // Observation reports a change just before it is applied, so read the new values on the next turn.
            Task { @MainActor [weak self] in
                self?.track()
            }
        }
    }
}
