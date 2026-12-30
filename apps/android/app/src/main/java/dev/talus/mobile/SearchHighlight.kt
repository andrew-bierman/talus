package dev.talus.mobile

import java.text.Normalizer
import java.util.Locale

internal const val LIVE_SEARCH_MIN_CHARS = 2
internal const val LIVE_SEARCH_DEBOUNCE_MS = 140L

/** Trims and collapses whitespace so equivalent queries share cache entries. */
internal fun normalizeSearchQuery(raw: String): String {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return ""
    var needsCollapse = false
    var prevSpace = false
    for (i in 0 until trimmed.length) {
        val ch = trimmed[i]
        if (ch.isWhitespace()) {
            if (ch != ' ' || prevSpace) {
                needsCollapse = true
                break
            }
            prevSpace = true
        } else {
            prevSpace = false
        }
    }
    if (!needsCollapse) return trimmed
    val out = StringBuilder(trimmed.length)
    var inWhitespace = false
    for (i in 0 until trimmed.length) {
        val ch = trimmed[i]
        if (ch.isWhitespace()) {
            if (!inWhitespace) {
                out.append(' ')
                inWhitespace = true
            }
        } else {
            out.append(ch)
            inWhitespace = false
        }
    }
    return out.toString()
}

private fun isSearchTokenChar(ch: Char): Boolean = ch.isLetterOrDigit()

private fun isPureAscii(text: String): Boolean {
    for (i in 0 until text.length) {
        if (text[i].code >= 0x80) return false
    }
    return true
}

private fun isAsciiWordChar(ch: Char): Boolean =
    ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9'

private fun lowercaseAscii(ch: Char): Char =
    if (ch in 'A'..'Z') (ch.code + 32).toChar() else ch

private fun asciiLowerSubstring(text: String, start: Int, end: Int): String {
    var hasUpper = false
    for (i in start until end) {
        if (text[i] in 'A'..'Z') {
            hasUpper = true
            break
        }
    }
    if (!hasUpper) return text.substring(start, end)
    val chars = CharArray(end - start)
    for (i in start until end) {
        chars[i - start] = lowercaseAscii(text[i])
    }
    return String(chars)
}

private fun foldTokenChars(raw: String): String {
    val decomp = Normalizer.normalize(raw, Normalizer.Form.NFD)
    val out = StringBuilder(decomp.length)
    var i = 0
    while (i < decomp.length) {
        val cp = decomp.codePointAt(i)
        val len = Character.charCount(cp)
        if (Character.getType(cp) != Character.NON_SPACING_MARK.toInt()) {
            out.appendCodePoint(Character.toLowerCase(cp))
        }
        i += len
    }
    return out.toString()
}

/** Splits a query into up to 12 deduplicated lowercase diacritic-folded FTS5 prefix tokens. */
internal fun extractSearchTokens(raw: String): List<String> {
    if (raw.isBlank()) return emptyList()
    if (isPureAscii(raw)) {
        val seen = LinkedHashSet<String>()
        var start = -1
        for (i in 0..raw.length) {
            val isWord = i < raw.length && isAsciiWordChar(raw[i])
            if (isWord) {
                if (start < 0) start = i
            } else if (start >= 0) {
                seen.add(asciiLowerSubstring(raw, start, i))
                start = -1
                if (seen.size >= 12) break
            }
        }
        return seen.toList()
    }
    val folded = foldTokenChars(raw)
    val seen = LinkedHashSet<String>()
    var start = -1
    for (i in 0..folded.length) {
        val isWord = i < folded.length && isSearchTokenChar(folded[i])
        if (isWord) {
            if (start < 0) start = i
        } else if (start >= 0) {
            seen.add(folded.substring(start, i))
            start = -1
            if (seen.size >= 12) break
        }
    }
    return seen.toList()
}

private fun asciiEqualsIgnoreCase(a: String, aStart: Int, b: String, bStart: Int, length: Int): Boolean {
    for (k in 0 until length) {
        if (lowercaseAscii(a[aStart + k]) != lowercaseAscii(b[bStart + k])) return false
    }
    return true
}

private fun findAsciiPrefixMatchRanges(text: String, query: String): List<IntRange> {
    val tokenStarts = IntArray(12)
    val tokenEnds = IntArray(12)
    var tokenCount = 0
    var start = -1
    for (i in 0..query.length) {
        val isWord = i < query.length && isAsciiWordChar(query[i])
        if (isWord) {
            if (start < 0) start = i
        } else if (start >= 0) {
            val len = i - start
            var duplicate = false
            for (t in 0 until tokenCount) {
                if (tokenEnds[t] - tokenStarts[t] == len && asciiEqualsIgnoreCase(query, tokenStarts[t], query, start, len)) {
                    duplicate = true
                    break
                }
            }
            if (!duplicate) {
                tokenStarts[tokenCount] = start
                tokenEnds[tokenCount] = i
                tokenCount++
                if (tokenCount == 12) break
            }
            start = -1
        }
    }
    if (tokenCount == 0) return emptyList()

    var matches: ArrayList<IntRange>? = null
    var pos = 0
    val textLen = text.length
    while (pos < textLen) {
        if (!isAsciiWordChar(text[pos])) {
            pos++
            continue
        }
        val wordStart = pos
        while (pos < textLen && isAsciiWordChar(text[pos])) pos++
        val wordLen = pos - wordStart
        var longest = 0
        for (t in 0 until tokenCount) {
            val tStart = tokenStarts[t]
            val tLen = tokenEnds[t] - tStart
            if (tLen > longest && tLen <= wordLen && asciiEqualsIgnoreCase(text, wordStart, query, tStart, tLen)) {
                longest = tLen
            }
        }
        if (longest > 0) {
            val list = matches ?: ArrayList<IntRange>(4).also { matches = it }
            list.add(wordStart..(wordStart + longest - 1))
        }
    }
    return matches ?: emptyList()
}

