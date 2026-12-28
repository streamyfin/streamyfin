package expo.modules.backgrounddownloader

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class DirectDownloadsTest {
  @get:Rule
  val folder = TemporaryFolder()

  private class Try(val request: TransferRequest, val progress: (Long, Long) -> Unit) : Transfer {
    var stopped = false
    lateinit var end: () -> TransferResult
    override fun run() = end()
    override fun stop() {
      stopped = true
    }
  }

  private class App : QueueListener {
    val events = mutableListOf<String>()
    override fun onStarted(taskId: Int, download: QueuedDownload) {
      events += "started $taskId"
    }
    override fun onProgress(taskId: Int, download: QueuedDownload, bytesWritten: Long, totalBytes: Long) {
      events += "progress $taskId $bytesWritten/$totalBytes"
    }
    override fun onCompleted(taskId: Int, download: QueuedDownload) {
      events += "completed $taskId"
    }
    override fun onRetrying(taskId: Int, download: QueuedDownload, failure: TransferFailure) {
      events += "retrying $taskId"
    }
    override fun onFailed(
      taskId: Int, download: QueuedDownload, failure: TransferFailure, keptBytes: Long, message: String
    ) {
      events += "failed $taskId ${failure.kind.code} $keptBytes $message"
    }
  }

  private val app = App()
  private val tries = mutableListOf<Try>()
  private val threads = mutableListOf<() -> Unit>()
  private val counts = mutableListOf<Int>()
  private var lastTaskId = 0
  private val direct = DirectDownloads(
    nextTaskId = { ++lastTaskId },
    execute = { threads += it },
    onCount = { counts += it },
    newTransfer = { request, progress -> Try(request, progress).also { tries += it } }
  )

  private val file get() = File(folder.root, "song.flac")
  private val part get() = File(folder.root, "song.flac.part")

  private fun start(owner: QueueListener = app) = direct.start(
    QueuedDownload(file.path, DownloadAccess("https://jellyfin.example/song", mapOf("X-Proxy" to "1"))),
    owner
  )

  private fun end(index: Int, result: TransferResult) {
    tries[index].end = { result }
    threads[index]()
  }

  @Test
  fun `a transfer starts at once and from its first byte`() {
    assertEquals(1, start())
    assertEquals(2, start())

    assertEquals(2, threads.size)
    assertFalse(tries[0].request.resume)
    assertEquals(mapOf("X-Proxy" to "1"), tries[0].request.headers)
    assertEquals(listOf(1, 2), counts)
  }

  @Test
  fun `a cache transfer neither requests nor keeps the service`() {
    direct.start(
      QueuedDownload(
        File(folder.root, "cached.flac").path,
        DownloadAccess("https://jellyfin.example/cache", emptyMap())
      ),
      app,
      keepsService = false
    )
    assertTrue(counts.isEmpty())
    start()
    end(1, TransferResult.Completed)

    assertEquals(listOf(1, 0), counts)
    assertEquals(1, direct.active().size)
    end(0, TransferResult.Completed)
    assertEquals(listOf(1, 0), counts)
  }

  @Test
  fun `the app hears of it from the first byte to the last`() {
    start()
    tries[0].progress(0, 10)
    tries[0].progress(10, 10)
    end(0, TransferResult.Completed)

    assertEquals(
      listOf("started 1", "progress 1 0/10", "progress 1 10/10", "completed 1"), app.events
    )
    assertEquals(0, counts.last())
    assertTrue(direct.active().isEmpty())
  }

  @Test
  fun `the first failure is final and leaves nothing behind`() {
    start()
    part.writeText("half")
    end(0, TransferResult.Failed(TransferFailure.CUT, 4, "reset"))

    assertEquals(listOf("failed 1 cut 0 reset"), app.events)
    assertFalse(part.exists())
    assertEquals(0, counts.last())
  }

  @Test
  fun `a transfer that crashes ends as a failure`() {
    start()
    tries[0].end = { throw IllegalStateException("secret") }
    threads[0]()

    assertEquals(listOf("failed 1 other 0 Download failed: IllegalStateException"), app.events)
    assertEquals(0, counts.last())
  }

  @Test
  fun `a cancelled transfer is gone at once and says nothing more`() {
    start()
    assertTrue(direct.cancel(1))
    assertTrue(tries[0].stopped)
    assertTrue(direct.active().isEmpty())
    assertEquals(0, counts.last())

    part.writeText("half")
    tries[0].progress(4, 10)
    end(0, TransferResult.Stopped(4))

    assertTrue(app.events.isEmpty())
    assertFalse(part.exists())
    assertFalse(direct.cancel(1))
  }

  @Test
  fun `a file that was whole before the cancel reached it is removed`() {
    start()
    direct.cancel(1)
    file.writeText("whole")
    end(0, TransferResult.Completed)

    assertFalse(file.exists())
    assertTrue(app.events.isEmpty())
  }

  @Test
  fun `the end of a cancelled transfer leaves alone the one that took its place`() {
    start()
    direct.cancel(1)
    start()
    part.writeText("of the second")
    end(0, TransferResult.Stopped(0))

    assertTrue(part.exists())
  }

  @Test
  fun `nor does it touch the file of one that is already done`() {
    start()
    direct.cancel(1)
    start()
    file.writeText("of the second")
    end(1, TransferResult.Completed)
    end(0, TransferResult.Completed)

    assertTrue(file.exists())
    assertEquals(listOf("completed 2"), app.events)
  }

  // The JS can be loaded again before the module of the old one is gone.
  @Test
  fun `an app that goes only stops what it started`() {
    val next = App()
    start()
    start(next)
    direct.stopAll(app)

    assertTrue(tries[0].stopped)
    assertFalse(tries[1].stopped)
    assertEquals(1, counts.last())
  }

  @Test
  fun `cancelling all of them stops each one`() {
    start()
    start(App())
    direct.stopAll()

    assertTrue(tries.all { it.stopped })
    assertEquals(0, counts.last())
  }

  @Test
  fun `each one shows as running`() {
    start()
    assertEquals(
      listOf(ActiveDownload(1, "https://jellyfin.example/song", null, file.path, "running")),
      direct.active()
    )
  }
}
