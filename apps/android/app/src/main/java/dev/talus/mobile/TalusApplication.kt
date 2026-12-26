package dev.talus.mobile

import android.app.Application
import android.os.SystemClock
import java.io.File

class TalusApplication : Application() {
    /** Lives as long as the process, so a recording outlasts the activity that started it. */
    internal val trackSession: TrackSession by lazy {
        TrackSession(this, TrackRecorder(File(filesDir, "tracks"), SystemClock::elapsedRealtime))
    }
}
