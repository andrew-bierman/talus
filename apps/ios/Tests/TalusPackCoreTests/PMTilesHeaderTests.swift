import Foundation
import Testing
@testable import TalusPackCore

@Suite("PMTilesHeader")
struct PMTilesHeaderTests {
    private func makeHeader(
        magic: String = "PMTiles",
        version: UInt8 = 3,
        tileType: UInt8 = 1,
        minZoom: UInt8 = 2,
        maxZoom: UInt8 = 14,
        westE7: Int32 = -1_065_000_000,
        southE7: Int32 = 390_000_000,
        eastE7: Int32 = -1_060_000_000,
        northE7: Int32 = 395_000_000
    ) -> Data {
        var bytes = [UInt8](repeating: 0, count: PMTilesHeader.headerByteCount)
        for (idx, b) in Array(magic.utf8).prefix(7).enumerated() {
            bytes[idx] = b
        }
        bytes[7] = version
        bytes[99] = tileType
        bytes[100] = minZoom
        bytes[101] = maxZoom

        func writeInt32LE(_ value: Int32, at offset: Int) {
            let u = UInt32(bitPattern: value)
            for i in 0..<4 {
                bytes[offset + i] = UInt8((u >> (i * 8)) & 0xff)
            }
        }
        writeInt32LE(westE7, at: 102)
        writeInt32LE(southE7, at: 106)
        writeInt32LE(eastE7, at: 110)
        writeInt32LE(northE7, at: 114)
        return Data(bytes)
    }

    @Test("Parses valid v3 header and all tile types")
    func parsesValidHeaders() throws {
        let expected: [(UInt8, PMTilesHeader.TileType)] = [
            (1, .mvt), (2, .png), (3, .jpeg), (4, .webp), (5, .avif), (99, .unknown)
        ]
        for (code, tileType) in expected {
            let header = makeHeader(tileType: code)
            let parsed = try PMTilesHeader.parse(header: header, archiveSize: 127)
            #expect(parsed.specVersion == 3)
            #expect(parsed.tileType == tileType)
            #expect(parsed.minZoom == 2)
            #expect(parsed.maxZoom == 14)
            #expect(parsed.bounds.west == -106.5)
            #expect(parsed.bounds.north == 39.5)
        }
    }

    @Test("Rejects short headers, bad magic/version, out-of-bounds sections, and invalid bounds")
    func rejectsInvalidHeaders() {
        #expect(throws: PackError.self) {
            _ = try PMTilesHeader.parse(header: Data(repeating: 0, count: 126), archiveSize: 126)
        }
        #expect(throws: PackError.self) {
            _ = try PMTilesHeader.parse(header: makeHeader(magic: "NotPMT!"), archiveSize: 127)
        }
        #expect(throws: PackError.self) {
            _ = try PMTilesHeader.parse(header: makeHeader(version: 2), archiveSize: 127)
        }
        #expect(throws: PackError.self) {
            _ = try PMTilesHeader.parse(header: makeHeader(westE7: -1_060_000_000, eastE7: -1_065_000_000), archiveSize: 127)
        }

        var badSection = [UInt8](makeHeader())
        // Section 0: offset=100 (< 127), length=10
        badSection[8] = 100
        badSection[16] = 10
        #expect(throws: PackError.self) {
            _ = try PMTilesHeader.parse(header: Data(badSection), archiveSize: 500)
        }
    }

    @Test("Reads header from file URL and rejects short files")
    func readsFromFileURL() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("talus-pmt-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let validURL = dir.appendingPathComponent("valid.pmtiles")
        try makeHeader(tileType: 2).write(to: validURL)
        let parsed = try PMTilesHeader.read(from: validURL)
        #expect(parsed.tileType == .png)

        let shortURL = dir.appendingPathComponent("short.pmtiles")
        try Data([1, 2, 3]).write(to: shortURL)
        #expect(throws: PackError.self) {
            _ = try PMTilesHeader.read(from: shortURL)
        }
    }
}
