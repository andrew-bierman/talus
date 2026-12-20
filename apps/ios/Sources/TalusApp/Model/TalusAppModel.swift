#if canImport(SwiftUI)
import Foundation
import Observation
import os
import TalusPackCore

/// Active modal sheet in the Talus SwiftUI field companion.
public enum TalusSheetDestination: String, Identifiable, Sendable {
    case rigConnection
    case placeSearch
    case packIntegrity
    case fieldNavigation

    public var id: String { rawValue }
}

/// Observable state coordinator for Rig Discovery, Multi-Pack Storage, Offline MapLibre, SQLite Search,
/// CoreLocation GPS Puck, Waypoints, and Atomic GPX 1.1 Track Recording.
@MainActor
@Observable
public final class TalusAppModel {
    public var rigAddress: String {
        didSet { UserDefaults.standard.set(rigAddress, forKey: Self.rigAddressDefaultsKey) }
    }
    public var customManifestURL: String {
        didSet { UserDefaults.standard.set(customManifestURL, forKey: Self.manifestOverrideDefaultsKey) }
    }
    public var distanceUnits: DistanceUnitSystem {
        didSet { UserDefaults.standard.set(distanceUnits.rawValue, forKey: Self.distanceUnitsDefaultsKey) }
    }

    public private(set) var installedPack: InstalledPack?
    public private(set) var installedPacks: [InstalledPack] = []
    public private(set) var integrityReport: PackIntegrityReport?
    public private(set) var rigHealth: HealthStatus?
    public private(set) var rigInventory: LibraryInventory?
    public private(set) var isCheckingRig = false

    public private(set) var isTransferring = false
    public private(set) var transferProgress: TransferProgress?
    public private(set) var hasResumableTransfer = false

    public var searchQuery = ""
    public var constrainSearchToBounds = false
    public private(set) var searchResults: [Place] = []
    public private(set) var hasExecutedSearch = false
    public var selectedPlace: Place?

    public private(set) var waypoints: [FieldWaypoint] = []
    public var selectedWaypoint: FieldWaypoint?
    public private(set) var savedTracks: [GPXTrack] = []
    public private(set) var activeRecordingTrack: GPXTrack?
    public var selectedTrackID: String?
    public private(set) var combinedGPXExportURL: URL?

    public var activeSheet: TalusSheetDestination?
    public var statusBanner: String?
    public var errorMessage: String?

    public let rigBrowser: RigBrowser
    public let locationManager: FieldLocationManager
    private let packStore: PackStore
    private let waypointStore: FieldWaypointStore
    private let trackStore: GPXTrackStore
    private let exportsDirectoryURL: URL
    private let transport: any HTTPTransport
    private var transferTask: Task<Void, Never>?
    private var proofReport: OfflineProofReport?
    private let proofReportURL: URL

    private static let rigAddressDefaultsKey = "dev.talus.ios.rigAddress"
    private static let manifestOverrideDefaultsKey = "dev.talus.ios.manifestURLOverride"
    private static let distanceUnitsDefaultsKey = "dev.talus.ios.distanceUnits"

    public init(
        packsDirectoryURL: URL? = nil,
        navigationDirectoryURL: URL? = nil,
        transport: any HTTPTransport = URLSessionHTTPTransport(),
        rigBrowser: RigBrowser? = nil,
        locationManager: FieldLocationManager? = nil
    ) {
        let envManifest = ProcessInfo.processInfo.environment["TALUS_MANIFEST_URL"] ?? ""
        let savedRig = UserDefaults.standard.string(forKey: Self.rigAddressDefaultsKey)
        let savedManifest = UserDefaults.standard.string(forKey: Self.manifestOverrideDefaultsKey)
        let savedUnits = UserDefaults.standard.string(forKey: Self.distanceUnitsDefaultsKey)

        self.rigAddress = savedRig ?? TalusAppBuildInfo.defaultRigAddress
        self.customManifestURL = !envManifest.isEmpty ? envManifest : (savedManifest ?? "")
        self.distanceUnits = savedUnits.flatMap(DistanceUnitSystem.init(rawValue:)) ?? .metric
        self.transport = transport
        self.rigBrowser = rigBrowser ?? RigBrowser()

        let locManager = locationManager ?? FieldLocationManager()
        self.locationManager = locManager

        let resolvedPacksDir = packsDirectoryURL ?? Self.defaultTalusBaseDirectoryURL().appendingPathComponent("Packs", isDirectory: true)
        let resolvedNavDir = navigationDirectoryURL ?? Self.defaultTalusBaseDirectoryURL().appendingPathComponent("Navigation", isDirectory: true)

        self.packStore = PackStore(rootDirectoryURL: resolvedPacksDir, transport: transport)
        self.waypointStore = FieldWaypointStore(directoryURL: resolvedNavDir)
        self.trackStore = GPXTrackStore(directoryURL: resolvedNavDir.appendingPathComponent("Tracks", isDirectory: true))
        self.exportsDirectoryURL = resolvedNavDir.appendingPathComponent("Exports", isDirectory: true)
        self.proofReportURL = Self.defaultTalusBaseDirectoryURL()
            .appendingPathComponent(OfflineProofReport.fileName, isDirectory: false)
        if ProcessInfo.processInfo.environment["TALUS_PROOF_REPORT"] == "1" {
            self.proofReport = OfflineProofReport(launchID: UUID().uuidString)
        }

        locManager.onFixReceived = { [weak self] fix in
            guard let self, self.activeRecordingTrack != nil else { return }
            Task { @MainActor [weak self] in
                await self?.recordGPSFixIntoActiveTrack(fix)
            }
        }
    }