/**
 * Returns sorted, merged inclusive UTF-16 ranges in [text] matching the start of any word
 * against the diacritic-folded tokens of [query], matching SQLite FTS5 `unicode61` prefix semantics.
 */
internal fun findPrefixMatchRanges(text: String, query: String): List<IntRange> {
    if (text.isEmpty() || query.isEmpty()) return emptyList()
    if (isPureAscii(text) && isPureAscii(query)) {
        return findAsciiPrefixMatchRanges(text, query)
    }
    val tokens = extractSearchTokens(query)
    if (tokens.isEmpty()) return emptyList()

    val folded = StringBuilder(text.length)
    var origStart = IntArray(text.length + 8)
    var origEnd = IntArray(text.length + 8)
    var outLen = 0

    fun recordChar(ch: Char, startIdx: Int, endIdx: Int) {
        if (outLen >= origStart.size) {
            val nextSize = origStart.size * 2
            origStart = origStart.copyOf(nextSize)
            origEnd = origEnd.copyOf(nextSize)
        }
        folded.append(ch)
        origStart[outLen] = startIdx
        origEnd[outLen] = endIdx
        outLen++
    }

    var i = 0
    while (i < text.length) {
        val cp = text.codePointAt(i)
        val cpLen = Character.charCount(cp)
        var clusterEnd = i + cpLen
        // Include any trailing combining marks in the original UTF-16 span of this base character.
        while (clusterEnd < text.length) {
            val nextCp = text.codePointAt(clusterEnd)
            if (Character.getType(nextCp) != Character.NON_SPACING_MARK.toInt()) break
            clusterEnd += Character.charCount(nextCp)
        }
        if (cp < 0x80 && clusterEnd == i + 1) {
            val ch = cp.toChar()
            recordChar(if (ch in 'A'..'Z') (cp + 32).toChar() else ch, i, clusterEnd)
        } else {
            val decomp = Normalizer.normalize(text.substring(i, clusterEnd), Normalizer.Form.NFD)
            var j = 0
            while (j < decomp.length) {
                val dcp = decomp.codePointAt(j)
                val dLen = Character.charCount(dcp)
                if (Character.getType(dcp) != Character.NON_SPACING_MARK.toInt()) {
                    val lower = Character.toLowerCase(dcp)
                    for (c in Character.toChars(lower)) {
                        recordChar(c, i, clusterEnd)
                    }
                }
                j += dLen
            }
        }
        i = clusterEnd
    }

    val foldedStr = folded.toString()
    if (foldedStr.isEmpty()) return emptyList()

    val rawMatches = mutableListOf<IntRange>()
    for (pos in 0 until foldedStr.length) {
        if (!isSearchTokenChar(foldedStr[pos])) continue
        if (pos > 0 && isSearchTokenChar(foldedStr[pos - 1])) continue
        var longest = 0
        for (token in tokens) {
            if (token.length > longest && foldedStr.startsWith(token, pos)) {
                longest = token.length
            }
        }
        if (longest > 0) {
            val startIdx = origStart[pos]
            val endInclusive = origEnd[pos + longest - 1] - 1
            if (startIdx <= endInclusive) {
                rawMatches.add(startIdx..endInclusive)
            }
        }
    }
    if (rawMatches.size <= 1) return rawMatches

    rawMatches.sortBy { it.first }
    val merged = ArrayList<IntRange>(rawMatches.size)
    var current = rawMatches[0]
    for (idx in 1 until rawMatches.size) {
        val next = rawMatches[idx]
        if (next.first <= current.last + 1) {
            current = current.first..maxOf(current.last, next.last)
        } else {
            merged.add(current)
            current = next
        }
    }
    merged.add(current)
    return merged
}

/** Compact distance + 16-wind compass direction from a GPS fix to a search result place. */
internal fun formatPlaceDistanceBearing(from: GpsFix, to: Place): String {
    val meters = haversineMeters(from.latitude, from.longitude, to.latitude, to.longitude)
    val bearing = initialBearingDegrees(from.latitude, from.longitude, to.latitude, to.longitude)
    return "${formatCompactDistance(meters)} ${compassPoint(bearing)}"
}

/** Bounded LRU cache for offline SQLite place searches, avoiding redundant queries during type-ahead and backspacing. */
internal class SearchResultCache(private val maxEntries: Int = 32) {
    private data class Key(
        val packId: String,
        val normalizedQuery: String,
        val filterInBounds: Boolean,
    )

    private val entries = LinkedHashMap<Key, List<Place>>(maxEntries + 1, 0.75f, true)

    @Synchronized
    fun get(packId: String, query: String, filterInBounds: Boolean): List<Place>? {
        val normalized = normalizeSearchQuery(query).lowercase(Locale.ROOT)
        if (normalized.isEmpty()) return null
        return entries[Key(packId, normalized, filterInBounds)]
    }

    @Synchronized
    fun put(packId: String, query: String, filterInBounds: Boolean, results: List<Place>) {
        val normalized = normalizeSearchQuery(query).lowercase(Locale.ROOT)
        if (normalized.isEmpty()) return
        entries[Key(packId, normalized, filterInBounds)] = results
        while (entries.size > maxEntries) {
            val eldestKey = entries.entries.iterator().next().key
            entries.remove(eldestKey)
        }
    }

    @Synchronized
    fun clear() {
        entries.clear()
    }
}
