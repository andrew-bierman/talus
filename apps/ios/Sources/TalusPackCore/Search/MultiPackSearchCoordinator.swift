import Foundation

/// A single offline place hit annotated with the installed trip pack that produced it.
public struct MultiPackPlaceHit: Sendable, Equatable, Hashable, Identifiable {
    public let place: Place
    public let packVersionID: String
    public let packTitle: String
    public let isFromActivePack: Bool

    public init(
        place: Place,
        packVersionID: String,
        packTitle: String,
        isFromActivePack: Bool
    ) {
        self.place = place
        self.packVersionID = packVersionID
        self.packTitle = packTitle
        self.isFromActivePack = isFromActivePack
    }

    public var id: String {
        "\(packVersionID):\(place.id)"
    }
}

/// Aggregated result from searching across all locally installed offline trip packs.
public struct MultiPackSearchReport: Sendable, Equatable {
    public let hits: [MultiPackPlaceHit]
    public let searchedPackCount: Int
    public let skippedPackIDs: [String]

    public init(
        hits: [MultiPackPlaceHit],
        searchedPackCount: Int,
        skippedPackIDs: [String] = []
    ) {
        self.hits = hits
        self.searchedPackCount = searchedPackCount
        self.skippedPackIDs = skippedPackIDs
    }
}

/// Concurrently queries `search.sqlite` across every installed offline trip pack with zero network I/O.
///
/// Packs outside an optional `bounds` filter are skipped before opening SQLite, corrupt secondary packs are
/// recorded in `skippedPackIDs` without aborting healthy packs, and duplicate places across overlapping
/// regional packs prefer the currently active pack.
public struct MultiPackSearchCoordinator: Sendable {
    public static let defaultLimit = 40

    public init() {}

    public func search(
        packs: [InstalledPack],
        activePackID: String? = nil,
        query: String,
        bounds: BoundingBox? = nil,
        limit: Int = MultiPackSearchCoordinator.defaultLimit
    ) async throws -> MultiPackSearchReport {
        // Validate syntax, word count, and UTF-8 byte ceiling upfront even when no packs are installed.
        _ = try PlaceSearchIndex.makeFTS5MatchExpression(from: query)
        guard limit > 0, !packs.isEmpty else {
            return MultiPackSearchReport(hits: [], searchedPackCount: 0, skippedPackIDs: [])
        }

        let candidates = packs.filter { pack in
            guard let bounds, let packBounds = pack.manifest.map.bounds else {
                return true
            }
            return packBounds.intersects(bounds)
        }
        guard !candidates.isEmpty else {
            return MultiPackSearchReport(hits: [], searchedPackCount: 0, skippedPackIDs: [])
        }

        struct PackOutcome: Sendable {
            let packVersionID: String
            let packTitle: String
            let isFromActivePack: Bool
            let places: [Place]?
        }

        let outcomes: [PackOutcome] = try await withThrowingTaskGroup(of: PackOutcome.self) { group in
            for pack in candidates {
                let isActive = pack.versionID == activePackID
                group.addTask {
                    try Task.checkCancellation()
                    do {
                        let index = try PlaceSearchIndex(databaseURL: pack.searchDatabaseURL)
                        let matches = try index.find(query: query, bounds: bounds)
                        return PackOutcome(
                            packVersionID: pack.versionID,
                            packTitle: pack.manifest.map.title,
                            isFromActivePack: isActive,
                            places: matches
                        )
                    } catch PlaceSearchError.invalidQuery {
                        throw PlaceSearchError.invalidQuery
                    } catch {
                        return PackOutcome(
                            packVersionID: pack.versionID,
                            packTitle: pack.manifest.map.title,
                            isFromActivePack: isActive,
                            places: nil
                        )
                    }
                }
            }

            var collected: [PackOutcome] = []
            collected.reserveCapacity(candidates.count)
            for try await outcome in group {
                collected.append(outcome)
            }
            return collected
        }

        struct RankedHit {
            let hit: MultiPackPlaceHit
            let rankInPack: Int
            let dedupeKey: String
        }

        var skippedPackIDs: [String] = []
        var searchedPackCount = 0
        var ranked: [RankedHit] = []

        for outcome in outcomes {
            guard let places = outcome.places else {
                skippedPackIDs.append(outcome.packVersionID)
                continue
            }
            searchedPackCount += 1
            for (rank, place) in places.enumerated() {
                let hit = MultiPackPlaceHit(
                    place: place,
                    packVersionID: outcome.packVersionID,
                    packTitle: outcome.packTitle,
                    isFromActivePack: outcome.isFromActivePack
                )
                ranked.append(
                    RankedHit(
                        hit: hit,
                        rankInPack: rank,
                        dedupeKey: Self.deduplicationKey(for: place)
                    )
                )
            }
        }

        ranked.sort { lhs, rhs in
            if lhs.hit.isFromActivePack != rhs.hit.isFromActivePack {
                return lhs.hit.isFromActivePack
            }
            if lhs.rankInPack != rhs.rankInPack {
                return lhs.rankInPack < rhs.rankInPack
            }
            let nameOrder = lhs.hit.place.name.localizedCaseInsensitiveCompare(rhs.hit.place.name)
            if nameOrder != .orderedSame {
                return nameOrder == .orderedAscending
            }
            let titleOrder = lhs.hit.packTitle.localizedCaseInsensitiveCompare(rhs.hit.packTitle)
            if titleOrder != .orderedSame {
                return titleOrder == .orderedAscending
            }
            return lhs.hit.packVersionID < rhs.hit.packVersionID
        }

        var seenKeys = Set<String>()
        seenKeys.reserveCapacity(min(ranked.count, limit))
        var deduped: [MultiPackPlaceHit] = []
        deduped.reserveCapacity(min(ranked.count, limit))

        for entry in ranked {
            if seenKeys.insert(entry.dedupeKey).inserted {
                deduped.append(entry.hit)
                if deduped.count >= limit {
                    break
                }
            }
        }

        skippedPackIDs.sort()
        return MultiPackSearchReport(
            hits: deduped,
            searchedPackCount: searchedPackCount,
            skippedPackIDs: skippedPackIDs
        )
    }

    private static func deduplicationKey(for place: Place) -> String {
        // Round to ~11 m (4 decimal places) so overlapping regional slices for the same landmark collapse cleanly.
        let latBucket = Int64((place.latitude * 10_000.0).rounded())
        let lonBucket = Int64((place.longitude * 10_000.0).rounded())
        let normName = place.name
            .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let normCategory = place.category
            .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return "\(normName)|\(normCategory)|\(latBucket)|\(lonBucket)"
    }
}