    public func onLaunch() async {
        rigBrowser.startMonitoring()
        await reloadInstalledPack(verifyDigests: false)
        await reloadNavigationState()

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
        guard installedPack?.versionID != versionID else { return }
        errorMessage = nil
        do {
            let activated = try await packStore.activatePack(versionID: versionID, verifyDigests: true)
            self.installedPack = activated
            self.installedPacks = try await packStore.listInstalledPacks(verifyDigests: false)
            self.integrityReport = nil
            self.selectedPlace = nil
            self.searchResults = []
            self.hasExecutedSearch = false
            self.statusBanner = "Activated \(activated.manifest.map.title)."
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    public func deleteInstalledPack(versionID: String) async {
        errorMessage = nil
        do {
            let targetTitle = installedPacks.first(where: { $0.versionID == versionID })?.manifest.map.title ?? "trip pack"
            try await packStore.removePack(versionID: versionID)
            self.installedPacks = try await packStore.listInstalledPacks(verifyDigests: false)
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

    public func probeRig() async {
        guard !isCheckingRig else { return }
        isCheckingRig = true
        errorMessage = nil
        statusBanner = nil
        defer { isCheckingRig = false }

        do {
            let client = try TalusAPIClient(rigAddress: rigAddress, transport: transport)
            async let health = client.getHealth()
            async let library = client.getLibrary()
            let (resolvedHealth, resolvedLibrary) = try await (health, library)
            self.rigHealth = resolvedHealth
            self.rigInventory = resolvedLibrary
            let archiveCount = resolvedLibrary.entries.count
            let packAvailable = resolvedLibrary.services["PACK"] != nil
            self.statusBanner = packAvailable
                ? "Connected to rig (\(archiveCount) archive\(archiveCount == 1 ? "" : "s"), trip pack ready)."
                : "Connected to rig (\(archiveCount) archive\(archiveCount == 1 ? "" : "s"))."
        } catch {
            self.rigHealth = nil
            self.rigInventory = nil
            self.errorMessage = error.localizedDescription
        }
    }

    public func startOrResumePackDownload() {
        guard !isTransferring else { return }
        let manifestTarget = effectiveManifestURLString
        isTransferring = true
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
                        self?.transferProgress = progress
                    }
                }
                guard !Task.isCancelled else { return }
                self.installedPack = pack
                self.installedPacks = (try? await self.packStore.listInstalledPacks(verifyDigests: false)) ?? [pack]
                self.integrityReport = nil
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
            } catch is CancellationError {
                self.hasResumableTransfer = true
                self.statusBanner = "Transfer paused. Partial bytes kept for HTTP Range resume."
            } catch {
                self.hasResumableTransfer = true
                self.errorMessage = error.localizedDescription
                self.recordProof { $0.transferError = error.localizedDescription }
            }
            self.isTransferring = false
            self.transferProgress = nil
        }
    }

    public func pausePackDownload() {
        transferTask?.cancel()
        transferTask = nil
    }

    public func runDeepIntegrityVerification() async {
        guard let pack = installedPack else { return }
        errorMessage = nil
        do {
            let directory = pack.directoryURL
            let report = try await Task.detached(priority: .userInitiated) {
                try PackVerifier.verifyDeep(directoryURL: directory)
            }.value
            self.integrityReport = report
            self.statusBanner = "SHA-256 digests, PMTiles v3 header, and SQLite quick_check verified."
            recordProof { $0.integrityVerified = true }
        } catch {
            self.integrityReport = nil
            self.errorMessage = error.localizedDescription
            recordProof {
                $0.integrityVerified = false
                $0.integrityError = error.localizedDescription
            }
        }
    }

    // MARK: - Offline Place Search

