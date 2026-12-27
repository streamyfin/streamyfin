package expo.modules.backgrounddownloader

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Locale

class NotificationContentTest {
  private val details = DownloadDetails(
    title = "Le Voyage",
    labels = mapOf("downloading" to "Téléchargement", "queued" to "En attente")
  )

  private fun content(
    details: DownloadDetails = this.details,
    state: QueueState = QueueState.RUNNING,
    bytes: Long = 0,
    total: Long = -1,
    locale: Locale = Locale.ENGLISH
  ) = NotificationContent.of(QueueStatus.Shown(details, state, bytes, total), "Streamyfin", locale)

  @Test
  fun `a running download shows its title and how far it is`() {
    assertEquals(
      NotificationContent("Le Voyage", "Téléchargement · 42%", 42),
      content(bytes = 42, total = 100)
    )
  }

  // 99.6 % is not done.
  @Test
  fun `the percentage is never rounded up`() {
    assertEquals(99, content(bytes = 996, total = 1000).percent)
    assertEquals("Téléchargement · 99%", content(bytes = 996, total = 1000).text)
  }

  @Test
  fun `the percentage is written as in the language of the device`() {
    val text = content(bytes = 42, total = 100, locale = Locale.GERMANY).text
    assertEquals("Téléchargement · 42\u00a0%", text)
  }

  @Test
  fun `a conversion counts on its estimate, which it may outgrow`() {
    val estimated = details.copy(estimatedTotalBytes = 100)
    assertEquals(42, content(estimated, bytes = 42).percent)
    assertEquals(99, content(estimated, bytes = 130).percent)
  }

  @Test
  fun `the size from the server wins over the estimate`() {
    assertEquals(50, content(details.copy(estimatedTotalBytes = 100), bytes = 100, total = 200).percent)
  }

  @Test
  fun `without any size there is no percentage`() {
    assertEquals(NotificationContent("Le Voyage", "Téléchargement", null), content(bytes = 42))
  }

  @Test
  fun `a download that waits says so`() {
    for (state in listOf(QueueState.QUEUED, QueueState.WAITING_SERVER, QueueState.WAITING_SPACE)) {
      assertEquals("En attente · 42%", content(state = state, bytes = 42, total = 100).text)
    }
  }

  @Test
  fun `what the app did not say is left out`() {
    val nothing = DownloadDetails(title = "")
    assertEquals(NotificationContent("Streamyfin", null, null), content(nothing))
    assertEquals(NotificationContent("Streamyfin", "42%", 42), content(nothing, bytes = 42, total = 100))
  }

  @Test
  fun `a download outside of the queue only has the name of the app`() {
    assertEquals(
      NotificationContent("Streamyfin", null, null),
      NotificationContent.of(null, "Streamyfin", Locale.ENGLISH)
    )
  }
}
