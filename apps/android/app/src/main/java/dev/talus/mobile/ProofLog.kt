package dev.talus.mobile

import android.util.Log

internal const val PROOF_TAG = "TalusProof"
internal const val PROOF_EXTRA = "talus_proof"

internal object ProofSession {
    @Volatile
    var requested: Boolean = false
}

internal fun proofLoggingEnabled(debugBuild: Boolean, proofRequested: Boolean): Boolean =
    debugBuild || proofRequested

internal fun searchProofMessage(
    debugBuild: Boolean,
    proofRequested: Boolean,
    query: String,
    packId: String,
    hitCount: Int,
    names: List<String>,
): String? {
    if (!proofLoggingEnabled(debugBuild, proofRequested)) return null
    val shown = names.take(5).joinToString("|")
    return "search query=\"$query\" pack=$packId hits=$hitCount names=$shown"
}

internal fun proofLogI(line: String) {
    if (!proofLoggingEnabled(BuildConfig.DEBUG, ProofSession.requested)) return
    Log.i(PROOF_TAG, line)
}

internal fun proofLogW(line: String) {
    if (!proofLoggingEnabled(BuildConfig.DEBUG, ProofSession.requested)) return
    Log.w(PROOF_TAG, line)
}