    public func executePlaceSearch() async {
        guard let pack = installedPack else { return }
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            searchResults = []
            hasExecutedSearch = false
            return
        }
        let filterBounds = constrainSearchToBounds ? pack.manifest.map.bounds : nil
        do {
            let matches = try await packStore.search(in: pack, query: trimmed, bounds: filterBounds)
            self.searchResults = matches
            self.hasExecutedSearch = true
            self.errorMessage = nil
            recordProof {
                $0.searchQuery = trimmed
                $0.searchResultCount = matches.count
                $0.searchTopResult = matches.first?.name
            }
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    public func selectPlace(_ place: Place) {
        selectedPlace = place
        selectedWaypoint = nil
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
        do {
            async let loadedWaypoints = waypointStore.listWaypoints()
            async let loadedTracks = trackStore.listTracks()
            async let activeTrack = trackStore.activeRecording()
            let (wpts, trks, active) = try await (loadedWaypoints, loadedTracks, activeTrack)
            self.waypoints = wpts
            self.savedTracks = trks
            self.activeRecordingTrack = active
            if selectedTrackID == nil, let first = trks.first {
                selectedTrackID = first.id
            }
            await refreshCombinedGPXExport()
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    public func toggleLiveGPS() {
        if locationManager.isUpdatingLocation {
            locationManager.stopUpdating()
        } else {
            locationManager.startUpdating()
        }
    }

    public func startTrackRecording(name: String? = nil) async {
        errorMessage = nil
        let defaultTitle: String = {
            let trimmed = (name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
            let formatter = DateFormatter()
            formatter.dateFormat = "MMM d HH:mm"
            return "Field Track \(formatter.string(from: Date()))"
        }()

        do {
            if !locationManager.isUpdatingLocation && locationManager.currentFix == nil {
                locationManager.startUpdating()
            }
            var track = try await trackStore.startRecording(name: defaultTitle)
            if let fix = locationManager.currentFix {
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
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    public func stopTrackRecording() async {
        errorMessage = nil
        do {
            let finished = try await trackStore.finishRecording()
            self.activeRecordingTrack = nil
            self.savedTracks = try await trackStore.listTracks()
            self.selectedTrackID = finished.id
            await refreshCombinedGPXExport()
            let formattedDist = GeoMath.formatDistance(meters: finished.distanceMeters, units: distanceUnits)
            self.statusBanner = "Saved GPX 1.1 track \(finished.name) (\(finished.points.count) pts, \(formattedDist))."
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    public func deleteTrack(id: String) async {
        errorMessage = nil
        do {
            try await trackStore.removeTrack(id: id)
            self.savedTracks = try await trackStore.listTracks()
            if selectedTrackID == id {
                selectedTrackID = savedTracks.first?.id
            }
            await refreshCombinedGPXExport()
        } catch {
            self.errorMessage = error.localizedDescription
        }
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
        guard activeRecordingTrack != nil else { return }
        do {
            let point = try GPXTrackPoint(
                latitude: fix.coordinate.latitude,
                longitude: fix.coordinate.longitude,
                elevationMeters: fix.coordinate.elevationMeters,
                timestamp: fix.timestamp
            )
            self.activeRecordingTrack = try await trackStore.appendPoint(point)
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    private func refreshCombinedGPXExport() async {
        let allTracks = savedTracks
        if waypoints.isEmpty && allTracks.isEmpty {
            combinedGPXExportURL = nil
            return
        }
        if let exported = try? await waypointStore.exportGPXFile(
            to: exportsDirectoryURL,
            tracks: allTracks,
            fileName: "talus-field-export.gpx"
        ) {
            combinedGPXExportURL = exported
        }
    }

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
                    coordinate: GeoCoordinate(latitude: cLat - dLat * 0.4, longitude: cLon - dLon * 0.3, elevationMeters: 1_240),
                    horizontalAccuracyMeters: 4.0,
                    courseDegrees: 42.0,
                    speedMetersPerSecond: 1.4
                )
            )
        }

        _ = try? await waypointStore.addWaypoint(
            name: "Ben Lomond Saddle",
            category: .pass,
            notes: "Exposed ridgeline junction above bushline",
            latitude: cLat + dLat * 0.55,
            longitude: cLon - dLon * 0.25,
            elevationMeters: 1_326
        )
        _ = try? await waypointStore.addWaypoint(
            name: "Moke Creek Camp",
            category: .camp,
            notes: "Sheltered terrace with snowmelt water",
            latitude: cLat + dLat * 0.15,
            longitude: cLon - dLon * 0.55,
            elevationMeters: 685
        )

        let baseTime = Date().addingTimeInterval(-3_600)
        let sampleCoords: [(Double, Double, Double, TimeInterval)] = [
            (cLat - dLat * 0.65, cLon - dLon * 0.50, 820, 0),
            (cLat - dLat * 0.35, cLon - dLon * 0.35, 960, 900),
            (cLat - dLat * 0.05, cLon - dLon * 0.28, 1_120, 1_800),
            (cLat + dLat * 0.25, cLon - dLon * 0.20, 1_260, 2_700),
            (cLat + dLat * 0.55, cLon - dLon * 0.25, 1_326, 3_600),
        ]
        var pts: [GPXTrackPoint] = []
        for (lat, lon, ele, dt) in sampleCoords {
            if let pt = try? GPXTrackPoint(latitude: lat, longitude: lon, elevationMeters: ele, timestamp: baseTime.addingTimeInterval(dt)) {
                pts.append(pt)
            }
        }
        if let demoTrack = try? GPXTrack(
            id: "alpine-ridge-traverse",
            name: "Ben Lomond Approach",
            startedAt: baseTime,
            endedAt: baseTime.addingTimeInterval(3_600),
            points: pts
        ) {
            let xml = GPXDocument(waypoints: [], tracks: [demoTrack]).serializeXMLData()
            _ = try? await trackStore.importGPX(data: xml)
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
#endif
