package dev.talus.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class ReleaseProofLogTest {
    @Test
    fun releaseBuildDoesNotLogSearchText() {
        assertFalse(BuildConfig.DEBUG)
        val message = searchProofMessage(
            debugBuild = BuildConfig.DEBUG,
            proofRequested = false,
            query = "Leadville",
            packId = "pack",
            hitCount = 7,
            names = listOf("Leadville"),
        )
        assertNull(message)
    }

    @Test
    fun releaseBuildLogsSearchTextWhenTheProofExtraIsSet() {
        assertFalse(BuildConfig.DEBUG)
        val message = searchProofMessage(
            debugBuild = BuildConfig.DEBUG,
            proofRequested = true,
            query = "Leadville",
            packId = "pack",
            hitCount = 7,
            names = listOf("Leadville"),
        )
        assertEquals("search query=\"Leadville\" pack=pack hits=7 names=Leadville", message)
    }
}
