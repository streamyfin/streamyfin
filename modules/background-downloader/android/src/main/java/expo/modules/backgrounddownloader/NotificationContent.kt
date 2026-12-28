package expo.modules.backgrounddownloader

import java.text.NumberFormat
import java.util.Locale

/** What the notification says. Compared before each update, so that only a change is shown. */
internal data class NotificationContent(
  val title: String,
  val text: String?,
  /** Null when nothing tells the size of the file. */
  val percent: Int?
) {
  companion object {
    /** @param shown null when only transfers outside of the queue run. */
    fun of(shown: QueueStatus.Shown?, appName: String, locale: Locale): NotificationContent {
      if (shown == null) return NotificationContent(appName, null, null)
      val percent = percentOf(shown)
      val label = shown.details.labels[
        if (shown.state == QueueState.RUNNING) "downloading" else "queued"
      ]
      val text = listOfNotNull(
        label?.ifEmpty { null },
        percent?.let { NumberFormat.getPercentInstance(locale).format(it / 100.0) }
      )
      return NotificationContent(
        title = shown.details.title?.ifEmpty { null } ?: appName,
        text = text.joinToString(" · ").ifEmpty { null },
        percent = percent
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
