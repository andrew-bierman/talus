#if canImport(SwiftUI)
import Foundation
import Observation
import os
import TalusPackCore
#if os(iOS)
import UIKit
#endif

/// Active modal sheet in the Talus SwiftUI field companion.
public enum TalusSheetDestination: String, Identifiable, Sendable {
    case rigConnection
    case placeSearch
    case packIntegrity
    case fieldNavigation
    case gpxImport

    public var id: String { rawValue }
}

/// Observable state coordinator for Rig Discovery, Multi-Pack Storage, Offline MapLibre, SQLite Search,
/// CoreLocation GPS Puck, Waypoints, and Atomic GPX 1.1 Track Recording.
@MainActor
@Observable
public final class TalusAppModel {
    public var rigAddress: String {
        didSet {
            defaults.set(rigAddress, forKey: Self.rigAddressDefaultsKey)
            if rigAddress != oldValue { discardRigReadiness() }
        }
    }
    public var customManifestURL: String {
        didSet { defaults.set(customManifestURL, forKey: Self.manifestOverrideDefaultsKey) }
    }
    public var distanceUnits: DistanceUnitSystem {
        didSet { defaults.set(distanceUnits.rawValue, forKey: Self.distanceUnitsDefaultsKey) }
    }

    public private(set) var installedPack: InstalledPack?
    public private(set) var installedPacks: [InstalledPack] = []
    public private(set) var integrityReport: PackIntegrityReport?
    public private(set) var integrityFailure: String?
    public private(set) var isVerifyingIntegrity = false
    /// Version of the stored pack being activated or removed, so its card can show progress and refuse repeat taps.
    public private(set) var busyPackVersionID: String?
    public private(set) var rigHealth: HealthStatus?
    public private(set) var rigInventory: LibraryInventory?
    public private(set) var isCheckingRig = false

    public private(set) var isTransferring = false
    public private(set) var isPausingTransfer = false
    public private(set) var transferProgress: TransferProgress?
    public private(set) var hasResumableTransfer = false
    /// The last transfer stopped because this device is short of free space.
    public private(set) var transferNeedsSpace = false

    public var searchQuery = ""
    public var constrainSearchToBounds = false
    public private(set) var searchResults: [Place] = []
    public private(set) var hasExecutedSearch = false
    public private(set) var isSearching = false
    public var selectedPlace: Place?

    public private(set) var waypoints: [FieldWaypoint] = []
    /// The saved waypoints could not be read, so an empty `waypoints` does not mean that there are none.
    public private(set) var hasUnreadableWaypoints = false
    public var selectedWaypoint: FieldWaypoint?
    public private(set) var savedTracks: [GPXTrack] = []
    public private(set) var activeRecordingTrack: GPXTrack? {
        didSet {
            let isRecording = activeRecordingTrack != nil
            if locationManager.updatesInBackground != isRecording { locationManager.updatesInBackground = isRecording }
        }
    }
    public private(set) var following: Following? {
        didSet {
            guard following?.resumption != oldValue?.resumption else { return }
            let saved = following.flatMap { try? JSONEncoder().encode($0.resumption) }
            defaults.set(saved, forKey: Self.followingDefaultsKey)
        }
    }
    /// A GPX file that was opened but not saved yet.
    public private(set) var pendingImport: GPXImport?
    public private(set) var isSavingImport = false
    private var openedFiles = 0
    public var selectedTrackID: String?
    public private(set) var combinedGPXExportURL: URL?
    public private(set) var isChangingRecording = false
    public private(set) var isSavingWaypoint = false
    /// Increments whenever the user asks to see something on the map, so asking twice recenters twice.
    public private(set) var mapFocusRequest = 0

    public var activeSheet: TalusSheetDestination? {
        didSet {
            // Sheets repeat the banner, so a confirmation from an earlier task would look like it belongs to this one.
            if activeSheet != nil, activeSheet != oldValue { statusBanner = nil }
            if activeSheet != .gpxImport { pendingImport = nil }
        }
    }
    public var statusBanner: String?
    public var errorMessage: String?

    public let rigBrowser: RigBrowser
    public let locationManager: FieldLocationManager
    private let packStore: PackStore
    private let waypointStore: FieldWaypointStore
    private let trackStore: GPXTrackStore
    private let exportsDirectoryURL: URL
    private let packsDirectoryURL: URL
    private let defaults: UserDefaults
    private let transport: any HTTPTransport
    private var transferTask: Task<Void, Never>?
    private var transferGeneration = 0
    private var probeGeneration = 0
    private var searchGeneration = 0
    private var launchTask: Task<Void, Never>?
    private var proofReport: OfflineProofReport?
    private let proofReportURL: URL

    private static let rigAddressDefaultsKey = "dev.talus.ios.rigAddress"
    private static let manifestOverrideDefaultsKey = "dev.talus.ios.manifestURLOverride"
    private static let distanceUnitsDefaultsKey = "dev.talus.ios.distanceUnits"
    private static let followingDefaultsKey = "dev.talus.ios.following"
    private static let interruptedTransferDefaultsKey = "dev.talus.ios.interruptedTransferManifestURL"

