#if canImport(SwiftUI)
import Foundation
import Observation
import TalusPackCore
#if canImport(CoreLocation)
import CoreLocation
#endif

/// Snapshot of a live or simulated device GPS fix for offline puck rendering and GPX 1.1 recording.
public struct FieldGPSFix: Sendable, Equatable, Hashable {
    public let coordinate: GeoCoordinate
    public let horizontalAccuracyMeters: Double
    public let courseDegrees: Double?
    public let speedMetersPerSecond: Double?
    public let timestamp: Date

    public init(
        coordinate: GeoCoordinate,
        horizontalAccuracyMeters: Double,
        courseDegrees: Double? = nil,
        speedMetersPerSecond: Double? = nil,
        timestamp: Date = Date()
    ) {
        self.coordinate = coordinate
        self.horizontalAccuracyMeters = horizontalAccuracyMeters
        self.courseDegrees = courseDegrees
        self.speedMetersPerSecond = speedMetersPerSecond
        self.timestamp = timestamp
    }
}

/// Cross-platform summary of `CoreLocation` authorization without leaking platform-unavailable enum cases.
public enum LocationAuthorizationSummary: String, Sendable, Equatable {
    case notDetermined = "Permission Needed"
    case authorized = "GPS Ready"
    case denied = "Location Denied"
    case restricted = "Location Restricted"
    case unavailable = "GPS Unavailable"

    public var isAuthorized: Bool {
        self == .authorized
    }
}

/// Swift 6 strict-concurrency-clean `CoreLocation` manager feeding the offline GPS puck and GPX track recorder.
@MainActor
@Observable
public final class FieldLocationManager {
    public private(set) var authorizationSummary: LocationAuthorizationSummary = .notDetermined
    public private(set) var currentFix: FieldGPSFix?
    public private(set) var isUpdatingLocation = false
    public private(set) var lastLocationError: String?
    public private(set) var isUsingSimulatedFix = false

    @ObservationIgnored
    public var onFixReceived: (@MainActor (FieldGPSFix) -> Void)?
    /// Called when the user refuses location access, including while a recording waits for its first fix.
    @ObservationIgnored
    public var onAccessDenied: (@MainActor () -> Void)?

    /// Whether `currentFix` is kept up to date; after GPS is paused it is only the last known position.
    public var isReceivingFixes: Bool {
        isUpdatingLocation || isUsingSimulatedFix
    }

    /// The current fix, unless it is too old to stand for the present position.
    public var freshFix: FieldGPSFix? {
        guard let fix = currentFix else { return nil }
        return isUsingSimulatedFix || fix.timestamp.timeIntervalSinceNow > -Self.freshFixLifetime ? fix : nil
    }

    /// When `freshFix` becomes `nil` unless a newer fix arrives; `nil` when there is none or it does not expire.
    var freshFixExpiry: Date? {
        isUsingSimulatedFix ? nil : freshFix?.timestamp.addingTimeInterval(Self.freshFixLifetime)
    }

    private static let freshFixLifetime: TimeInterval = 30
    private static let movementFilterMeters = 2.0

    /// Keeps fixes arriving while standing still. Otherwise `freshFix` expires in a stopped car.
    public var reportsWhileStationary = false {
        didSet {
            #if canImport(CoreLocation)
            manager.distanceFilter = reportsWhileStationary ? kCLDistanceFilterNone : Self.movementFilterMeters
            #endif
        }
    }

    /// Keeps fixes arriving while the screen is locked or another app is open. Otherwise iOS stops them there.
    public var updatesInBackground = false {
        didSet {
            #if canImport(CoreLocation) && os(iOS)
            manager.allowsBackgroundLocationUpdates = updatesInBackground
            manager.showsBackgroundLocationIndicator = updatesInBackground
            // A pause while the person rests would end the track there.
            manager.pausesLocationUpdatesAutomatically = !updatesInBackground
            #endif
        }
    }

    #if canImport(CoreLocation)
    @ObservationIgnored
    private let manager: CLLocationManager
    @ObservationIgnored
    private var delegateProxy: LocationDelegateProxy?
    #endif

