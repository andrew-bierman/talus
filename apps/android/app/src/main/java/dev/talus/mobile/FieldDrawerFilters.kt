package dev.talus.mobile

import java.text.Normalizer
import java.util.EnumMap
import java.util.Locale

/**
 * Pure, locale-independent filtering and category counting helpers for the offline field drawer.
 * Matching is case-insensitive and diacritic-insensitive, with a zero-Normalizer fast path for ASCII.
 */
internal fun normalizeDrawerFilterText(raw: String): String {
    if (raw.isEmpty()) return ""
    var allAscii = true
    var needsLower = false
    for (i in 0 until raw.length) {
        val ch = raw[i]
        if (ch.code >= 0x80) {
            allAscii = false
            break
        }
        if (ch in 'A'..'Z') {
            needsLower = true
        }
    }
    if (allAscii) {
        if (!needsLower) return raw
        val sb = StringBuilder(raw.length)
        for (i in 0 until raw.length) {
            val ch = raw[i]
            sb.append(if (ch in 'A'..'Z') (ch.code + 32).toChar() else ch)
        }
        return sb.toString()
    }
    val decomposed = Normalizer.normalize(raw, Normalizer.Form.NFD)
    val sb = StringBuilder(decomposed.length)
    for (i in 0 until decomposed.length) {
        val ch = decomposed[i]
        if (Character.getType(ch) != Character.NON_SPACING_MARK.toInt()) {
            sb.append(ch)
        }
    }
    return sb.toString().lowercase(Locale.ROOT)
}

private fun splitFilterTokens(normalizedQuery: String): List<String> {
    if (normalizedQuery.isEmpty()) return emptyList()
    val tokens = mutableListOf<String>()
    var i = 0
    val len = normalizedQuery.length
    while (i < len) {
        while (i < len && normalizedQuery[i].isWhitespace()) i++
        val start = i
        while (i < len && !normalizedQuery[i].isWhitespace()) i++
        if (i > start) {
            tokens.add(normalizedQuery.substring(start, i))
        }
    }
    return tokens
}

internal fun filterWaypoints(
    waypoints: List<Waypoint>,
    query: String,
    category: WaypointCategory?,
): List<Waypoint> {
    val trimmed = query.trim()
    if (trimmed.isEmpty() && category == null) return waypoints
    val tokens = splitFilterTokens(normalizeDrawerFilterText(trimmed))
    if (tokens.isEmpty() && category == null) return waypoints

    return waypoints.filter { wp ->
        if (category != null && wp.category != category) return@filter false
        if (tokens.isEmpty()) return@filter true
        val normName = normalizeDrawerFilterText(wp.name)
        val normNote = if (wp.note.isNotEmpty()) normalizeDrawerFilterText(wp.note) else ""
        val normCategory = normalizeDrawerFilterText(wp.category.label)
        tokens.all { token ->
            normName.contains(token) || normNote.contains(token) || normCategory.contains(token)
        }
    }
}

internal fun countWaypointsByCategory(waypoints: List<Waypoint>): Map<WaypointCategory, Int> {
    val counts = EnumMap<WaypointCategory, Int>(WaypointCategory::class.java)
    for (wp in waypoints) {
        counts[wp.category] = (counts[wp.category] ?: 0) + 1
    }
    return counts
}

internal fun filterSavedTracks(
    tracks: List<SavedTrack>,
    query: String,
): List<SavedTrack> {
    val trimmed = query.trim()
    if (trimmed.isEmpty()) return tracks
    val tokens = splitFilterTokens(normalizeDrawerFilterText(trimmed))
    if (tokens.isEmpty()) return tracks

    return tracks.filter { track ->
        val normName = normalizeDrawerFilterText(track.name)
        tokens.all { token -> normName.contains(token) }
    }
}
