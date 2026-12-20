import Foundation

/// Machine-readable evidence the app records about one launch when `TALUS_PROOF_REPORT=1`.
///
/// `apps/ios/scripts/verify-offline-playback.sh` reads this file from the Simulator container to assert
/// that the transfer resumed, the active pack was verified, offline search returned hits, and MapLibre
/// rendered features from the local `map.pmtiles` archive.
public struct OfflineProofReport: Codable, Sendable, Equatable {
    public static let fileName = "offline-proof.json"

    /// Identifies the launch that wrote the report, so a script can ignore a stale file.
    public var launchID: String
    public var activePackID: String?
    /// Bytes already staged on disk when this launch's transfer started; above zero means an HTTP Range resume.
    public var transferStartBytes: Int64?
    public var transferTotalBytes: Int64?
    public var transferCompleted: Bool
    public var transferError: String?
    public var searchQuery: String?
    public var searchResultCount: Int?
    public var searchTopResult: String?
    public var integrityVerified: Bool?
    public var integrityError: String?
    /// Rendered feature counts per style layer whose source is the local PMTiles archive.
    public var renderedFeaturesByLayer: [String: Int]

    public init(launchID: String) {
        self.launchID = launchID
        self.transferCompleted = false
        self.renderedFeaturesByLayer = [:]
    }

    public var renderedFeatureCount: Int {
        renderedFeaturesByLayer.values.reduce(0, +)
    }

    /// Writes the report as sorted JSON with an atomic replace, so readers never see a partial file.
    public func write(to url: URL) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(self)
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try data.write(to: url, options: .atomic)
    }

    public static func read(from url: URL) throws -> OfflineProofReport {
        try JSONDecoder().decode(OfflineProofReport.self, from: Data(contentsOf: url))
    }
}