    public init(
        packsDirectoryURL: URL? = nil,
        navigationDirectoryURL: URL? = nil,
        transport: any HTTPTransport = URLSessionHTTPTransport(),
        rigBrowser: RigBrowser? = nil,
        locationManager: FieldLocationManager? = nil,
        userDefaults: UserDefaults = .standard
    ) {
        let testSession = UITestSession.current
        let defaults = testSession?.defaults ?? userDefaults
        let baseDirectoryURL = testSession?.storageDirectoryURL ?? Self.defaultTalusBaseDirectoryURL()
        self.defaults = defaults

        let envManifest = ProcessInfo.processInfo.environment["TALUS_MANIFEST_URL"] ?? ""
        let savedRig = testSession?.rigAddress ?? defaults.string(forKey: Self.rigAddressDefaultsKey)
        let savedManifest = defaults.string(forKey: Self.manifestOverrideDefaultsKey)
        let savedUnits = defaults.string(forKey: Self.distanceUnitsDefaultsKey)

        self.rigAddress = savedRig ?? TalusAppBuildInfo.defaultRigAddress
        self.customManifestURL = !envManifest.isEmpty ? envManifest : (savedManifest ?? "")
        self.distanceUnits = savedUnits.flatMap(DistanceUnitSystem.init(rawValue:)) ?? .metric
        self.transport = transport
        self.rigBrowser = rigBrowser ?? RigBrowser()

        let locManager = locationManager ?? FieldLocationManager()
        self.locationManager = locManager

        let resolvedPacksDir = packsDirectoryURL ?? baseDirectoryURL.appendingPathComponent("Packs", isDirectory: true)
        let resolvedNavDir = navigationDirectoryURL ?? baseDirectoryURL.appendingPathComponent("Navigation", isDirectory: true)

        self.packsDirectoryURL = resolvedPacksDir
        self.packStore = PackStore(rootDirectoryURL: resolvedPacksDir, transport: transport)
        self.waypointStore = FieldWaypointStore(directoryURL: resolvedNavDir)
        self.trackStore = GPXTrackStore(directoryURL: resolvedNavDir.appendingPathComponent("Tracks", isDirectory: true))
        self.exportsDirectoryURL = resolvedNavDir.appendingPathComponent("Exports", isDirectory: true)
        self.proofReportURL = baseDirectoryURL
            .appendingPathComponent(OfflineProofReport.fileName, isDirectory: false)
        if ProcessInfo.processInfo.environment["TALUS_PROOF_REPORT"] == "1" {
            self.proofReport = OfflineProofReport(launchID: UUID().uuidString)
        }

        locManager.onFixReceived = { [weak self] fix in
            guard let self else { return }
            self.moveAlongLine(fix)
            guard self.activeRecordingTrack != nil else { return }
            Task { @MainActor [weak self] in
                await self?.recordGPSFixIntoActiveTrack(fix)
            }
        }
        locManager.onAccessDenied = { [weak self] in
            Task { @MainActor [weak self] in
                await self?.handleLocationAccessDenied()
            }
        }
    }

    /// Loads saved state once per process. Every caller returns only after that first run has finished.
    public func onLaunch() async {
        let task = launchTask ?? Task { await performLaunch() }
        launchTask = task
        await task.value
    }

