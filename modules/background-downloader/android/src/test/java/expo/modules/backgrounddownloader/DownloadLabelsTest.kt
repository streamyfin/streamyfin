package expo.modules.backgrounddownloader

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DownloadLabelsTest {
  @Test
  fun `keeps the last texts JS sent, also after a download without any`() {
    DownloadLabels.remember(mapOf("labels" to mapOf("downloading" to "Téléchargement")))
    DownloadLabels.remember(mapOf("itemId" to "1"))
    DownloadLabels.remember(null)
    assertEquals("Téléchargement", DownloadLabels.of("downloading"))

    DownloadLabels.remember(mapOf("labels" to mapOf("downloading" to "Herunterladen")))
    assertEquals("Herunterladen", DownloadLabels.of("downloading"))
  }

  @Test
  fun `has nothing for an empty text or a state that was not sent`() {
    DownloadLabels.remember(mapOf("labels" to mapOf("queued" to "", "downloading" to 3)))
    assertNull(DownloadLabels.of("queued"))
    assertNull(DownloadLabels.of("downloading"))
  }
}
