package expo.modules.backgrounddownloader

import org.junit.Assert.assertEquals
import org.junit.Test

private const val URL = "https://jellyfin.example/Items/1/Download"

class DownloadEventsTest {
  private val download = QueuedDownload(
    destinationPath = "/data/film.mkv",
    access = DownloadAccess(URL, emptyMap()),
    details = DownloadDetails(itemId = "film")
  )

  @Test
  fun `progress is a part of the total`() {
    assertEquals(
      mapOf(
        "taskId" to 3, "bytesWritten" to 25L, "totalBytes" to 100L, "progress" to 0.25,
        "itemId" to "film"
      ),
      DownloadEvents.progress(3, download, 25, 100)
    )
  }

  @Test
  fun `progress is 0 when the server does not say the total`() {
    assertEquals(0.0, DownloadEvents.progress(3, download, 25, -1)["progress"])
  }

  @Test
  fun `a finished download says where its file is`() {
    assertEquals(
      mapOf("taskId" to 3, "filePath" to "/data/film.mkv", "url" to URL, "itemId" to "film"),
      DownloadEvents.completed(3, download)
    )
  }

  @Test
  fun `an item that the app did not name is left out`() {
    val unnamed = download.copy(details = DownloadDetails())
    assertEquals(mapOf("taskId" to 3, "url" to URL), DownloadEvents.started(3, unnamed))
  }

  @Test
  fun `a retry says when, and only then`() {
    val waiting = download.copy(keptBytes = 12, retryAt = 5_000)
    assertEquals(
      mapOf(
        "taskId" to 3, "failure" to mapOf("kind" to "cut"), "keptBytes" to 12L,
        "retryAt" to 5_000L, "itemId" to "film"
      ),
      DownloadEvents.retrying(3, waiting, TransferFailure.CUT)
    )
    assertEquals(
      setOf("taskId", "failure", "keptBytes", "itemId"),
      DownloadEvents.retrying(3, waiting.copy(retryAt = null), TransferFailure.CUT).keys
    )
  }

  @Test
  fun `a failure carries its status and its sentence`() {
    val refused = TransferFailure(TransferFailure.Kind.HTTP, 403)
    assertEquals(
      mapOf(
        "taskId" to 3, "error" to "HTTP error: 403", "keptBytes" to 0L,
        "failure" to mapOf("kind" to "http", "status" to 403), "itemId" to "film"
      ),
      DownloadEvents.failed(3, download, refused, 0, "HTTP error: 403")
    )
  }

  @Test
  fun `a failure kept for later has the same shape`() {
    val failed = FailedTransfer("/data/film.mkv", null, TransferFailure.NO_SPACE, 12, 5_000)
    assertEquals(
      mapOf(
        "destinationPath" to "/data/film.mkv", "failure" to mapOf("kind" to "no_space"),
        "keptBytes" to 12L, "failedAt" to 5_000L
      ),
      DownloadEvents.kept(failed)
    )
  }
}
