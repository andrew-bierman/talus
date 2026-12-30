import Foundation
#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#elseif canImport(Musl)
import Musl
#endif

private func posixReadBytes(_ fd: Int32, _ buf: UnsafeMutableRawPointer, _ count: Int) -> Int {
    read(fd, buf, count)
}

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
        let fd = open(fileURL.path, O_RDONLY)
        guard fd >= 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
        defer { _ = close(fd) }

        var st = stat()
        guard fstat(fd, &st) == 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
        let fileSize = st.st_size > 0 ? UInt64(st.st_size) : 0

        var buffer = [UInt8](repeating: 0, count: headerByteCount)
        var totalRead = 0
        while totalRead < headerByteCount {
            let count = buffer.withUnsafeMutableBytes { raw in
                posixReadBytes(fd, raw.baseAddress!.advanced(by: totalRead), headerByteCount - totalRead)
            }
            if count > 0 {
                totalRead += count
            } else if count == 0 {
                break
            } else if errno == EINTR {
                continue
            } else {
                throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
            }
        }
        guard totalRead == headerByteCount else {
            throw PackError.invalidPMTilesArchive("PMTiles header is shorter than 127 bytes")
        }
        return try buffer.withUnsafeBytes { try parse(bytes: $0, archiveSize: fileSize) }
    }

    public static func parse(header: Data, archiveSize: UInt64) throws -> PMTilesHeader {
        guard header.count >= headerByteCount else {
            throw PackError.invalidPMTilesArchive("PMTiles header is shorter than 127 bytes")
        }
        return try header.withUnsafeBytes { try parse(bytes: $0, archiveSize: archiveSize) }
    }

    private static func parse(bytes: UnsafeRawBufferPointer, archiveSize: UInt64) throws -> PMTilesHeader {
        guard bytes.count >= headerByteCount else {
            throw PackError.invalidPMTilesArchive("PMTiles header is shorter than 127 bytes")
        }
        // "PMTiles" ASCII magic + version 3 without allocating a String or copying bytes.
        guard bytes[0] == 0x50,
              bytes[1] == 0x4D,
              bytes[2] == 0x54,
              bytes[3] == 0x69,
              bytes[4] == 0x6C,
              bytes[5] == 0x65,
              bytes[6] == 0x73,
              bytes[7] == 3
        else {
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

    private static func readUInt64LE(_ bytes: UnsafeRawBufferPointer, at offset: Int) -> UInt64 {
        var result: UInt64 = 0
        for shift in 0..<8 {
            result |= UInt64(bytes[offset + shift]) << (UInt64(shift) * 8)
        }
        return result
    }

    private static func readInt32LE(_ bytes: UnsafeRawBufferPointer, at offset: Int) -> Int32 {
        let word = UInt32(bytes[offset])
            | (UInt32(bytes[offset + 1]) << 8)
            | (UInt32(bytes[offset + 2]) << 16)
            | (UInt32(bytes[offset + 3]) << 24)
        return Int32(bitPattern: word)
    }
}
