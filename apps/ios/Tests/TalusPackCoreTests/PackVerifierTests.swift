import Foundation
import Testing
@testable import TalusPackCore

@Suite("PackVerifier & TripPackManifest")
struct PackVerifierTests {
    private func makeTempDir() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("PackVerifierTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    @Test("PackError provides human-readable error descriptions for all cases")
    func packErrorDescriptions() {
        let errors: [PackError] = [
            .invalidManifestURL("ftp://bad"),
            .manifestTooLarge,
            .invalidManifest("bad version"),
            .invalidBounds([1, 2]),
            .destinationAlreadyExists("/tmp/dest"),
            .stagingConflict("conflict"),
            .partialLockBusy("/tmp/lock"),
            .nonRegularFile("manifest.json"),
            .checksumMismatch(fileName: "map.pmtiles", expectedBytes: 10, actualBytes: 5, expectedSHA256: "a", actualSHA256: "b"),
            .transferFailed("timeout"),
            .invalidPMTilesArchive("bad magic"),
            .activePackCorrupted("missing file"),
            .packNotFound("v1"),
            .cannotRemoveActivePack("v1"),
            .insufficientStorage(requiredBytes: 10_000_000, availableBytes: 2_000_000),
        ]
        for error in errors {
            let description = error.errorDescription ?? ""
            #expect(!description.isEmpty)
        }
        #expect(PackError.insufficientStorage(requiredBytes: 10_000_000, availableBytes: 2_000_000)
            .errorDescription?.contains("10.0 MB needed, 2.0 MB available") == true)
    }

    @Test("PackFile rejects unsafe filenames, non-positive sizes, and invalid digests")
    func packFileValidation() throws {
        let validHash = String(repeating: "a", count: 64)
        let valid = try PackFile(name: "map.pmtiles", bytes: 42, sha256: validHash)
        #expect(valid.etag == "\"\(validHash)\"")

        for badName in ["", ".", "..", "sub/map.pmtiles", "sub\\map.pmtiles"] {
            #expect(throws: PackError.self) {
                _ = try PackFile(name: badName, bytes: 10, sha256: validHash)
            }
        }
        #expect(throws: PackError.self) {
            _ = try PackFile(name: "map.pmtiles", bytes: 0, sha256: validHash)
        }
        #expect(throws: PackError.self) {
            _ = try PackFile(name: "map.pmtiles", bytes: 10, sha256: String(repeating: "A", count: 64))
        }
    }

    @Test("PackVerifier rejects symlinked and oversized manifest files")
    func readManifestGuards() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        // Symlink manifest.json -> .nonRegularFile("manifest.json")
        let targetURL = dir.appendingPathComponent("real.json", isDirectory: false)
        try Data("{}".utf8).write(to: targetURL)
        let manifestURL = dir.appendingPathComponent(TripPackConstants.manifestFileName, isDirectory: false)
        try FileManager.default.createSymbolicLink(at: manifestURL, withDestinationURL: targetURL)

        #expect(throws: PackError.nonRegularFile(TripPackConstants.manifestFileName)) {
            _ = try PackVerifier.readManifest(in: dir)
        }

        // Oversized regular manifest.json -> .manifestTooLarge
        try FileManager.default.removeItem(at: manifestURL)
        let oversized = Data(repeating: UInt8(ascii: " "), count: TripPackConstants.maxManifestBytes + 1)
        try oversized.write(to: manifestURL)
        #expect(throws: PackError.manifestTooLarge) {
            _ = try PackVerifier.readManifest(in: dir)
        }
    }

    @Test("PackVerifier.verifyFiles detects checksum and size mismatches")
    func verifyFilesDetectsMismatch() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let mapURL = dir.appendingPathComponent(TripPackConstants.mapFileName, isDirectory: false)
        let searchURL = dir.appendingPathComponent(TripPackConstants.searchFileName, isDirectory: false)
        let mapData = Data("pmtiles-bytes".utf8)
        let searchData = Data("sqlite-bytes".utf8)
        try mapData.write(to: mapURL)
        try searchData.write(to: searchURL)

        let mapMeta = try SHA256Digest.describeRegularFile(at: mapURL)
        let searchMeta = try SHA256Digest.describeRegularFile(at: searchURL)

        let manifestJSON = """
        {
          "version": 1,
          "map": {
            "id": "\(mapMeta.sha256)",
            "title": "Leadville",
            "source": "https://example.org/map",
            "attribution": "OSM",
            "license": "ODbL-1.0",
            "bytes": \(mapMeta.bytes),
            "sha256": "\(mapMeta.sha256)",
            "bounds": [-106.5, 39.0, -106.0, 39.5]
          },
          "files": [
            {"name": "map.pmtiles", "bytes": \(mapMeta.bytes), "sha256": "\(mapMeta.sha256)"},
            {"name": "search.sqlite", "bytes": \(searchMeta.bytes), "sha256": "\(searchMeta.sha256)"}
          ],
          "places": {
            "count": 10,
            "source": "https://example.org/places",
            "license": "ODbL-1.0",
            "attribution": "OSM"
          }
        }
        """
        let manifest = try TripPackManifest.decode(from: Data(manifestJSON.utf8))
        try PackVerifier.verifyFiles(in: dir, manifest: manifest)

        // Corrupt both files: concurrent verification must deterministically report the first manifest entry (map.pmtiles).
        try Data("corrupted-map".utf8).write(to: mapURL)
        try Data("corrupted-search".utf8).write(to: searchURL)
        do {
            try PackVerifier.verifyFiles(in: dir, manifest: manifest)
            Issue.record("Expected PackError.checksumMismatch")
        } catch let PackError.checksumMismatch(fileName, _, _, _, _) {
            #expect(fileName == TripPackConstants.mapFileName)
        } catch {
            Issue.record("Unexpected error: \(error)")
        }
    }

    @Test("PackVerifier.verifyFiles fails fast on byte-size mismatch and supports cancellation")
    func verifyFilesFailsFastOnSizeMismatchAndCancellation() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let mapURL = dir.appendingPathComponent(TripPackConstants.mapFileName, isDirectory: false)
        let payload = Data(repeating: 0x42, count: 4096)
        try payload.write(to: mapURL)
        let meta = try SHA256Digest.describeRegularFile(at: mapURL)

        let truncatedFile = try PackFile(name: TripPackConstants.mapFileName, bytes: meta.bytes + 128, sha256: meta.sha256)
        do {
            try PackVerifier.verifyFiles(in: dir, files: [truncatedFile])
            Issue.record("Expected PackError.checksumMismatch for wrong file size")
        } catch let PackError.checksumMismatch(fileName, expectedBytes, actualBytes, _, actualSHA256) {
            #expect(fileName == TripPackConstants.mapFileName)
            #expect(expectedBytes == meta.bytes + 128)
            #expect(actualBytes == meta.bytes)
            // Fail-fast fstat mismatch exits without hashing the file body.
            #expect(actualSHA256.isEmpty)
        }

        let cancelled = try SHA256Digest.verifyRegularFile(
            at: mapURL,
            fileName: TripPackConstants.mapFileName,
            expectedBytes: meta.bytes,
            expectedSHA256: meta.sha256,
            shouldCancel: { true }
        )
        #expect(!cancelled)
    }
}
