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

    @Test("Matches NIST SHA-256 test vectors across block padding boundaries and streaming chunk splits")
    func matchesNISTVectorsAndChunkedStreaming() {
        #expect(
            SHA256Digest.hex(for: Data())
                == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        )
        #expect(
            SHA256Digest.hex(for: Data("abc".utf8))
                == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        )
        #expect(
            SHA256Digest.hex(for: Data("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq".utf8))
                == "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        )

        // Exercise 55, 56, 63, 64, and 65 byte boundaries with uneven chunked streaming.
        for length in [55, 56, 63, 64, 65, 300_000] {
            let payload = Data((0..<length).map { UInt8($0 & 0xFF) })
            let whole = SHA256Digest.hex(for: payload)

            var streamed = StreamHasher()
            var offset = 0
            let stepSizes = [1, 7, 19, 64, 131, 4096]
            var stepIndex = 0
            while offset < payload.count {
                let take = min(stepSizes[stepIndex % stepSizes.count], payload.count - offset)
                streamed.update(payload.subdata(in: offset..<(offset + take)))
                offset += take
                stepIndex += 1
            }
            #expect(streamed.finalizeHex() == whole)
        }
    }
}
