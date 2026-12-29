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
  private val appName = context.applicationInfo.loadLabel(context.packageManager).toString()

  /** Written by the keeper on any thread, read as the service or the job starts on the main one. */
  private var content = NotificationContent.of(null, appName, Locale.getDefault())

  init {
    createChannel()
  }

  /** As it was last, or without any title before the queue is read. */
  @Synchronized
  fun current(): Notification = build(content)

  /** @return null when that changes nothing to see. */
  @Synchronized
  fun update(shown: QueueStatus.Shown?): Notification? {
    val next = NotificationContent.of(shown, appName, Locale.getDefault())
    if (next == content) return null
    content = next
    return build(next)
  }

  private fun createChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val notificationManager = context.getSystemService(NotificationManager::class.java)
    // JS names the channel in the app's language (utils/notificationChannels.ts): these texts
    // would take its place.
    if (notificationManager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(
      CHANNEL_ID, "Downloads", NotificationManager.IMPORTANCE_LOW
    ).apply {
      description = "Video download progress"
      setShowBadge(false)
    }
    notificationManager.createNotificationChannel(channel)
  }

  private fun build(content: NotificationContent): Notification =
    NotificationCompat.Builder(context, CHANNEL_ID)
      .setContentTitle(content.title)
      .setContentText(content.text)
      .setProgress(100, content.percent ?: 0, content.percent == null)
      .setSmallIcon(android.R.drawable.stat_sys_download)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .build()

  companion object {
    const val ID = 1001
    private const val CHANNEL_ID = "download_channel"
  }
}
