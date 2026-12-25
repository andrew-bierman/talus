package dev.talus.mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

private const val CHANNEL_ID = "track_recording"
private const val NOTIFICATION_ID = 1

/**
 * Keeps location access and the process alive while a track records with the screen off.
 * [TrackSession] owns the points; this service holds no state.
 */
class TrackRecordingService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val session = (application as TalusApplication).trackSession
        if (!session.recording.value.active) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        runCatching {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "Track recording", NotificationManager.IMPORTANCE_LOW),
            )
            val openApp = PendingIntent.getActivity(
                this,
                0,
                Intent(this, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE,
            )
            val notification = NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_recording)
                .setContentTitle("Recording track")
                .setContentText("Open Talus to stop and save the GPX.")
                .setContentIntent(openApp)
                .setOngoing(true)
                .build()
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION,
            )
        }.onFailure {
            session.onBackgroundBlocked()
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }
}
