package expo.modules.backgrounddownloader

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Locale

class NotificationContentTest {
  private val details = DownloadDetails(
    title = "Le Voyage",
    labels = mapOf(
      "downloading" to "Téléchargement",
      "queued" to "En file",
      "waiting_server" to "En attente du serveur",
      "no_space" to "Plus de place",
      "channel" to "Téléchargements"
    )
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
      NotificationContent("Le Voyage", "Téléchargement · 42%", 42, false, "Téléchargements"),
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
    assertEquals(
      NotificationContent("Le Voyage", "Téléchargement", null, true, "Téléchargements"),
      content(bytes = 42)
    )
  }

  @Test
  fun `a download that waits says what for, and keeps how far it is`() {
    val said = mapOf(
      QueueState.QUEUED to "En file · 42%",
      QueueState.WAITING_SERVER to "En attente du serveur · 42%",
      QueueState.WAITING_SPACE to "Plus de place · 42%"
    )
    for ((state, text) in said) {
      val content = content(state = state, bytes = 42, total = 100)
      assertEquals(text, content.text)
      assertEquals(42, content.percent)
    }
  }

  // A bar without a size runs from side to side, as if the bytes came in.
  @Test
  fun `the bar only moves by itself for a running download of unknown size`() {
    assertEquals(true, content(bytes = 42).isBarMoving)
    assertEquals(false, content(bytes = 42, total = 100).isBarMoving)
    for (state in QueueState.entries - QueueState.RUNNING) {
      assertEquals(state.name, false, content(state = state, bytes = 42).isBarMoving)
    }
  }

  // Folded, a notification with a bar shows its title and no text: the wait would go unsaid.
  @Test
  fun `a wait for the server or for room has no bar, a running download has one`() {
    for (state in listOf(QueueState.WAITING_SERVER, QueueState.WAITING_SPACE)) {
      assertEquals(state.name, false, content(state = state, bytes = 42, total = 100).hasBar)
    }
    assertEquals(true, content(bytes = 42, total = 100).hasBar)
  }

  @Test
  fun `the channel is named as the app says`() {
    assertEquals("Téléchargements", content().channel)
    assertEquals(null, content(details.copy(labels = emptyMap())).channel)
    assertEquals(null, content(details.copy(labels = mapOf("channel" to ""))).channel)
  }

  @Test
  fun `what the app did not say is left out`() {
    val nothing = DownloadDetails(title = "")
    assertEquals(NotificationContent("Streamyfin", null, null, true), content(nothing))
    assertEquals(NotificationContent("Streamyfin", "42%", 42, false), content(nothing, bytes = 42, total = 100))
  }

  @Test
  fun `a download outside of the queue only has the name of the app`() {
    assertEquals(
      NotificationContent("Streamyfin", null, null, true),
      NotificationContent.of(null, "Streamyfin", Locale.ENGLISH)
    )
  }
}
