package dev.talus.mobile

import java.io.File
import java.security.MessageDigest

internal val TEST_MAP = ByteArray(200_000) { (it % 251).toByte() }
internal val TEST_SEARCH = "search index".encodeToByteArray()

internal fun sha256(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

internal fun testManifest(title: String): ByteArray = """
    {
      "version": 1,
      "map": {
        "title": "$title",
        "bytes": ${TEST_MAP.size},
        "sha256": "${sha256(TEST_MAP)}",
        "bounds": [-106.55, 39.13, -106.14, 39.40],
        "attribution": "© OpenStreetMap contributors",
        "license": "ODbL-1.0",
        "source": "https://example.com/map"
      },
      "places": {
        "count": 3,
        "source": "https://example.com/places",
        "license": "ODbL-1.0",
        "attribution": "© OpenStreetMap contributors"
      },
      "files": [
        {"name": "$MAP_FILE", "bytes": ${TEST_MAP.size}, "sha256": "${sha256(TEST_MAP)}"},
        {"name": "$SEARCH_FILE", "bytes": ${TEST_SEARCH.size}, "sha256": "${sha256(TEST_SEARCH)}"}
      ]
    }
""".trimIndent().encodeToByteArray()

internal fun testPack(id: String, title: String) = InstalledPack(
    directory = File(id),
    manifest = TripManifest.decode(testManifest(title)),
    id = id,
    diskBytes = 200_012L,
)

/** Writes a pack the way a finished download leaves it, and returns its id. */
internal fun installTestPack(filesDir: File, title: String, active: Boolean = true): String {
    val manifest = testManifest(title)
    val id = sha256(manifest)
    val packs = File(filesDir, "packs")
    val directory = File(packs, id).apply { mkdirs() }
    File(directory, MANIFEST_FILE).writeBytes(manifest)
    File(directory, MAP_FILE).writeBytes(TEST_MAP)
    File(directory, SEARCH_FILE).writeBytes(TEST_SEARCH)
    if (active) File(packs, "active").writeText(id)
    return id
}
