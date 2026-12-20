package dev.talus.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DebugProofLogTest {
    @Test
    fun debugBuildLogsTheSearchLineTheProofReads() {
        assertTrue(BuildConfig.DEBUG)
        val message = searchProofMessage(
            debugBuild = BuildConfig.DEBUG,
            proofRequested = false,
            query = "Leadville",
            packId = "pack",
            hitCount = 7,
            names = listOf("Leadville", "Leadville Junction"),
        )
        assertEquals(
            "search query=\"Leadville\" pack=pack hits=7 names=Leadville|Leadville Junction",
            message,
        )
    }
}