    public init() {
        #if canImport(CoreLocation)
        let clManager = CLLocationManager()
        clManager.desiredAccuracy = kCLLocationAccuracyBest
        clManager.distanceFilter = Self.movementFilterMeters
        self.manager = clManager
        self.authorizationSummary = Self.mapAuthorization(clManager.authorizationStatus)

        let proxy = LocationDelegateProxy { [weak self] event in
            guard let self else { return }
            self.handleDelegateEvent(event)
        }
        self.delegateProxy = proxy
        clManager.delegate = proxy
        #else
        self.authorizationSummary = .unavailable
        #endif
    }

    /// Requests When-In-Use permission if undetermined and starts hardware GPS updates.
    public func startUpdating() {
        lastLocationError = nil
        #if canImport(CoreLocation)
        let status = manager.authorizationStatus
        authorizationSummary = Self.mapAuthorization(status)
        switch authorizationSummary {
        case .notDetermined:
            isUpdatingLocation = true
            manager.requestWhenInUseAuthorization()
        case .authorized:
            isUpdatingLocation = true
            manager.startUpdatingLocation()
            #if os(iOS)
            if CLLocationManager.headingAvailable() {
                manager.startUpdatingHeading()
            }
            #endif
        case .denied:
            isUpdatingLocation = false
            lastLocationError = "Location access is disabled in Settings. Saved packs, place search, and manual waypoints still work offline."
        case .restricted, .unavailable:
            isUpdatingLocation = false
            lastLocationError = "Location services are unavailable on this device."
        }
        #else
        authorizationSummary = .unavailable
        isUpdatingLocation = false
        #endif
    }

    /// Stops live `CoreLocation` hardware updates while preserving any last known fix until cleared.
    public func stopUpdating() {
        isUpdatingLocation = false
        #if canImport(CoreLocation)
        manager.stopUpdatingLocation()
        #if os(iOS)
        manager.stopUpdatingHeading()
        #endif
        #endif
    }

    /// Injects a deterministic GPS fix (used by headless Simulator verification and offline demo scenes).
    public func applySimulatedFix(_ fix: FieldGPSFix) {
        guard fix.coordinate.isValid else { return }
        authorizationSummary = .authorized
        isUsingSimulatedFix = true
        currentFix = fix
        lastLocationError = nil
        onFixReceived?(fix)
    }

    /// Takes a position from the device's GPS.
    func receive(_ fix: FieldGPSFix) {
        isUsingSimulatedFix = false
        currentFix = fix
        lastLocationError = nil
        onFixReceived?(fix)
    }

    /// Parses a comma-separated `"lat,lon[,ele[,course]]"` launch fixture string into a `FieldGPSFix`.
    public static func parseSimulatedFix(_ raw: String) -> FieldGPSFix? {
        let parts = raw
            .split(separator: ",", omittingEmptySubsequences: true)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard parts.count >= 2,
              let lat = Double(parts[0]),
              let lon = Double(parts[1])
        else {
            return nil
        }
        let ele = parts.count >= 3 ? Double(parts[2]) : nil
        let course = parts.count >= 4 ? Double(parts[3]) : nil
        let coord = GeoCoordinate(latitude: lat, longitude: lon, elevationMeters: ele)
        guard coord.isValid else { return nil }
        return FieldGPSFix(
            coordinate: coord,
            horizontalAccuracyMeters: 4.5,
            courseDegrees: course,
            speedMetersPerSecond: 1.3
        )
    }

    /// Applies a CoreLocation authorization callback. Only fires `onAccessDenied`
    /// when live hardware location updates were actively requested or running, so
    /// the initial delegate-attach callback on macOS/iOS never cancels an unrelated
    /// active recording or flashes a spurious error.
    func applyAuthorizationStatus(_ mapped: LocationAuthorizationSummary) {
        guard !isUsingSimulatedFix else { return }
        authorizationSummary = mapped
        if mapped == .authorized && isUpdatingLocation {
            #if canImport(CoreLocation)
            manager.startUpdatingLocation()
            #if os(iOS)
            if CLLocationManager.headingAvailable() {
                manager.startUpdatingHeading()
            }
            #endif
            #endif
        } else if mapped == .denied || mapped == .restricted {
            let wasUpdating = isUpdatingLocation
            isUpdatingLocation = false
            if wasUpdating {
                lastLocationError = "Location access is disabled in Settings. Saved packs, place search, and manual waypoints still work offline."
                onAccessDenied?()
            }
        } else if mapped == .authorized {
            lastLocationError = nil
        }
    }

