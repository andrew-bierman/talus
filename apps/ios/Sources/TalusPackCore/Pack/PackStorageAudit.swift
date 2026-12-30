import Foundation

/// Classification of a directory stored under the device's trip-pack root.
public enum PackStorageEntryKind: String, Sendable, Equatable, Hashable, Codable {
    case activePack
    case inactivePack
    case partialStaging
    case repairStaging
    case damagedStaging
    case orphanDirectory
}

/// Measured disk footprint for one directory inside `PackStore.rootDirectoryURL`.
public struct PackStorageEntry: Sendable, Equatable, Hashable, Identifiable {
    public let id: String
    public let kind: PackStorageEntryKind
    public let title: String?
    public let diskBytes: Int64
    public let expectedBytes: Int64?
    public let reclaimable: Bool

    public init(
        id: String,
        kind: PackStorageEntryKind,
        title: String?,
        diskBytes: Int64,
        expectedBytes: Int64?,
        reclaimable: Bool
    ) {
        self.id = id
        self.kind = kind
        self.title = title
        self.diskBytes = diskBytes
        self.expectedBytes = expectedBytes
        self.reclaimable = reclaimable
    }
}

/// Full on-device storage breakdown across active packs, inactive packs, and staging leftovers.
public struct PackStorageAuditReport: Sendable, Equatable {
    public let entries: [PackStorageEntry]
    public let activePackBytes: Int64
    public let inactivePackBytes: Int64
    public let stagingAndOrphanBytes: Int64

    public init(
        entries: [PackStorageEntry],
        activePackBytes: Int64,
        inactivePackBytes: Int64,
        stagingAndOrphanBytes: Int64
    ) {
        self.entries = entries
        self.activePackBytes = activePackBytes
        self.inactivePackBytes = inactivePackBytes
        self.stagingAndOrphanBytes = stagingAndOrphanBytes
    }

    public var totalBytes: Int64 {
        activePackBytes + inactivePackBytes + stagingAndOrphanBytes
    }

    public var reclaimableBytes: Int64 {
        entries.reduce(0) { $0 + ($1.reclaimable ? $1.diskBytes : 0) }
    }

    public var inactivePackCount: Int {
        entries.reduce(0) { $0 + ($1.kind == .inactivePack ? 1 : 0) }
    }

    public var stagingEntryCount: Int {
        entries.reduce(0) { partial, entry in
            switch entry.kind {
            case .partialStaging, .repairStaging, .damagedStaging, .orphanDirectory:
                return partial + 1
            case .activePack, .inactivePack:
                return partial
            }
        }
    }
}

/// Walks a `PackStore` root directory without following symlinks to report disk footprint and reclaimable staging space.
public enum PackStorageAuditor {
    public static func audit(
        rootDirectoryURL: URL,
        activeVersionID: String?
    ) throws -> PackStorageAuditReport {
        let fm = FileManager.default
        guard fm.fileExists(atPath: rootDirectoryURL.path) else {
            return PackStorageAuditReport(
                entries: [],
                activePackBytes: 0,
                inactivePackBytes: 0,
                stagingAndOrphanBytes: 0
            )
        }

        let children = try fm.contentsOfDirectory(
            at: rootDirectoryURL,
            includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey],
            options: [.skipsHiddenFiles]
        )

        var entries: [PackStorageEntry] = []
        var activeBytes: Int64 = 0
        var inactiveBytes: Int64 = 0
        var stagingBytes: Int64 = 0

        for childURL in children {
            let values = try? childURL.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            guard values?.isDirectory == true, values?.isSymbolicLink != true else {
                continue
            }

            let name = childURL.lastPathComponent
            let kind = classify(directoryName: name, activeVersionID: activeVersionID)
            let bytes = measureDirectoryBytes(at: childURL)
            let manifest = try? PackVerifier.readManifest(in: childURL)

            let reclaimable: Bool
            switch kind {
            case .activePack:
                activeBytes += bytes
                reclaimable = false
            case .inactivePack:
                inactiveBytes += bytes
                reclaimable = false
            case .partialStaging, .repairStaging, .damagedStaging, .orphanDirectory:
                stagingBytes += bytes
                reclaimable = true
            }

            entries.append(
                PackStorageEntry(
                    id: name,
                    kind: kind,
                    title: manifest?.map.title,
                    diskBytes: bytes,
                    expectedBytes: manifest?.totalBytes,
                    reclaimable: reclaimable
                )
            )
        }

        entries.sort { lhs, rhs in
            let lhsActive = lhs.kind == .activePack
            let rhsActive = rhs.kind == .activePack
            if lhsActive != rhsActive {
                return lhsActive
            }
            if lhs.diskBytes != rhs.diskBytes {
                return lhs.diskBytes > rhs.diskBytes
            }
            return lhs.id < rhs.id
        }

        return PackStorageAuditReport(
            entries: entries,
            activePackBytes: activeBytes,
            inactivePackBytes: inactiveBytes,
            stagingAndOrphanBytes: stagingBytes
        )
    }

    static func classify(directoryName: String, activeVersionID: String?) -> PackStorageEntryKind {
        if directoryName.hasSuffix(".partial") {
            return .partialStaging
        }
        if directoryName.hasSuffix(".repair") {
            return .repairStaging
        }
        if directoryName.hasSuffix(".damaged") {
            return .damagedStaging
        }
        if SHA256Digest.isValidLowercaseHex(directoryName) {
            return directoryName == activeVersionID ? .activePack : .inactivePack
        }
        return .orphanDirectory
    }

    /// Recursively totals regular-file sizes inside `directoryURL`, never traversing symlinks.
    static func measureDirectoryBytes(at directoryURL: URL) -> Int64 {
        let fm = FileManager.default
        var total: Int64 = 0
        var stack: [URL] = [directoryURL]

        while let current = stack.popLast() {
            guard let items = try? fm.contentsOfDirectory(
                at: current,
                includingPropertiesForKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey, .fileSizeKey],
                options: []
            ) else {
                continue
            }
            for item in items {
                guard let values = try? item.resourceValues(
                    forKeys: [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey, .fileSizeKey]
                ) else {
                    continue
                }
                if values.isSymbolicLink == true {
                    continue
                }
                if values.isDirectory == true {
                    stack.append(item)
                } else if values.isRegularFile == true, let size = values.fileSize, size > 0 {
                    total += Int64(size)
                }
            }
        }
        return total
    }
}
