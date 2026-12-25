import CoreLocation
import Foundation
import Observation
import TalusPackCore

struct WatchFix: Sendable, Equatable {
    let coordinate: GeoCoordinate
    let horizontalAccuracyMeters: Double
    let timestamp: Date
}

enum WatchLocationStatus: Sendable, Equatable {
    case needsPermission
    case denied
    case restricted
    case searching
    case located
}

/// The watch's own position and compass, used only while the app is on screen.
@MainActor
@Observable
final class WatchLocationProvider {
    /// A fix older than this no longer stands for the present position.
    static let maximumFixAge: TimeInterval = 30

    private(set) var fix: WatchFix?
    private(set) var isFixStale = false
    /// Degrees from true north, or `nil` when the compass has no valid reading.
    private(set) var trueHeading: Double?
    private var authorization: CLAuthorizationStatus = .notDetermined

    @ObservationIgnored private var isRunning = false
    @ObservationIgnored private var manager: CLLocationManager?
    @ObservationIgnored private var delegateProxy: WatchLocationDelegate?
    @ObservationIgnored private var expiryTask: Task<Void, Never>?

    #if DEBUG
    @ObservationIgnored private var simulation: WatchUITestSession.Location?
    #endif

    init() {
        let manager = CLLocationManager()
        manager.desiredAccuracy = kCLLocationAccuracyBest
        // Fixes must keep arriving while standing still, or the position would look out of date.
        manager.distanceFilter = kCLDistanceFilterNone
        manager.headingFilter = 2
        authorization = manager.authorizationStatus
        let proxy = WatchLocationDelegate { [weak self] event in self?.handle(event) }
        manager.delegate = proxy
        delegateProxy = proxy
        self.manager = manager
    }

    #if DEBUG
    /// Never touches CoreLocation, so no permission prompt appears.
    init(simulation: WatchUITestSession.Location) {
        self.simulation = simulation
    }
    #endif

    var status: WatchLocationStatus {
        switch authorization {
        case .notDetermined:
            return .needsPermission
        case .denied:
            return .denied
        case .restricted:
            return .restricted
        case .authorizedAlways, .authorizedWhenInUse:
            return fix == nil ? .searching : .located
        @unknown default:
            return .restricted
        }
    }

    /// The last known position while access is allowed. Check `isFixStale` before presenting it as current.
    var origin: GeoCoordinate? {
        status == .located ? fix?.coordinate : nil
    }

    func start() {
        guard !isRunning else { return }
        isRunning = true
        if let fix { scheduleExpiry(of: fix) }
        #if DEBUG
        if let simulation {
            authorization = simulation.isDenied ? .denied : .authorizedWhenInUse
            if let fix = simulation.fix { apply(fix) }
            trueHeading = simulation.heading
            return
        }
        #endif
        guard let manager else { return }
        authorization = manager.authorizationStatus
        if authorization == .notDetermined {
            manager.requestWhenInUseAuthorization()
        } else {
            startUpdatesIfAuthorized()
        }
    }

    func stop() {
        guard isRunning else { return }
        isRunning = false
        // Without updates an arrow would keep pointing the old way when the wrist turns.
        trueHeading = nil
        manager?.stopUpdatingLocation()
        manager?.stopUpdatingHeading()
    }

    private func startUpdatesIfAuthorized() {
        guard isRunning, let manager,
              authorization == .authorizedWhenInUse || authorization == .authorizedAlways
        else {
            return
        }
        manager.startUpdatingLocation()
        if CLLocationManager.headingAvailable() {
            manager.startUpdatingHeading()
        }
    }

    private func handle(_ event: WatchLocationDelegate.Event) {
        switch event {
        case .authorizationChanged(let status):
            authorization = status
            startUpdatesIfAuthorized()
        case .fix(let fix):
            apply(fix)
        case .heading(let heading):
            // Events already queued when updates stop must not bring the arrow back.
            guard isRunning else { return }
            trueHeading = heading
        }
    }

    private func apply(_ new: WatchFix) {
        if let fix {
            let age = new.timestamp.timeIntervalSince(fix.timestamp)
            guard age >= 0 else { return }
            // Fixes arrive every second; small changes would only redraw and reorder the list.
            let moved = GeoMath.distanceMeters(from: fix.coordinate, to: new.coordinate)
            guard moved >= 3 || age >= 10 || new.horizontalAccuracyMeters < fix.horizontalAccuracyMeters / 2 else {
                return
            }
        }
        fix = new
        scheduleExpiry(of: new)
    }

    private func scheduleExpiry(of fix: WatchFix) {
        expiryTask?.cancel()
        let remaining = Self.maximumFixAge + fix.timestamp.timeIntervalSinceNow
        isFixStale = remaining <= 0
        guard remaining > 0 else { return }
        expiryTask = Task { [weak self] in
            do {
                try await Task.sleep(for: .seconds(remaining))
            } catch {
                return
            }
            self?.isFixStale = true
        }
    }
}

private final class WatchLocationDelegate: NSObject, CLLocationManagerDelegate {
    enum Event: Sendable {
        case authorizationChanged(CLAuthorizationStatus)
        case fix(WatchFix)
        case heading(Double?)
    }

    private let emit: @MainActor @Sendable (Event) -> Void

    init(emit: @escaping @MainActor @Sendable (Event) -> Void) {
        self.emit = emit
        super.init()
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        send(.authorizationChanged(manager.authorizationStatus))
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let latest = locations.last, latest.horizontalAccuracy >= 0 else { return }
        let coordinate = GeoCoordinate(
            latitude: latest.coordinate.latitude,
            longitude: latest.coordinate.longitude
        )
        guard coordinate.isValid else { return }
        send(.fix(WatchFix(
            coordinate: coordinate,
            horizontalAccuracyMeters: latest.horizontalAccuracy,
            timestamp: latest.timestamp
        )))
    }

    func locationManager(_ manager: CLLocationManager, didUpdateHeading newHeading: CLHeading) {
        // Bearings are from true north, so a magnetic heading would point the arrow wrong by the declination.
        let isValid = newHeading.headingAccuracy >= 0 && newHeading.trueHeading >= 0
        send(.heading(isValid ? newHeading.trueHeading : nil))
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error) {
        // Refused access arrives as an authorization change, and CoreLocation keeps trying after other errors.
    }

    private func send(_ event: Event) {
        let emit = emit
        Task { @MainActor in emit(event) }
    }
}
