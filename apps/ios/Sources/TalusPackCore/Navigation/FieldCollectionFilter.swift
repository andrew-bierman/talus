import Foundation

/// Pure, cross-platform filtering and category aggregation for saved field waypoints and GPX tracks.
public enum FieldCollectionFilter {
    /// Splits a filter query on whitespace into non-empty tokens.
    public static func tokens(from query: String) -> [String] {
        query
            .split(whereSeparator: { $0.isWhitespace })
            .map(String.init)
    }

    /// Filters saved waypoints by optional category and multi-token case-/diacritic-insensitive query
    /// matching `name`, `notes`, or `category.displayTitle`.
    public static func filterWaypoints(
        _ waypoints: [FieldWaypoint],
        query: String,
        category: WaypointCategory? = nil
    ) -> [FieldWaypoint] {
        let queryTokens = tokens(from: query)
        guard category != nil || !queryTokens.isEmpty else {
            return waypoints
        }
        return waypoints.filter { waypoint in
            if let category, waypoint.category != category {
                return false
            }
            guard !queryTokens.isEmpty else { return true }
            return queryTokens.allSatisfy { token in
                containsInsensitive(waypoint.name, token)
                    || (!waypoint.notes.isEmpty && containsInsensitive(waypoint.notes, token))
                    || containsInsensitive(waypoint.category.displayTitle, token)
            }
        }
    }

    /// Counts saved waypoints per `WaypointCategory` in a single pass.
    public static func countWaypointsByCategory(_ waypoints: [FieldWaypoint]) -> [WaypointCategory: Int] {
        var counts: [WaypointCategory: Int] = [:]
        counts.reserveCapacity(WaypointCategory.allCases.count)
        for waypoint in waypoints {
            counts[waypoint.category, default: 0] += 1
        }
        return counts
    }

    /// Filters saved GPX tracks by multi-token case-/diacritic-insensitive query matching `name`.
    public static func filterTracks(
        _ tracks: [GPXTrack],
        query: String
    ) -> [GPXTrack] {
        let queryTokens = tokens(from: query)
        guard !queryTokens.isEmpty else {
            return tracks
        }
        return tracks.filter { track in
            queryTokens.allSatisfy { token in
                containsInsensitive(track.name, token)
            }
        }
    }

    private static func containsInsensitive(_ text: String, _ token: String) -> Bool {
        text.range(of: token, options: [.caseInsensitive, .diacriticInsensitive]) != nil
    }
}
