package dev.talus.mobile

import org.json.JSONObject
import java.net.URI

private val bareHostPattern = Regex("""^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:\d{1,5})?(/\S*)?$""")
private val urlInTextPattern = Regex("""(?i)\b(?:https?|talus|talus\+https)://[^\s"'<>]+""")
private val JSON_RIG_KEYS = arrayOf("manifest", "manifestUrl", "url", "rig")
private const val MAX_RIG_LINK_CHARS = 2_048

/**
 * Normalizes whatever a QR code, clipboard, or deep link hands us into an HTTP(S) Talus rig or
 * trip-pack manifest address that [TalusApiClient] can use.
 *
 * Accepted forms:
 * - `http(s)://host[:port][/trip-pack/manifest.json]` (what the Talus web QR modal encodes)
 * - `talus://host[:port][/path]` (plain HTTP) and `talus+https://host[:port][/path]`
 * - bare `host:port`, IPv4, or `name.local[:port]` (assumes plain HTTP on the local network)
 * - JSON such as `{"manifest":"..."}`, `{"manifestUrl":"..."}`, `{"url":"..."}`, or `{"rig":"..."}`
 * - free text containing one of the URL forms above
 */
internal fun parseRigLink(raw: String): String {
    val text = raw.trim()
    require(text.isNotEmpty()) { "Paste or scan a Talus rig address." }
    require(text.length <= MAX_RIG_LINK_CHARS) { "That link is too long to be a Talus rig address." }

    val candidate = when {
        text.startsWith("{") -> jsonCandidate(text)
        else -> urlInTextPattern.find(text)?.value ?: firstNonBlankLine(text)
    }.trimEnd('.', ',', ')', ']')
        .let { if ('[' in it && ']' !in it) "$it]" else it } // keep the bracket of a bare IPv6 host

    val normalized = when {
        candidate.startsWith("talus+https://", ignoreCase = true) ->
            "https://" + candidate.substring("talus+https://".length)
        candidate.startsWith("talus://", ignoreCase = true) ->
            "http://" + candidate.substring("talus://".length)
        candidate.contains("://") -> candidate
        bareHostPattern.matches(candidate) -> "http://$candidate"
        else -> throw IllegalArgumentException("That doesn't look like a Talus rig address.")
    }

    val uri = try {
        URI(normalized)
    } catch (error: Exception) {
        throw IllegalArgumentException("That doesn't look like a Talus rig address.", error)
    }
    val scheme = uri.scheme?.lowercase()
    require(scheme == "http" || scheme == "https") { "Talus rigs are reached over HTTP or HTTPS." }
    val port = uri.port
    require(port == -1 || port in 1..65535) { "That rig address has an invalid port." }
    // QR alphanumeric mode and auto-capitalizing keyboards produce HTTP:// and Http://.
    TalusApiClient.validateHttpUri(uri)
    return scheme + normalized.substring(scheme.length)
}

private fun firstNonBlankLine(text: String): String {
    if ('\n' !in text && '\r' !in text) return text
    return text.lineSequence().first { it.isNotBlank() }.trim()
}

private fun jsonCandidate(text: String): String {
    val document = try {
        JSONObject(text)
    } catch (error: Exception) {
        throw IllegalArgumentException("That QR payload isn't valid JSON.", error)
    }
    for (key in JSON_RIG_KEYS) {
        val value = document.optString(key, "").trim()
        if (value.isNotEmpty()) return value
    }
    throw IllegalArgumentException("That QR payload has no Talus rig address.")
}
