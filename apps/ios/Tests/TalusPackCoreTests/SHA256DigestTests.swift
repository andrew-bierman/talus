import Foundation
import Testing
@testable import TalusPackCore

@Suite("SHA256Digest")
struct SHA256DigestTests {
    @Test("Validates 64-char lowercase hex strings and rejects uppercase or wrong lengths")
    func validatesLowercaseHex() {
        let valid = String(repeating: "a0", count: 32)
        #expect(SHA256Digest.isValidLowercaseHex(valid))
        #expect(!SHA256Digest.isValidLowercaseHex(valid.uppercased()))
        #expect(!SHA256Digest.isValidLowercaseHex(String(valid.dropLast())))
        #expect(!SHA256Digest.isValidLowercaseHex(valid + "0"))
        #expect(!SHA256Digest.isValidLowercaseHex(String(repeating: "g", count: 64)))
    }

    @Test("Computes digest for regular files and rejects directories and symlinks")
    func describesRegularFileAndRejectsNonRegular() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-sha-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let payload = Data("talus-sha256-check".utf8)
        let fileURL = dir.appendingPathComponent("payload.bin")
        try payload.write(to: fileURL)

        let described = try SHA256Digest.describeRegularFile(at: fileURL)
        #expect(described.bytes == Int64(payload.count))
        #expect(described.sha256 == SHA256Digest.hex(for: payload))

        let subDir = dir.appendingPathComponent("subdir", isDirectory: true)
        try FileManager.default.createDirectory(at: subDir, withIntermediateDirectories: true)
        #expect(throws: PackError.self) {
            _ = try SHA256Digest.describeRegularFile(at: subDir)
        }

        let linkURL = dir.appendingPathComponent("payload-link.bin")
        try FileManager.default.createSymbolicLink(at: linkURL, withDestinationURL: fileURL)
        #expect(throws: PackError.self) {
            _ = try SHA256Digest.describeRegularFile(at: linkURL)
        }
    }
}
