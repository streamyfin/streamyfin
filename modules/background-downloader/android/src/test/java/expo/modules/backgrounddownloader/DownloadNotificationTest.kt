package expo.modules.backgrounddownloader

import android.app.NotificationChannel
import android.app.NotificationManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DownloadNotificationTest {
  private val app = RuntimeEnvironment.getApplication()
  private val manager = app.getSystemService(NotificationManager::class.java)

  // JS names it in the app's language. Created again here at each start of the service, it went
  // back to English in the settings of the system.
  @Test
  fun `a channel that already has a name keeps it`() {
    manager.createNotificationChannel(
      NotificationChannel(CHANNEL, "Téléchargements", NotificationManager.IMPORTANCE_LOW).apply {
        description = "Progression des téléchargements"
      }
    )

    DownloadNotification(app)

    val channel = manager.getNotificationChannel(CHANNEL)
    assertEquals("Téléchargements", channel.name.toString())
    assertEquals("Progression des téléchargements", channel.description)
  }

  // Android refuses a foreground service whose notification has no channel.
  @Test
  fun `a missing channel is created, quiet, for the notification to use`() {
    assertNull(manager.getNotificationChannel(CHANNEL))

    val notification = DownloadNotification(app).current()

    assertEquals(CHANNEL, notification.channelId)
    val channel = manager.getNotificationChannel(CHANNEL)
    assertEquals("Downloads", channel.name.toString())
    assertEquals(NotificationManager.IMPORTANCE_LOW, channel.importance)
  }

  private companion object {
    // As JS spells it, NATIVE_NOTIFICATION_CHANNELS in constants/Notifications.ts.
    const val CHANNEL = "download_channel"
  }
}
