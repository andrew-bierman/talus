import Foundation

/// Pure FTS5-aligned word-prefix matcher for highlighting offline place search results.
public enum PlaceSearchTextMatcher {
    private static func isASCIIWordByte(_ byte: UInt8) -> Bool {
        (byte >= UInt8(ascii: "a") && byte <= UInt8(ascii: "z"))
            || (byte >= UInt8(ascii: "A") && byte <= UInt8(ascii: "Z"))
            || (byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9"))
    }

    private static func lowercaseASCII(_ byte: UInt8) -> UInt8 {
        if byte >= UInt8(ascii: "A") && byte <= UInt8(ascii: "Z") {
            return byte | 0x20
        }
        return byte
    }

    private static func isPureASCII(_ string: String) -> Bool {
        for byte in string.utf8 where byte >= 0x80 {
            return false
        }
        return true
    }

    /// Extracts alphanumeric search tokens matching FTS5 prefix semantics (up to 12 tokens).
    public static func tokenize(_ query: String) -> [String] {
        if isPureASCII(query) {
            let utf8 = query.utf8
            var tokens: [String] = []
            var tokenStart: String.UTF8View.Index?
            var index = utf8.startIndex
            while index < utf8.endIndex {
                if isASCIIWordByte(utf8[index]) {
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
                index = utf8.index(after: index)
            }
            if let start = tokenStart, tokens.count < 12 {
                tokens.append(String(query[start..<utf8.endIndex]))
            }
            return tokens
        }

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
        guard !text.isEmpty, !query.isEmpty else { return [] }
        if isPureASCII(text) && isPureASCII(query) {
            return asciiPrefixMatchRanges(in: text, query: query)
        }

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

    private static func asciiPrefixMatchRanges(in text: String, query: String) -> [Range<String.Index>] {
        var tokenBytes: [UInt8] = []
        tokenBytes.reserveCapacity(query.utf8.count)
        var tokenBounds: [(start: Int, length: Int)] = []
        tokenBounds.reserveCapacity(4)

        var currentStart = -1
        for byte in query.utf8 {
            if isASCIIWordByte(byte) {
                if currentStart < 0 {
                    currentStart = tokenBytes.count
                }
                tokenBytes.append(lowercaseASCII(byte))
            } else if currentStart >= 0 {
                tokenBounds.append((currentStart, tokenBytes.count - currentStart))
                currentStart = -1
                if tokenBounds.count == 12 {
                    break
                }
            }
        }
        if currentStart >= 0 && tokenBounds.count < 12 {
            tokenBounds.append((currentStart, tokenBytes.count - currentStart))
        }
        guard !tokenBounds.isEmpty else { return [] }

        let utf8 = text.utf8
        var matches: [Range<String.Index>] = []
        var index = utf8.startIndex
        while index < utf8.endIndex {
            guard isASCIIWordByte(utf8[index]) else {
                index = utf8.index(after: index)
                continue
            }
            let wordStart = index
            var wordLen = 0
            while index < utf8.endIndex && isASCIIWordByte(utf8[index]) {
                wordLen += 1
                index = utf8.index(after: index)
            }

            var bestLen = 0
            for token in tokenBounds {
                let len = token.length
                if len <= bestLen || len > wordLen {
                    continue
                }
                var cursor = wordStart
                var matched = true
                for offset in 0..<len {
                    if lowercaseASCII(utf8[cursor]) != tokenBytes[token.start + offset] {
                        matched = false
                        break
                    }
                    cursor = utf8.index(after: cursor)
                }
                if matched {
                    bestLen = len
                }
            }
            if bestLen > 0 {
                let matchEnd = utf8.index(wordStart, offsetBy: bestLen)
                matches.append(wordStart..<matchEnd)
            }
        }
        return matches
    }
}