    #if canImport(CoreLocation)
    fileprivate enum DelegateEvent: Sendable {
        case authorizationChanged(Int32)
        case fix(FieldGPSFix)
        case heading(Double)
        case failed(String)
    }

    private func handleDelegateEvent(_ event: DelegateEvent) {
        switch event {
        case .authorizationChanged(let rawStatus):
            if let status = CLAuthorizationStatus(rawValue: rawStatus) {
                applyAuthorizationStatus(Self.mapAuthorization(status))
            }
        case .fix(let fix):
            receive(fix)
        case .heading(let trueHeading):
            guard let existing = currentFix, trueHeading >= 0, trueHeading.isFinite else { return }
            currentFix = FieldGPSFix(
                coordinate: existing.coordinate,
                horizontalAccuracyMeters: existing.horizontalAccuracyMeters,
                courseDegrees: trueHeading,
                speedMetersPerSecond: existing.speedMetersPerSecond,
                timestamp: existing.timestamp
            )
        case .failed(let message):
            lastLocationError = message
        }
    }

    /// The valid positions among those `CoreLocation` delivers, oldest first, as it orders them.
    nonisolated static func fixes(from locations: [CLLocation]) -> [FieldGPSFix] {
        locations.compactMap { location in
            guard location.horizontalAccuracy >= 0 else { return nil }
            let coordinate = GeoCoordinate(
                latitude: location.coordinate.latitude,
                longitude: location.coordinate.longitude,
                elevationMeters: location.verticalAccuracy >= 0 ? location.altitude : nil
            )
            guard coordinate.isValid else { return nil }
            return FieldGPSFix(
                coordinate: coordinate,
                horizontalAccuracyMeters: location.horizontalAccuracy,
                courseDegrees: location.course >= 0 ? location.course : nil,
                speedMetersPerSecond: location.speed >= 0 ? location.speed : nil,
                timestamp: location.timestamp
            )
        }
    }

    private static func mapAuthorization(_ status: CLAuthorizationStatus) -> LocationAuthorizationSummary {
        switch status {
        case .notDetermined:
            return .notDetermined
        case .restricted:
            return .restricted
        case .denied:
            return .denied
        case .authorizedAlways:
            return .authorized
        #if os(iOS)
        case .authorizedWhenInUse:
            return .authorized
        #endif
        @unknown default:
            return .unavailable
        }
    }
    #endif
}

#if canImport(CoreLocation)
private final class LocationDelegateProxy: NSObject, CLLocationManagerDelegate, @unchecked Sendable {
    private let emit: @MainActor @Sendable (FieldLocationManager.DelegateEvent) -> Void

    init(emit: @escaping @MainActor @Sendable (FieldLocationManager.DelegateEvent) -> Void) {
        self.emit = emit
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let raw = manager.authorizationStatus.rawValue
        let callback = emit
        Task { @MainActor in
            callback(.authorizationChanged(raw))
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        // iOS delivers several at once after holding them back, and a recording needs every one.
        let fixes = FieldLocationManager.fixes(from: locations)
        let callback = emit
        Task { @MainActor in
            for fix in fixes { callback(.fix(fix)) }
        }
    }

    #if os(iOS)
    func locationManager(_ manager: CLLocationManager, didUpdateHeading newHeading: CLHeading) {
        let heading = newHeading.trueHeading >= 0 ? newHeading.trueHeading : newHeading.magneticHeading
        guard heading >= 0 else { return }
        let callback = emit
        Task { @MainActor in
            callback(.heading(heading))
        }
    }
    #endif

    func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error) {
        if let clError = error as? CLError, clError.code == .locationUnknown {
            return
        }
        let message = error.localizedDescription
        let callback = emit
        Task { @MainActor in
            callback(.failed(message))
        }
    }
}
#endif
#endif
