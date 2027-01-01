package expo.modules.backgrounddownloader

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationCompat
import java.util.Locale

/** The notification of the downloads, whichever of the service and the job shows it. */
internal class DownloadNotification(private val context: Context) {
  private val manager = context.getSystemService(NotificationManager::class.java)
  private val appName = context.applicationInfo.loadLabel(context.packageManager).toString()

  /** Written by the keeper on any thread, read as the service or the job starts on the main one. */
  private var content = NotificationContent.of(null, appName, Locale.getDefault())

  init {
    // One that is there has the name the app gave it, in the user's language.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
      manager.getNotificationChannel(CHANNEL_ID) == null
    ) {
      createChannel("Downloads")
    }
  }

  /** As it was last, or without any title before the queue is read. */
  @Synchronized
  fun current(): Notification = build(content)

  /** @return null when that changes nothing to see. */
  @Synchronized
  fun update(shown: QueueStatus.Shown?): Notification? {
    val next = NotificationContent.of(shown, appName, Locale.getDefault())
    if (next == content) return null
    if (next.channel != null && next.channel != content.channel) createChannel(next.channel)
    content = next
    return build(next)
  }

  /** For a channel that is there, Android takes the name and leaves what the user has set. */
  private fun createChannel(name: String) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val channel = NotificationChannel(
      CHANNEL_ID, name, NotificationManager.IMPORTANCE_LOW
    ).apply {
      description = "Video download progress"
      setShowBadge(false)
    }
    manager.createNotificationChannel(channel)
  }

  private fun build(content: NotificationContent): Notification =
    NotificationCompat.Builder(context, CHANNEL_ID)
      .setContentTitle(content.title)
      .setContentText(content.text)
      .apply { if (content.hasBar) setProgress(100, content.percent ?: 0, content.isBarMoving) }
      .setSmallIcon(android.R.drawable.stat_sys_download)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      // Android 12 and later show the one of a dataSync service up to 10 seconds late.
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()

  companion object {
    const val ID = 1001
    private const val CHANNEL_ID = "download_channel"
  }
}
