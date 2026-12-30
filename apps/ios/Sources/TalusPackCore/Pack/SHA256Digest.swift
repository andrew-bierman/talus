import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

/// Streaming SHA-256 computation and lowercase 64-hex-character validation matching Talus `pack.go`.
public enum SHA256Digest {
    private static let readChunkSize = 256 * 1024
    fileprivate static let hexASCII: [UInt8] = Array("0123456789abcdef".utf8)

    public static func isValidLowercaseHex(_ value: String) -> Bool {
        guard value.utf8.count == 64 else { return false }
        for byte in value.utf8 {
            let isDigit = byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9")
            let isLowerHex = byte >= UInt8(ascii: "a") && byte <= UInt8(ascii: "f")
            if !isDigit && !isLowerHex {
                return false
            }
        }
        return true
    }

    public static func hex(for data: Data) -> String {
        var hasher = StreamHasher()
        hasher.update(data)
        return hasher.finalizeHex()
    }

    public static func describeRegularFile(at fileURL: URL) throws -> (bytes: Int64, sha256: String) {
        let values = try fileURL.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        guard values.isSymbolicLink != true, values.isRegularFile == true else {
            throw PackError.nonRegularFile(fileURL.lastPathComponent)
        }
        let handle = try FileHandle(forReadingFrom: fileURL)
        defer { try? handle.close() }

        var hasher = StreamHasher()
        var totalBytes: Int64 = 0
        while true {
            let count = try drainingAutoreleasePool {
                let chunk = try handle.read(upToCount: readChunkSize) ?? Data()
                hasher.update(chunk)
                return chunk.count
            }
            if count == 0 {
                break
            }
            totalBytes += Int64(count)
        }
        return (totalBytes, hasher.finalizeHex())
    }

    fileprivate static func encodeHex<S: Sequence>(_ bytes: S) -> String where S.Element == UInt8 {
        var utf8: [UInt8] = []
        utf8.reserveCapacity(64)
        for byte in bytes {
            utf8.append(hexASCII[Int(byte >> 4)])
            utf8.append(hexASCII[Int(byte & 0x0F)])
        }
        return String(decoding: utf8, as: UTF8.self)
    }

    /// On Darwin `FileHandle` reads are autoreleased, so an undrained loop holds a whole multi-gigabyte pack in memory.
    private static func drainingAutoreleasePool<R>(_ body: () throws -> R) throws -> R {
        #if canImport(ObjectiveC)
        return try autoreleasepool(invoking: body)
        #else
        return try body()
        #endif
    }
}

struct StreamHasher: Sendable {
    #if canImport(CryptoKit)
    private var inner = SHA256()

    mutating func update(_ data: Data) {
        inner.update(data: data)
    }

    mutating func finalizeHex() -> String {
        SHA256Digest.encodeHex(inner.finalize())
    }
    #else
    private static let roundConstants: [UInt32] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ]

    private var state: [UInt32] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]
    private var blockBuffer = [UInt8](repeating: 0, count: 64)
    private var blockFilled = 0
    private var schedule = [UInt32](repeating: 0, count: 64)
    private var byteCount: UInt64 = 0

    mutating func update(_ data: Data) {
        guard !data.isEmpty else { return }
        byteCount &+= UInt64(data.count)
        data.withUnsafeBytes { raw in
            guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return }
            let total = raw.count
            var offset = 0

            if blockFilled > 0 {
                let take = min(64 - blockFilled, total)
                for idx in 0..<take {
                    blockBuffer[blockFilled + idx] = base[idx]
                }
                blockFilled += take
                offset += take
                if blockFilled == 64 {
                    compressBufferedBlock()
                    blockFilled = 0
                }
            }

            while total - offset >= 64 {
                compressBlock(base + offset)
                offset += 64
            }

            let remaining = total - offset
            if remaining > 0 {
                for idx in 0..<remaining {
                    blockBuffer[idx] = base[offset + idx]
                }
                blockFilled = remaining
            }
        }
    }

    mutating func finalizeHex() -> String {
        var copy = self
        let bitLength = copy.byteCount &* 8
        copy.blockBuffer[copy.blockFilled] = 0x80
        copy.blockFilled += 1
        if copy.blockFilled > 56 {
            for idx in copy.blockFilled..<64 {
                copy.blockBuffer[idx] = 0
            }
            copy.compressBufferedBlock()
            copy.blockFilled = 0
        }
        for idx in copy.blockFilled..<56 {
            copy.blockBuffer[idx] = 0
        }
        for idx in 0..<8 {
            copy.blockBuffer[56 + idx] = UInt8((bitLength >> UInt64((7 - idx) * 8)) & 0xFF)
        }
        copy.compressBufferedBlock()

        var utf8: [UInt8] = []
        utf8.reserveCapacity(64)
        for word in copy.state {
            for shift in stride(from: 28, through: 0, by: -4) {
                utf8.append(SHA256Digest.hexASCII[Int((word >> UInt32(shift)) & 0x0F)])
            }
        }
        return String(decoding: utf8, as: UTF8.self)
    }

    private mutating func compressBufferedBlock() {
        let block = blockBuffer
        block.withUnsafeBufferPointer { ptr in
            if let base = ptr.baseAddress {
                compressBlock(base)
            }
        }
    }

    private mutating func compressBlock(_ bytes: UnsafePointer<UInt8>) {
        for index in 0..<16 {
            let base = index * 4
            schedule[index] = (UInt32(bytes[base]) << 24)
                | (UInt32(bytes[base + 1]) << 16)
                | (UInt32(bytes[base + 2]) << 8)
                | UInt32(bytes[base + 3])
        }
        for index in 16..<64 {
            let w15 = schedule[index - 15]
            let w2 = schedule[index - 2]
            let s0 = rotateRight(w15, by: 7) ^ rotateRight(w15, by: 18) ^ (w15 >> 3)
            let s1 = rotateRight(w2, by: 17) ^ rotateRight(w2, by: 19) ^ (w2 >> 10)
            schedule[index] = schedule[index - 16] &+ s0 &+ schedule[index - 7] &+ s1
        }

        var a = state[0]
        var b = state[1]
        var c = state[2]
        var d = state[3]
        var e = state[4]
        var f = state[5]
        var g = state[6]
        var h = state[7]

        for index in 0..<64 {
            let sum1 = rotateRight(e, by: 6) ^ rotateRight(e, by: 11) ^ rotateRight(e, by: 25)
            let choice = (e & f) ^ ((~e) & g)
            let temp1 = h &+ sum1 &+ choice &+ Self.roundConstants[index] &+ schedule[index]
            let sum0 = rotateRight(a, by: 2) ^ rotateRight(a, by: 13) ^ rotateRight(a, by: 22)
            let majority = (a & b) ^ (a & c) ^ (b & c)
            let temp2 = sum0 &+ majority

            h = g
            g = f
            f = e
            e = d &+ temp1
            d = c
            c = b
            b = a
            a = temp1 &+ temp2
        }

        state[0] &+= a
        state[1] &+= b
        state[2] &+= c
        state[3] &+= d
        state[4] &+= e
        state[5] &+= f
        state[6] &+= g
        state[7] &+= h
    }

    private func rotateRight(_ value: UInt32, by count: UInt32) -> UInt32 {
        (value >> count) | (value << (32 - count))
    }
    #endif
}
