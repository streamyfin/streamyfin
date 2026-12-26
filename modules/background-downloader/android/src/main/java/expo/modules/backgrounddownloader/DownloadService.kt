package expo.modules.backgrounddownloader

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import java.util.Locale

/** Keeps the process alive for the downloads, and shows them. What runs is up to DownloadRuntime. */
class DownloadService : Service() {
  private val runtime by lazy { DownloadRuntime.of(this) }
  private val appName by lazy { applicationInfo.loadLabel(packageManager).toString() }
  private val foreground = ForegroundPromotion(
    promote = ::startForegroundSafely,
    demote = { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) }
  )
  private var wakeLock: PowerManager.WakeLock? = null

  /** Written by the keeper on any thread, read by onStartCommand() on the main one. */
  @Volatile
  private var content: NotificationContent? = null

  private val kept = object : ServiceKeeper.Service {
    override fun show(need: ServiceNeed) {
      keepAwake(need.needsAwake)
      val next = NotificationContent.of(need.shown, appName, Locale.getDefault())
      if (next == content) return
      content = next
      getSystemService(NotificationManager::class.java)
        .notify(NOTIFICATION_ID, createNotification(next))
    }

    override fun stop() {
      keepAwake(false)
      foreground.leave()
      stopSelf()
    }
  }

  override fun onCreate() {
    super.onCreate()
    createNotificationChannel()
    wakeLock = getSystemService(PowerManager::class.java)
      ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG)
      ?.apply { setReferenceCounted(false) }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // Nothing may come before this, see ForegroundPromotion. Where the promotion is not
    // allowed (a dataSync service started from BOOT_COMPLETED on Android 15+)
    // startForeground() throws, and the system counts the start as answered before it does.
    val promoted = foreground.onStartCommand()
    runtime.onServiceStarted(kept, promoted)
    // Killed for its memory, the process comes back and goes on with the queue on disk.
    return START_STICKY
  }

  override fun onDestroy() {
    runtime.onServiceDestroyed(kept)
    keepAwake(false)
    super.onDestroy()
  }

  /** @return false when the system refused */
  private fun startForegroundSafely(): Boolean = try {
    val notification = createNotification(
      content ?: NotificationContent.of(null, appName, Locale.getDefault())
    )
    if (Build.VERSION.SDK_INT >= 34) {
      ServiceCompat.startForeground(
        this, NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
      )
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
    true
  } catch (e: Exception) {
    Log.e(TAG, "Failed to start foreground service", e)
    false
  }

  private fun createNotificationChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val channel = NotificationChannel(
      CHANNEL_ID, "Downloads", NotificationManager.IMPORTANCE_LOW
    ).apply {
      description = "Video download progress"
      setShowBadge(false)
    }
    getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
  }

  private fun createNotification(content: NotificationContent): Notification =
    NotificationCompat.Builder(this, CHANNEL_ID)
      .setContentTitle(content.title)
      .setContentText(content.text)
      .setProgress(100, content.percent ?: 0, content.percent == null)
      .setSmallIcon(android.R.drawable.stat_sys_download)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .build()

  /** No timeout: a transfer can run for hours, and the keeper says when it is over. */
  @Synchronized
  private fun keepAwake(needed: Boolean) {
    val lock = wakeLock ?: return
    if (needed == lock.isHeld) return
    if (needed) lock.acquire() else lock.release()
  }

  private companion object {
    const val TAG = "DownloadService"
    const val NOTIFICATION_ID = 1001
    const val CHANNEL_ID = "download_channel"
    const val WAKE_LOCK_TAG = "Streamyfin::DownloadWakeLock"
  }
}
