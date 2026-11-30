import Foundation

/// Parsed PMTiles v3 binary header matching `archiveBounds` in Talus `main.go`.
public struct PMTilesHeader: Sendable, Equatable {
    public enum TileType: UInt8, Sendable, Equatable {
        case unknown = 0
        case mvt = 1
        case png = 2
        case jpeg = 3
        case webp = 4
        case avif = 5
    }

    public let specVersion: UInt8
    public let tileType: TileType
    public let minZoom: UInt8
    public let maxZoom: UInt8
    public let bounds: BoundingBox

    public static let headerByteCount = 127

    public static func read(from fileURL: URL) throws -> PMTilesHeader {
        let attributes = try FileManager.default.attributesOfItem(atPath: fileURL.path)
        let fileSize = (attributes[.size] as? NSNumber)?.uint64Value ?? 0
        let handle = try FileHandle(forReadingFrom: fileURL)
        defer { try? handle.close() }
        guard let header = try handle.read(upToCount: headerByteCount),
              header.count == headerByteCount
        else {
            throw PackError.invalidPMTilesArchive("PMTiles header is shorter than 127 bytes")
        }
        return try parse(header: header, archiveSize: fileSize)
    }

    public static func parse(header: Data, archiveSize: UInt64) throws -> PMTilesHeader {
        guard header.count >= headerByteCount else {
            throw PackError.invalidPMTilesArchive("PMTiles header is shorter than 127 bytes")
        }
        let bytes = [UInt8](header.prefix(headerByteCount))
        let magic = String(decoding: bytes[0..<7], as: UTF8.self)
        guard magic == "PMTiles", bytes[7] == 3 else {
            throw PackError.invalidPMTilesArchive("expected a PMTiles v3 archive")
        }

        var index = 8
        while index < 72 {
            let offset = readUInt64LE(bytes, at: index)
            let length = readUInt64LE(bytes, at: index + 8)
            if offset > archiveSize || length > archiveSize - offset || (length > 0 && offset < 127) {
                throw PackError.invalidPMTilesArchive("PMTiles section extends outside the archive")
            }
            index += 16
        }

        let west = Double(readInt32LE(bytes, at: 102)) / 1e7
        let south = Double(readInt32LE(bytes, at: 106)) / 1e7
        let east = Double(readInt32LE(bytes, at: 110)) / 1e7
        let north = Double(readInt32LE(bytes, at: 114)) / 1e7

        guard west < east, south < north else {
            throw PackError.invalidPMTilesArchive("invalid PMTiles coverage bounds")
        }
        let bounds = try BoundingBox(west: west, south: south, east: east, north: north)
        let tileType = TileType(rawValue: bytes[99]) ?? .unknown
        return PMTilesHeader(
            specVersion: bytes[7],
            tileType: tileType,
            minZoom: bytes[100],
            maxZoom: bytes[101],
            bounds: bounds
        )
    }

    private static func readUInt64LE(_ bytes: [UInt8], at offset: Int) -> UInt64 {
        var result: UInt64 = 0
        for shift in 0..<8 {
            result |= UInt64(bytes[offset + shift]) << (UInt64(shift) * 8)
        }
        return result
    }

    private static func readInt32LE(_ bytes: [UInt8], at offset: Int) -> Int32 {
        let word = UInt32(bytes[offset])
            | (UInt32(bytes[offset + 1]) << 8)
            | (UInt32(bytes[offset + 2]) << 16)
            | (UInt32(bytes[offset + 3]) << 24)
        return Int32(bitPattern: word)
    }
}