    private func performLaunch() async {
        rigBrowser.startMonitoring()
        await reloadInstalledPack(verifyDigests: false)
        await reloadNavigationState()
        resumeFollowing()
        hasResumableTransfer = interruptedTransferAddress != nil && hasStagedPartialPack()

        recordProof { $0.activePackID = self.installedPack?.versionID }
        let env = ProcessInfo.processInfo.environment
        if env["TALUS_AUTO_DOWNLOAD"] == "1",
           installedPack == nil,
           !customManifestURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
            startOrResumePackDownload()
        }
        if let rawFix = env["TALUS_SIMULATED_GPS"],
           let fix = FieldLocationManager.parseSimulatedFix(rawFix)
        {
            locationManager.applySimulatedFix(fix)
        }
        if env["TALUS_SEED_DEMO_NAV"] == "1" {
            await seedDemoNavigationIfEmpty()
        }
        if let initialQuery = env["TALUS_INITIAL_SEARCH"], !initialQuery.isEmpty, installedPack != nil {
            searchQuery = initialQuery
            await executePlaceSearch()
            if env["TALUS_SELECT_FIRST_RESULT"] == "1", let first = searchResults.first {
                selectedPlace = first
            }
        }
        if env["TALUS_RUN_INTEGRITY_ON_LAUNCH"] == "1", installedPack != nil {
            await runDeepIntegrityVerification()
        }
        if let sheetRaw = env["TALUS_INITIAL_SHEET"],
           let sheet = TalusSheetDestination(rawValue: sheetRaw)
        {
            activeSheet = sheet
        }
    }

    // MARK: - Multi-Pack Management

    public func reloadInstalledPack(verifyDigests: Bool) async {
        do {
            async let active = packStore.installedPack(verifyDigests: verifyDigests)
            async let allPacks = packStore.listInstalledPacks(verifyDigests: false)
            let (loadedActive, loadedList) = try await (active, allPacks)
            self.installedPack = loadedActive
            self.installedPacks = loadedList
            self.errorMessage = nil
        } catch {
            self.installedPacks = (try? await packStore.listInstalledPacks(verifyDigests: false)) ?? []
            self.errorMessage = error.localizedDescription
        }
    }

    public func switchActivePack(to versionID: String) async {
        guard installedPack?.versionID != versionID, busyPackVersionID == nil else { return }
        busyPackVersionID = versionID
        defer { busyPackVersionID = nil }
        errorMessage = nil
        do {
            let activated = try await packStore.activatePack(versionID: versionID, verifyDigests: true)
            adoptActivePack(activated)
            self.installedPacks = try await packStore.listInstalledPacks(verifyDigests: false)
            self.statusBanner = "Activated \(activated.manifest.map.title)."
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    /// Shows a newly activated pack and drops places and check results that belonged to the previous one.
    private func adoptActivePack(_ pack: InstalledPack) {
        let isDifferentPack = installedPack?.versionID != pack.versionID
        installedPack = pack
        integrityReport = nil
        integrityFailure = nil
        guard isDifferentPack else { return }
        selectedPlace = nil
        clearSearchResults()
    }

    public func deleteInstalledPack(versionID: String) async {
        guard busyPackVersionID == nil else { return }
        busyPackVersionID = versionID
        defer { busyPackVersionID = nil }
        errorMessage = nil
        do {
            let targetTitle = installedPacks.first(where: { $0.versionID == versionID })?.manifest.map.title ?? "trip pack"
            try await packStore.removePack(versionID: versionID)
            self.installedPacks = try await packStore.listInstalledPacks(verifyDigests: false)
            self.transferNeedsSpace = false
            self.statusBanner = "Removed offline pack \(targetTitle)."
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    /// Resolves the trip pack manifest URL from either the explicit override, `/api/library` `PACK` service, or `/trip-pack/manifest.json`.
    public var effectiveManifestURLString: String {
        let explicit = customManifestURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if !explicit.isEmpty {
            return explicit
        }
        let trimmedRig = rigAddress.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedRig.hasSuffix("/trip-pack/manifest.json") {
            return trimmedRig
        }
        let normalizedRig = TalusAPIClient.normalizeRigAddress(trimmedRig)
        if let baseURL = TalusURLValidator.validatedWebURL(normalizedRig),
           let inventory = rigInventory,
           let advertised = inventory.tripPackManifestURL(relativeTo: baseURL)
        {
            return advertised.absoluteString
        }
        let stripped = normalizedRig.hasSuffix("/") ? String(normalizedRig.dropLast()) : normalizedRig
        return "\(stripped)/trip-pack/manifest.json"
    }

    /// Forgets what the previous address reported, including a check still in flight.
    private func discardRigReadiness() {
        probeGeneration += 1
        isCheckingRig = false
        rigHealth = nil
        rigInventory = nil
    }

    public func probeRig() async {
        guard !isCheckingRig else { return }
        probeGeneration += 1
        let generation = probeGeneration
        let probedAddress = rigAddress
        isCheckingRig = true
        errorMessage = nil
        statusBanner = nil
        defer {
            if generation == probeGeneration { isCheckingRig = false }
        }

        do {
            let client = try TalusAPIClient(rigAddress: probedAddress, transport: transport)
            async let health = client.getHealth()
            async let library = client.getLibrary()
            let (resolvedHealth, resolvedLibrary) = try await (health, library)
            guard generation == probeGeneration else { return }
            self.rigHealth = resolvedHealth
            self.rigInventory = resolvedLibrary
            let archiveCount = resolvedLibrary.entries.count
            let packAvailable = resolvedLibrary.services["PACK"] != nil
            self.statusBanner = packAvailable
                ? "Connected to rig (\(archiveCount) archive\(archiveCount == 1 ? "" : "s"), trip pack ready)."
                : "Connected to rig (\(archiveCount) archive\(archiveCount == 1 ? "" : "s"))."
        } catch {
            guard generation == probeGeneration, !(error is CancellationError) else { return }
            self.rigHealth = nil
            self.rigInventory = nil
            self.errorMessage = Self.rigErrorMessage(error, address: probedAddress)
        }
    }

    /// Explains connection failures in terms the user can act on; other errors keep their own description.
    private static func rigErrorMessage(_ error: any Error, address: String) -> String {
        guard let urlError = error as? URLError else { return error.localizedDescription }
        switch urlError.code {
        case .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .timedOut,
             .networkConnectionLost, .notConnectedToInternet:
            let host = URLComponents(string: TalusAPIClient.normalizeRigAddress(address))?.host ?? address
            return "Could not reach the rig at \(host). Join the rig's Wi-Fi, check that Talus is running, and allow Local Network access for Talus in Settings."
        default:
            return error.localizedDescription
        }
    }

    /// Continues the interrupted transfer from the address it started with, even after a relaunch.
    public func resumePackDownload() {
        startPackDownload(manifestTarget: interruptedTransferAddress ?? effectiveManifestURLString)
    }

    public func startOrResumePackDownload() {
        startPackDownload(manifestTarget: effectiveManifestURLString)
    }

    private var interruptedTransferAddress: String? {
        defaults.string(forKey: Self.interruptedTransferDefaultsKey)
    }

    private func hasStagedPartialPack() -> Bool {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: packsDirectoryURL.path)) ?? []
        return names.contains { $0.hasSuffix(".partial") }
    }

    private func startPackDownload(manifestTarget: String) {
        guard !isTransferring else { return }
        transferGeneration += 1
        let generation = transferGeneration
        defaults.set(manifestTarget, forKey: Self.interruptedTransferDefaultsKey)
        isTransferring = true
        isPausingTransfer = false
        transferNeedsSpace = false
        transferProgress = nil
        errorMessage = nil
        statusBanner = nil

        // The first progress event reports bytes already staged on disk, so it shows whether this run resumed.
        let firstProgress = OSAllocatedUnfairLock<TransferProgress?>(initialState: nil)
        transferTask = Task { [weak self] in
            guard let self else { return }
            do {
                let pack = try await self.packStore.fetchAndActivate(manifestAddress: manifestTarget) { [weak self] progress in
                    firstProgress.withLock { first in
                        if first == nil { first = progress }
                    }
                    Task { @MainActor [weak self] in
                        guard let self, self.isTransferring, self.transferGeneration == generation else { return }
                        self.transferProgress = progress
                    }
                }
                // A pause that arrives after activation is too late: the pack is already active on disk.
                self.adoptActivePack(pack)
                self.defaults.removeObject(forKey: Self.interruptedTransferDefaultsKey)
                self.transferProgress = nil
                self.installedPacks = (try? await self.packStore.listInstalledPacks(verifyDigests: false)) ?? [pack]
                self.hasResumableTransfer = false
                self.statusBanner = "Verified and activated \(pack.manifest.map.title)."
                let start = firstProgress.withLock { $0 }
                self.recordProof { report in
                    report.transferStartBytes = start?.completedBytes
                    report.transferTotalBytes = start?.totalBytes
                    report.transferCompleted = true
                    report.transferError = nil
                    report.activePackID = pack.versionID
                }
                if self.activeSheet == .rigConnection {
                    self.activeSheet = nil
                }
            } catch {
                // Offer Resume only when bytes are staged; an unreachable rig leaves nothing to resume.
                self.hasResumableTransfer = self.hasStagedPartialPack()
                if !self.hasResumableTransfer { self.transferProgress = nil }
                if error is CancellationError || (error as? URLError)?.code == .cancelled {
                    self.statusBanner = self.hasResumableTransfer
                        ? "Transfer paused. Partial bytes kept for HTTP Range resume."
                        : "Transfer stopped before any bytes were staged."
                } else {
                    if case PackError.insufficientStorage = error { self.transferNeedsSpace = true }
                    self.errorMessage = Self.rigErrorMessage(error, address: manifestTarget)
                    self.recordProof { $0.transferError = error.localizedDescription }
                }
            }
            self.isTransferring = false
            self.isPausingTransfer = false
            self.transferTask = nil
        }
    }

    public func pausePackDownload() {
        guard let transferTask, !isPausingTransfer else { return }
        isPausingTransfer = true
        transferTask.cancel()
    }

    public func runDeepIntegrityVerification() async {
        guard let pack = installedPack, !isVerifyingIntegrity else { return }
        isVerifyingIntegrity = true
        defer { isVerifyingIntegrity = false }
        errorMessage = nil
        integrityFailure = nil
        do {
            let directory = pack.directoryURL
            let report = try await Task.detached(priority: .userInitiated) {
                try PackVerifier.verifyDeep(directoryURL: directory)
            }.value
            guard installedPack?.versionID == pack.versionID else { return }
            self.integrityReport = report
            self.statusBanner = "SHA-256 digests, PMTiles v3 header, and SQLite quick_check verified."
            recordProof { $0.integrityVerified = true }
        } catch {
            guard installedPack?.versionID == pack.versionID else { return }
            self.integrityReport = nil
            self.integrityFailure = error.localizedDescription
            self.errorMessage = error.localizedDescription
            recordProof {
                $0.integrityVerified = false
                $0.integrityError = error.localizedDescription
            }
        }
    }

    // MARK: - Offline Place Search

    private func clearSearchResults() {
        searchGeneration += 1
        isSearching = false
        searchResults = []
        hasExecutedSearch = false
    }

    /// Runs the current query; only the most recent request may publish results.
    public func executePlaceSearch() async {
        guard let pack = installedPack else { return }
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            clearSearchResults()
            return
        }
        searchGeneration += 1
        let generation = searchGeneration
        isSearching = true
        defer {
            if generation == searchGeneration { isSearching = false }
        }
        let filterBounds = constrainSearchToBounds ? pack.manifest.map.bounds : nil
        do {
            let matches = try await packStore.search(in: pack, query: trimmed, bounds: filterBounds)
            guard generation == searchGeneration else { return }
            self.searchResults = matches
            self.hasExecutedSearch = true
            self.errorMessage = nil
            recordProof {
                $0.searchQuery = trimmed
                $0.searchResultCount = matches.count
                $0.searchTopResult = matches.first?.name
            }
        } catch {
            guard generation == searchGeneration else { return }
            // Old matches under a new query would read as answers to it.
            self.searchResults = []
            self.hasExecutedSearch = false
            self.errorMessage = error.localizedDescription
        }
    }

    public func selectPlace(_ place: Place) {
        selectedPlace = place
        selectedWaypoint = nil
        mapFocusRequest += 1
        if activeSheet == .placeSearch {
            activeSheet = nil
        }
    }

    // MARK: - Offline GPS, Waypoints & GPX 1.1 Recording

    /// Active GPX track currently shown as a polyline on `OfflineMapView`.
    public var displayedTrack: GPXTrack? {
        if let activeRecordingTrack {
            return activeRecordingTrack
        }
        if let selectedTrackID {
            return savedTracks.first(where: { $0.id == selectedTrackID })
        }
        return savedTracks.first
    }

    /// Every line on the map. The first is the one that "Show on Map" and following bring into view.
    public var mapTracks: [GPXTrack] {
        guard let following else { return [displayedTrack].compactMap { $0 } }
        return [following.track] + [activeRecordingTrack].compactMap { $0 }
    }

    /// The map keeps to the line being followed or recorded.
    func canShowOnMap(_ track: GPXTrack) -> Bool {
        if let following { return following.track.id == track.id }
        return activeRecordingTrack == nil
    }

    /// Reference coordinate for distance and true bearing calculations (live GPS fix, or active pack center fallback).
    public var effectiveReferenceCoordinate: GeoCoordinate? {
        if let fix = locationManager.currentFix {
            return fix.coordinate
        }
        if let bounds = installedPack?.manifest.map.bounds {
            return GeoCoordinate(latitude: bounds.centerLatitude, longitude: bounds.centerLongitude)
        }
        return nil
    }

    public var isUsingLiveGPSReference: Bool {
        locationManager.currentFix != nil
    }

    /// Computes a single-line distance and initial true bearing string (`2.45 km · 048° NE`) from the current GPS fix or pack center.
    public func distanceAndBearingReadout(to target: GeoCoordinate) -> String? {
        guard let origin = effectiveReferenceCoordinate else { return nil }
        let distance = GeoMath.distanceMeters(from: origin, to: target)
        if distance < 0.5 {
            return "At position"
        }
        return GeoMath.formatDistanceAndBearing(from: origin, to: target, units: distanceUnits)
    }

    public func reloadNavigationState() async {
        // Load each store on its own so an unreadable waypoint file does not also hide every recorded track.
        do {
            self.waypoints = try await waypointStore.listWaypoints()
            self.hasUnreadableWaypoints = false
        } catch {
            self.hasUnreadableWaypoints = true
            self.errorMessage = error.localizedDescription
        }
        do {
            self.activeRecordingTrack = await trackStore.activeRecording()
            self.savedTracks = try await loadFinishedTracks()
            if let recovered = await trackStore.takeRecoveredTrack() {
                selectedTrackID = recovered.id
                let end = (recovered.endedAt ?? recovered.startedAt).formatted(date: .abbreviated, time: .shortened)
                statusBanner = "Recording was cut off after \(end). It is saved as “\(recovered.name)”."
            }
            if selectedTrackID == nil, let first = savedTracks.first {
                selectedTrackID = first.id
            }
        } catch {
            self.errorMessage = error.localizedDescription
        }
        await refreshCombinedGPXExport()
    }

    /// The store also lists the recording in progress, which is not finished and cannot be deleted.
    private func loadFinishedTracks() async throws -> [GPXTrack] {
        let activeID = activeRecordingTrack?.id
        return try await trackStore.listTracks().filter { $0.id != activeID }
    }

    public func toggleLiveGPS() {
        if locationManager.isUpdatingLocation {
            locationManager.stopUpdating()
        } else {
            locationManager.startUpdating()
        }
    }

    /// Starts recording, or returns `false` with an explanation when location access rules it out.
    @discardableResult
    public func startTrackRecording(name: String? = nil) async -> Bool {
        guard activeRecordingTrack == nil, !isChangingRecording else { return false }
        isChangingRecording = true
        defer { isChangingRecording = false }
        errorMessage = nil
        let defaultTitle: String = {
            let trimmed = (name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
            let formatter = DateFormatter()
            formatter.dateFormat = "MMM d HH:mm"
            return "Field Track \(formatter.string(from: Date()))"
        }()

        do {
            if !locationManager.isReceivingFixes {
                locationManager.startUpdating()
                guard locationManager.isUpdatingLocation else {
                    self.errorMessage = locationManager.lastLocationError
                        ?? "Location services are unavailable, so a track cannot be recorded."
                    return false
                }
            }
            var track = try await trackStore.startRecording(name: defaultTitle)
            if let fix = locationManager.freshFix {
                let initialPoint = try GPXTrackPoint(
                    latitude: fix.coordinate.latitude,
                    longitude: fix.coordinate.longitude,
                    elevationMeters: fix.coordinate.elevationMeters,
                    timestamp: fix.timestamp
                )
                track = try await trackStore.appendPoint(initialPoint, force: true)
            }
            self.activeRecordingTrack = track
            self.selectedTrackID = track.id
            self.statusBanner = "Recording GPX 1.1 track \(track.name)."
            return true
        } catch {
            // The store may already be recording when only the first point failed; show it so it can be finished.
            self.activeRecordingTrack = await trackStore.activeRecording()
            self.errorMessage = error.localizedDescription
            return false
        }
    }

    public func stopTrackRecording() async {
        guard activeRecordingTrack != nil, !isChangingRecording else { return }
        isChangingRecording = true
        defer { isChangingRecording = false }
        errorMessage = nil
        do {
            let finished = try await trackStore.finishRecording()
            self.activeRecordingTrack = nil
            if finished.points.isEmpty {
                try await trackStore.removeTrack(id: finished.id)
                self.savedTracks = try await loadFinishedTracks()
                self.selectedTrackID = savedTracks.first?.id
                self.statusBanner = "No track saved: no GPS fix arrived while recording."
                return
            }
            self.savedTracks = try await loadFinishedTracks()
            self.selectedTrackID = finished.id
            await refreshCombinedGPXExport()
            let formattedDist = GeoMath.formatDistance(meters: finished.distanceMeters, units: distanceUnits)
            self.statusBanner = "Saved GPX 1.1 track \(finished.name) (\(finished.points.count) pts, \(formattedDist))."
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    /// Location access was refused: a recording with no points can never gain any, so end it and say why.
    private func handleLocationAccessDenied() async {
        guard activeRecordingTrack != nil || following != nil else { return }
        if activeRecordingTrack?.points.isEmpty == true {
            await stopTrackRecording()
            statusBanner = nil
        }
        errorMessage = locationManager.lastLocationError
    }

    /// Shows a finished track on the map in place of any selected place or waypoint.
    public func focusTrack(_ track: GPXTrack) {
        selectedTrackID = track.id
        selectedPlace = nil
        selectedWaypoint = nil
        mapFocusRequest += 1
        if activeSheet == .fieldNavigation {
            activeSheet = nil
        }
    }

    public func deleteTrack(id: String) async {
        errorMessage = nil
        do {
            try await trackStore.removeTrack(id: id)
            if following?.track.id == id { following = nil }
            self.savedTracks = try await loadFinishedTracks()
            if selectedTrackID == id {
                selectedTrackID = savedTracks.first?.id
            }
            await refreshCombinedGPXExport()
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    // MARK: - Following a Line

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

    private func resumeFollowing() {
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

    private func moveAlongLine(_ fix: FieldGPSFix) {
        guard var next = following else { return }
        let hasLeftLine = next.move(to: fix.coordinate, accuracyMeters: fix.horizontalAccuracyMeters)
        following = next
        if hasLeftLine { vibrate() }
    }

    private func vibrate() {
        #if os(iOS)
        UINotificationFeedbackGenerator().notificationOccurred(.warning)
        #endif
    }

    // MARK: - GPX Import

    /// Reads a GPX file and shows what it holds. Nothing is saved until `saveImport`.
    public func openGPXFile(_ url: URL) async {
        await onLaunch()
        guard !isSavingImport else { return }
        errorMessage = nil
        // iCloud can take long over a file. By then another may have been opened, and the newest wins.
        openedFiles += 1
        let request = openedFiles
        let takenNames = Set(savedTracks.map(\.name))
        do {
            let opened = try await Task.detached(priority: .userInitiated) {
                try Self.readGPXFile(at: url, takenNames: takenNames)
            }.value
            guard request == openedFiles, !isSavingImport else { return }
            activeSheet = .gpxImport
            pendingImport = opened
        } catch {
            guard request == openedFiles else { return }
            errorMessage = error.localizedDescription
        }
    }

    /// Another app owns the file, and iCloud may have to download it first.
    nonisolated private static func readGPXFile(at url: URL, takenNames: Set<String>) throws -> GPXImport {
        let hasAccess = url.startAccessingSecurityScopedResource()
        defer { if hasAccess { url.stopAccessingSecurityScopedResource() } }
        var result: Result<GPXImport, any Error> = .failure(GPXImportError.unreadable)
        NSFileCoordinator().coordinate(readingItemAt: url, error: nil) { readable in
            result = Result { try GPXImport(contentsOf: readable, takenNames: takenNames) }
        }
        return try result.get()
    }

    public func saveImport() async {
        guard let opened = pendingImport, !isSavingImport else { return }
        isSavingImport = true
        defer { isSavingImport = false }
        errorMessage = nil
        do {
            try await opened.save(tracks: trackStore, waypoints: waypointStore)
        } catch {
            errorMessage = "Nothing was imported. \(error.localizedDescription)"
            return
        }
        await reloadNavigationState()
        activeSheet = nil
        if let track = opened.tracks.first {
            if canShowOnMap(track) { focusTrack(track) }
        } else if let waypoint = opened.waypoints.first {
            focusWaypoint(waypoint)
        }
        statusBanner = "Imported \(opened.summary)."
    }

    public func trackFileURL(for track: GPXTrack) async -> URL {
        await trackStore.trackFileURL(id: track.id)
    }

    public func synchronousTrackFileURL(for track: GPXTrack) -> URL {
        let filtered = track.id.unicodeScalars.filter { scalar in
            CharacterSet.alphanumerics.contains(scalar) || scalar == "-" || scalar == "_"
        }
        let cleanID = String(String.UnicodeScalarView(filtered))
        return exportsDirectoryURL
            .deletingLastPathComponent()
            .appendingPathComponent("Tracks", isDirectory: true)
            .appendingPathComponent("\(cleanID).gpx", isDirectory: false)
    }

    public func pinWaypoint(
        name: String,
        category: WaypointCategory,
        notes: String = "",
        latitude: Double,
        longitude: Double,
        elevationMeters: Double? = nil
    ) async -> Bool {
        guard !isSavingWaypoint else { return false }
        isSavingWaypoint = true
        defer { isSavingWaypoint = false }
        errorMessage = nil
        do {
            let created = try await waypointStore.addWaypoint(
                name: name,
                category: category,
                notes: notes,
                latitude: latitude,
                longitude: longitude,
                elevationMeters: elevationMeters
            )
            self.waypoints = try await waypointStore.listWaypoints()
            self.hasUnreadableWaypoints = false
            self.selectedWaypoint = created
            self.selectedPlace = nil
            await refreshCombinedGPXExport()
            self.statusBanner = "Pinned \(created.category.displayTitle.lowercased()) waypoint \(created.name)."
            return true
        } catch {
            self.errorMessage = error.localizedDescription
            return false
        }
    }

    public func pinSelectedPlaceAsWaypoint() async {
        guard let place = selectedPlace else { return }
        let inferred = WaypointCategory.inferred(from: place.category)
        _ = await pinWaypoint(
            name: place.name,
            category: inferred,
            notes: place.category.isEmpty ? "" : "Indexed \(place.category)",
            latitude: place.latitude,
            longitude: place.longitude
        )
    }

    public func focusWaypoint(_ waypoint: FieldWaypoint) {
        selectedWaypoint = waypoint
        selectedPlace = nil
        mapFocusRequest += 1
        if activeSheet == .fieldNavigation {
            activeSheet = nil
        }
    }

    public func deleteWaypoint(id: String) async {
        errorMessage = nil
        do {
            try await waypointStore.removeWaypoint(id: id)
            self.waypoints = try await waypointStore.listWaypoints()
            if selectedWaypoint?.id == id {
                selectedWaypoint = nil
            }
            await refreshCombinedGPXExport()
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    private func recordGPSFixIntoActiveTrack(_ fix: FieldGPSFix) async {
        guard let recordingID = activeRecordingTrack?.id, !isChangingRecording else { return }
        do {
            let point = try GPXTrackPoint(
                latitude: fix.coordinate.latitude,
                longitude: fix.coordinate.longitude,
                elevationMeters: fix.coordinate.elevationMeters,
                timestamp: fix.timestamp
            )
            let updated = try await trackStore.appendPoint(point)
            // Finishing may have completed while this point was written; do not bring the recording back.
            guard activeRecordingTrack?.id == recordingID else { return }
            self.activeRecordingTrack = updated
        } catch {
            guard activeRecordingTrack?.id == recordingID, !isChangingRecording else { return }
            // The store kept the fix in memory, so the recording has grown all the same.
            self.activeRecordingTrack = await trackStore.activeRecording() ?? activeRecordingTrack
            self.errorMessage = error.localizedDescription
        }
    }

    private func refreshCombinedGPXExport() async {
        let allTracks = savedTracks
        if waypoints.isEmpty && allTracks.isEmpty {
            combinedGPXExportURL = nil
            return
        }
        do {
            combinedGPXExportURL = try await waypointStore.exportGPXFile(
                to: exportsDirectoryURL,
                tracks: allTracks,
                fileName: "talus-field-export.gpx"
            )
        } catch {
            // Withdraw the previous file: sharing it would silently leave out the latest changes.
            combinedGPXExportURL = nil
            if case NavigationStoreError.damagedWaypointFile = error {
                // This message already says what happened and how to recover.
                errorMessage = error.localizedDescription
            } else {
                errorMessage = "Could not prepare the GPX export. \(error.localizedDescription)"
            }
        }
    }

    /// Positions follow the pack bounds and names stay generic, so the demo is plausible on any region's map.
    private func seedDemoNavigationIfEmpty() async {
        guard waypoints.isEmpty && savedTracks.isEmpty,
              let bounds = installedPack?.manifest.map.bounds
        else {
            return
        }
        let cLat = bounds.centerLatitude
        let cLon = bounds.centerLongitude
        let dLat = bounds.latitudeSpan * 0.14
        let dLon = bounds.longitudeSpan * 0.16

        if locationManager.currentFix == nil {
            locationManager.applySimulatedFix(
                FieldGPSFix(
                    coordinate: GeoCoordinate(latitude: cLat - dLat * 0.4, longitude: cLon - dLon * 0.3),
                    horizontalAccuracyMeters: 4.0,
                    courseDegrees: 42.0,
                    speedMetersPerSecond: 1.4
                )
            )
        }

        _ = try? await waypointStore.addWaypoint(
            name: "Ridge Saddle",
            category: .pass,
            notes: "Trail junction on the ridge",
            latitude: cLat + dLat * 0.55,
            longitude: cLon - dLon * 0.25
        )
        _ = try? await waypointStore.addWaypoint(
            name: "Creek Camp",
            category: .camp,
            notes: "Flat ground near water",
            latitude: cLat + dLat * 0.15,
            longitude: cLon - dLon * 0.55
        )

        let baseTime = Date().addingTimeInterval(-3_600)
        let sampleCoords: [(Double, Double, TimeInterval)] = [
            (cLat - dLat * 0.65, cLon - dLon * 0.50, 0),
            (cLat - dLat * 0.35, cLon - dLon * 0.35, 900),
            (cLat - dLat * 0.05, cLon - dLon * 0.28, 1_800),
            (cLat + dLat * 0.25, cLon - dLon * 0.20, 2_700),
            (cLat + dLat * 0.55, cLon - dLon * 0.25, 3_600),
        ]
        var pts: [GPXTrackPoint] = []
        for (lat, lon, dt) in sampleCoords {
            if let pt = try? GPXTrackPoint(latitude: lat, longitude: lon, timestamp: baseTime.addingTimeInterval(dt)) {
                pts.append(pt)
            }
        }
        if let demoTrack = try? GPXTrack(
            id: "alpine-ridge-traverse",
            name: "Ridge Approach",
            startedAt: baseTime,
            endedAt: baseTime.addingTimeInterval(3_600),
            points: pts
        ) {
            try? await trackStore.saveTracks([demoTrack])
        }
        await reloadNavigationState()
    }

    // MARK: - Offline Proof Evidence

    /// Records features MapLibre rendered from the local PMTiles archive, keyed by style layer.
    public func recordMapRender(featuresByLayer: [String: Int]) {
        recordProof { $0.renderedFeaturesByLayer = featuresByLayer }
    }

    /// Updates and persists the launch's proof report; a no-op unless `TALUS_PROOF_REPORT=1`.
    private func recordProof(_ update: (inout OfflineProofReport) -> Void) {
        guard var report = proofReport else { return }
        update(&report)
        proofReport = report
        try? report.write(to: proofReportURL)
    }

    private static func defaultTalusBaseDirectoryURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("Talus", isDirectory: true)
    }
}

/// Isolated storage for one UI test, so tests never read or delete the data of a real install.
///
/// Requires both a Debug build and `TALUS_UI_TEST_SESSION`; Release builds compile the lookup out.
/// Relaunching with the same session value sees the same packs, waypoints, tracks, and settings.
struct UITestSession {
    let defaults: UserDefaults
    let storageDirectoryURL: URL
    let rigAddress: String?

    static var current: UITestSession? {
        #if DEBUG
        let environment = ProcessInfo.processInfo.environment
        guard let session = environment["TALUS_UI_TEST_SESSION"],
              let uuid = UUID(uuidString: session),
              let defaults = UserDefaults(suiteName: "dev.talus.uitest.\(uuid.uuidString)")
        else {
            return nil
        }
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return UITestSession(
            defaults: defaults,
            storageDirectoryURL: base
                .appendingPathComponent("TalusUITests", isDirectory: true)
                .appendingPathComponent(uuid.uuidString, isDirectory: true),
            rigAddress: environment["TALUS_UI_TEST_RIG_ADDRESS"]
        )
        #else
        return nil
        #endif
    }
}
#endif
