import Foundation

/// Pure FTS5-aligned word-prefix matcher for highlighting offline place search results.
public enum PlaceSearchTextMatcher {
    /// Extracts alphanumeric search tokens matching FTS5 prefix semantics (up to 12 tokens).
    public static func tokenize(_ query: String) -> [String] {
        var tokens: [String] = []
        var tokenStart: String.Index?
        var index = query.startIndex
        while index < query.endIndex {
            let ch = query[index]
            if ch.isLetter || ch.isNumber {
                if tokenStart == nil {
                    tokenStart = index
                }
            } else if let start = tokenStart {
                tokens.append(String(query[start..<index]))
                tokenStart = nil
                if tokens.count == 12 {
                    break
                }
            }
            index = query.index(after: index)
        }
        if let start = tokenStart, tokens.count < 12 {
            tokens.append(String(query[start..<query.endIndex]))
        }
        return tokens
    }

    /// Returns non-overlapping, sorted `Range<String.Index>` spans in `text` whose words start with
    /// any query token (case- and diacritic-insensitive).
    public static func prefixMatchRanges(in text: String, query: String) -> [Range<String.Index>] {
        guard !text.isEmpty else { return [] }
        let tokens = tokenize(query)
        guard !tokens.isEmpty else { return [] }

        var matches: [Range<String.Index>] = []
        var index = text.startIndex
        while index < text.endIndex {
            let ch = text[index]
            guard ch.isLetter || ch.isNumber else {
                index = text.index(after: index)
                continue
            }
            let wordStart = index
            while index < text.endIndex && (text[index].isLetter || text[index].isNumber) {
                index = text.index(after: index)
            }
            let wordRange = wordStart..<index
            var bestEnd: String.Index?
            for token in tokens {
                if let found = text.range(
                    of: token,
                    options: [.caseInsensitive, .diacriticInsensitive, .anchored],
                    range: wordRange
                ) {
                    if let current = bestEnd {
                        if found.upperBound > current {
                            bestEnd = found.upperBound
                        }
                    } else {
                        bestEnd = found.upperBound
                    }
                }
            }
            if let bestEnd, bestEnd > wordStart {
                matches.append(wordStart..<bestEnd)
            }
        }
        return matches
    }
}
