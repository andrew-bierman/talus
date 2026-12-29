import Foundation
import Testing
@testable import TalusPackCore

@Suite("OfflineProofReport")
struct OfflineProofReportTests {
    @Test("Initializes defaults, sums rendered features, and round-trips through JSON")
    func roundTripAndFeatureSum() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-proof-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let fileURL = dir.appendingPathComponent("nested").appendingPathComponent(OfflineProofReport.fileName)

        var report = OfflineProofReport(launchID: "launch-001")
        #expect(report.transferCompleted == false)
        #expect(report.renderedFeatureCount == 0)

        report.activePackID = "leadville"
        report.transferStartBytes = 1_024
        report.transferTotalBytes = 4_096
        report.transferCompleted = true
        report.searchQuery = "Leadville"
        report.searchResultCount = 3
        report.searchTopResult = "Leadville"
        report.integrityVerified = true
        report.renderedFeaturesByLayer = ["roads": 12, "water": 4, "labels": 7]
        #expect(report.renderedFeatureCount == 23)

        try report.write(to: fileURL)
        let decoded = try OfflineProofReport.read(from: fileURL)
        #expect(decoded == report)

        let raw = try String(contentsOf: fileURL, encoding: .utf8)
        #expect(raw.contains("\"launchID\" : \"launch-001\""))
    }

    @Test("Throws when reading malformed JSON")
    func rejectsMalformedJSON() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-proof-bad-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let badURL = dir.appendingPathComponent("bad.json")
        try Data("{not-json".utf8).write(to: badURL)

        #expect(throws: (any Error).self) {
            _ = try OfflineProofReport.read(from: badURL)
        }
    }
}
