#if canImport(SwiftUI)
import Foundation
import Observation
import TalusPackCore

/// Active modal sheet in the Talus SwiftUI field companion.
public enum TalusSheetDestination: String, Identifiable, Sendable {
    case rigConnection
    case placeSearch
    case packIntegrity

    public var id: String { rawValue }
}

/// Observable state coordinator for Rig Discovery, Resumable Pack Transfer, Offline MapLibre, and SQLite Search.
@MainActor
@Observable
public final class TalusAppModel {
    public var rigAddress: String {
        didSet { UserDefaults.standard.set(rigAddress, forKey: Self.rigAddressDefaultsKey) }
    }
    public var customManifestURL: String {
        didSet { UserDefaults.standard.set(customManifestURL, forKey: Self.manifestOverrideDefaultsKey) }
    }

    public private(set) var installedPack: InstalledPack?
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

    public var activeSheet: TalusSheetDestination?
    public var statusBanner: String?
    public var errorMessage: String?

    public let rigBrowser: RigBrowser
    private let packStore: PackStore
    private let transport: any HTTPTransport
    private var transferTask: Task<Void, Never>?

    private static let rigAddressDefaultsKey = "dev.talus.ios.rigAddress"
    private static let manifestOverrideDefaultsKey = "dev.talus.ios.manifestURLOverride"

    public init(
        packsDirectoryURL: URL? = nil,
        transport: any HTTPTransport = URLSessionHTTPTransport(),
        rigBrowser: RigBrowser? = nil
    ) {
        let envManifest = ProcessInfo.processInfo.environment["TALUS_MANIFEST_URL"] ?? ""
        let savedRig = UserDefaults.standard.string(forKey: Self.rigAddressDefaultsKey)
        let savedManifest = UserDefaults.standard.string(forKey: Self.manifestOverrideDefaultsKey)

        self.rigAddress = savedRig ?? TalusAppBuildInfo.defaultRigAddress
        self.customManifestURL = !envManifest.isEmpty ? envManifest : (savedManifest ?? "")
        self.transport = transport
        self.rigBrowser = rigBrowser ?? RigBrowser()

        let resolvedDirectory = packsDirectoryURL ?? Self.defaultPacksDirectoryURL()
        self.packStore = PackStore(rootDirectoryURL: resolvedDirectory, transport: transport)
    }

    public func onLaunch() async {
        rigBrowser.startMonitoring()
        await reloadInstalledPack(verifyDigests: false)

        let env = ProcessInfo.processInfo.environment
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

    public func reloadInstalledPack(verifyDigests: Bool) async {
        do {
            let loaded = try await packStore.installedPack(verifyDigests: verifyDigests)
            self.installedPack = loaded
            self.errorMessage = nil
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

        transferTask = Task { [weak self] in
            guard let self else { return }
            do {
                let pack = try await self.packStore.fetchAndActivate(manifestAddress: manifestTarget) { [weak self] progress in
                    Task { @MainActor [weak self] in
                        self?.transferProgress = progress
                    }
                }
                guard !Task.isCancelled else { return }
                self.installedPack = pack
                self.integrityReport = nil
                self.hasResumableTransfer = false
                self.statusBanner = "Verified and activated \(pack.manifest.map.title)."
                if self.activeSheet == .rigConnection {
                    self.activeSheet = nil
                }
            } catch is CancellationError {
                self.hasResumableTransfer = true
                self.statusBanner = "Transfer paused. Partial bytes kept for HTTP Range resume."
            } catch {
                self.hasResumableTransfer = true
                self.errorMessage = error.localizedDescription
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
        } catch {
            self.integrityReport = nil
            self.errorMessage = error.localizedDescription
        }
    }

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
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    public func selectPlace(_ place: Place) {
        selectedPlace = place
        if activeSheet == .placeSearch {
            activeSheet = nil
        }
    }

    private static func defaultPacksDirectoryURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base
            .appendingPathComponent("Talus", isDirectory: true)
            .appendingPathComponent("Packs", isDirectory: true)
    }
}
#endif
