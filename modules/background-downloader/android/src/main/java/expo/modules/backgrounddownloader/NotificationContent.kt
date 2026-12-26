package expo.modules.backgrounddownloader

import java.text.NumberFormat
import java.util.Locale

/** What the notification says. Compared before each update, so that only a change is shown. */
internal data class NotificationContent(
  val title: String,
  val text: String?,
  /** Null when nothing tells the size of the file. */
  val percent: Int?,
  /** The bar runs from side to side. Only while bytes come in: a wait has to look like one. */
  val isBarMoving: Boolean,
  /** The name of the channel in the settings of Android, null while the app has not said it. */
  val channel: String? = null,
  /** Folded, a notification with a bar has no room for the text, which says what a wait is for. */
  val hasBar: Boolean = true
) {
  companion object {
    /** @param shown null when only transfers outside of the queue run. */
    fun of(shown: QueueStatus.Shown?, appName: String, locale: Locale): NotificationContent {
      if (shown == null) return NotificationContent(appName, null, null, isBarMoving = true)
      val percent = percentOf(shown)
      val labels = shown.details.labels
      val label = when (shown.state) {
        QueueState.RUNNING -> labels["downloading"]
        QueueState.QUEUED -> labels["queued"]
        QueueState.WAITING_SERVER -> labels["waiting_server"]
        QueueState.WAITING_SPACE -> labels["no_space"]
      }
      val text = listOfNotNull(
        label?.ifEmpty { null },
        percent?.let { NumberFormat.getPercentInstance(locale).format(it / 100.0) }
      )
      return NotificationContent(
        title = shown.details.title?.ifEmpty { null } ?: appName,
        text = text.joinToString(" · ").ifEmpty { null },
        percent = percent,
        isBarMoving = percent == null && shown.state == QueueState.RUNNING,
        channel = labels["channel"]?.ifEmpty { null },
        hasBar = shown.state != QueueState.WAITING_SERVER && shown.state != QueueState.WAITING_SPACE
      )
    }

    private fun percentOf(shown: QueueStatus.Shown): Int? {
      val estimate = shown.details.estimatedTotalBytes
      return when {
        shown.totalBytes > 0 -> (shown.bytesWritten * 100 / shown.totalBytes).toInt().coerceIn(0, 100)
        // An estimate can fall short: only the end of the transfer says 100 %.
        estimate > 0 -> (shown.bytesWritten * 100 / estimate).toInt().coerceIn(0, 99)
        else -> null
      }
    }
  }
}
