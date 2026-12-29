package expo.modules.backgrounddownloader

import expo.modules.backgrounddownloader.TransferFailure.Companion.CUT
import expo.modules.backgrounddownloader.TransferFailure.Companion.FILE_CHANGED
import expo.modules.backgrounddownloader.TransferFailure.Companion.NO_SPACE
import expo.modules.backgrounddownloader.TransferFailure.Companion.OTHER
import expo.modules.backgrounddownloader.TransferFailure.Companion.UNREACHABLE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** Runs when the test says so, and ends the way it says. */
private class FakeTransfer(val request: TransferRequest, val progress: (Long, Long) -> Unit) :
  Transfer {
  var stopped = false
  var result: TransferResult? = null
  var crash: RuntimeException? = null
  var beforeReturn: () -> Unit = {}

  override fun run(): TransferResult {
    beforeReturn()
    crash?.let { throw it }
    return result!!
  }

  override fun stop() {
    stopped = true
  }
}

private class FakeHost : QueueHost {
  var time = 1_000_000L
  var free = Long.MAX_VALUE
  var allows = true
  var permission = QueuePermission()
    private set

  /** The real one, for the tests of both together. It then answers in place of [allows]. */
  var keeper: ServiceKeeper? = null
  var wake: Long? = null
  var status = QueueStatus()
  val log = mutableListOf<String>()
  var pending: (() -> Unit)? = null
  private var lastTaskId = 0

  override fun now() = time
  override fun execute(transfer: () -> Unit) {
    check(pending == null) { "Two transfers at once" }
    log += "execute"
    pending = transfer
  }
  override fun wakeAt(instant: Long?) {
    wake = instant
  }
  override fun freeBytes(path: String) = free
  override fun nextTaskId() = ++lastTaskId
  override fun onStatus(status: QueueStatus): QueuePermission? {
    log += "status"
    this.status = status
    val real = keeper ?: return permission.takeIf { allows }
    return real.onQueue(status)
  }

  fun revokePermission() {
    permission.interrupted = true
    permission = QueuePermission()
  }
  override fun mayGoOn(status: QueueStatus): QueuePermission? {
    val real = keeper ?: return permission.takeIf { allows }
    return real.mayGoOn(status)
  }
}

private class FakeListener : QueueListener {
  val events = mutableListOf<String>()

  override fun onStarted(taskId: Int, download: QueuedDownload) {
    events += "started $taskId ${download.details.itemId}"
  }
  override fun onProgress(taskId: Int, download: QueuedDownload, bytesWritten: Long, totalBytes: Long) {
    events += "progress $taskId $bytesWritten/$totalBytes"
  }
  override fun onCompleted(taskId: Int, download: QueuedDownload) {
    events += "completed $taskId ${download.details.itemId}"
  }
  override fun onRetrying(taskId: Int, download: QueuedDownload, failure: TransferFailure) {
    events += "retrying $taskId ${failure.kind.code} ${download.keptBytes} ${download.retryAt}"
  }
  override fun onFailed(
    taskId: Int, download: QueuedDownload, failure: TransferFailure, keptBytes: Long, message: String
  ) {
    events += "failed $taskId ${download.details.itemId} ${failure.kind.code} $keptBytes"
  }

  fun take() = events.toList().also { events.clear() }
}

class DownloadQueueTest {
  @get:Rule
  val folder = TemporaryFolder()

  private val box = FakeSecretBox()
  private var host = FakeHost()
  private var listener = FakeListener()
  private val transfers = mutableListOf<FakeTransfer>()
  private val file by lazy { File(folder.root, "queue.json") }
  private var queue: DownloadQueue? = null

  /** The queue of a new process. */
  private fun open(network: NetworkAccess = NetworkAccess.UNMETERED): DownloadQueue {
    host = FakeHost().also { it.time = host.time }
    listener = FakeListener()
    transfers.clear()
    return DownloadQueue(DownloadQueueStore(file, box), host, listener, network) { request, progress ->
      FakeTransfer(request, progress).also(transfers::add)
    }.also { queue = it }
  }

  private fun path(name: String) = File(folder.root, "$name.mp4").path

  private fun title(name: String, limit: Int = 5) =
    managed(name, limit).copy(destinationPath = path(name))

  private fun unmanaged(name: String) = title(name).copy(retry = null)

  private fun end(result: TransferResult) {
    transfers.last().result = result
    val run = host.pending!!
    host.pending = null
    run()
  }

  private fun fail(failure: TransferFailure, keptBytes: Long = 0) =
    end(TransferResult.Failed(failure, keptBytes, "broken"))

  private fun saved() = DownloadQueueStore(file, box).load()

  private fun DownloadQueue.states() = active().map { "${it.itemId} ${it.taskId} ${it.state}" }

  /** What a transfer leaves behind. */
  private fun leavePart(name: String, bytes: Int = 10) {
    File("${path(name)}.part").writeBytes(ByteArray(bytes))
    File("${path(name)}.part.validator").writeText("\"etag\"\n100")
  }

  private fun hasPart(name: String) =
    File("${path(name)}.part").exists() || File("${path(name)}.part.validator").exists()

  // One at a time.

  @Test
  fun `downloads run one after the other, in the order they were asked for`() {
    val queue = open()
    assertEquals(1, queue.enqueue(title("a")))
    assertEquals(-1, queue.enqueue(title("b")))
    assertEquals(listOf("a 1 running", "b -1 queued"), queue.states())

    end(TransferResult.Completed)

    assertEquals("https://media.test/b", transfers.last().request.url)
    assertEquals(mapOf("X-Proxy" to "secret"), transfers.last().request.headers)
    assertEquals(listOf("b 2 running"), queue.states())
    end(TransferResult.Completed)
    assertEquals(listOf("completed 1 a", "completed 2 b"), listener.take())
    assertEquals(SavedQueue(), saved())
    assertEquals(QueueStatus(), host.status)
  }

  @Test
  fun `the host is told before a transfer starts, and the queue is saved as running`() {
    open().enqueue(title("a"))

    assertEquals(listOf("status", "execute"), host.log)
    assertTrue(host.status.goesOnAlone && host.status.needsAwake)
    assertEquals("Title a", host.status.shown?.details?.title)
    assertEquals(QueueState.RUNNING, saved().downloads.single().state)
  }

  @Test
  fun `nothing starts while the system refuses, and it does once it no longer does`() {
    val queue = open()
    host.allows = false
    assertEquals(-1, queue.enqueue(title("a")))
    assertEquals(listOf("a -1 queued"), queue.states())
    assertEquals(QueueState.QUEUED, saved().downloads.single().state)

    host.allows = true
    queue.advance()
    assertEquals(listOf("a 1 running"), queue.states())
  }

  // An unreachable address takes up to 30 seconds to say so, out of each minute of the wait.
  @Test
  fun `a new try still waits for the server until its first byte`() {
    val queue = open()
    queue.enqueue(title("a"))
    assertEquals(QueueState.RUNNING, host.status.shown?.state)
    transfers.last().progress(40, 100)

    fail(UNREACHABLE, 40)
    assertEquals(QueueState.WAITING_SERVER, host.status.shown?.state)
    host.time = host.wake!!
    queue.advance()
    assertEquals(listOf("a 1 running"), queue.states())
    assertEquals(QueueState.WAITING_SERVER, host.status.shown?.state)
    assertEquals(40L, host.status.shown?.bytesWritten)

    transfers.last().progress(41, 100)
    assertEquals(QueueState.RUNNING, host.status.shown?.state)
  }

  // The headers alone are no byte: a server can send them and then nothing for a minute.
  @Test
  fun `a new try that only got its headers still waits for the server`() {
    val queue = open()
    queue.enqueue(title("a"))
    fail(UNREACHABLE)
    host.time = host.wake!!
    queue.advance()

    transfers.last().progress(0, 100)
    assertEquals(QueueState.WAITING_SERVER, host.status.shown?.state)
    transfers.last().progress(1, 100)
    assertEquals(QueueState.RUNNING, host.status.shown?.state)
  }

  @Test
  fun `a new try whose file changed runs from its first byte, not from those it had`() {
    val queue = open()
    queue.enqueue(title("a"))
    transfers.last().progress(40, 100)
    fail(UNREACHABLE, 40)
    host.time = host.wake!!
    queue.advance()

    transfers.last().progress(0, 100)
    assertEquals(QueueState.WAITING_SERVER, host.status.shown?.state)
    transfers.last().progress(5, 100)
    assertEquals(QueueState.RUNNING, host.status.shown?.state)
    assertEquals(5L, host.status.shown?.bytesWritten)
  }

  // Its bytes are given back, so there is room for the estimate again, and again it does not fit.
  @Test
  fun `a conversion larger than its estimate waits for the app once the disk is full`() {
    val queue = open()
    queue.enqueue(title("a").copy(transcoded = true, details = DownloadDetails(estimatedTotalBytes = 400)))
    transfers.last().progress(399, -1)
    fail(NO_SPACE)
    assertEquals(host.time + 60_000, host.wake)

    host.time = host.wake!!
    host.free = 400
    queue.advance()
    transfers.last().progress(400, -1)
    fail(NO_SPACE)
    assertEquals(null, host.wake)
    assertEquals(false, host.status.goesOnAlone)
  }

  @Test
  fun `each try says that it started at its first byte, under the same task`() {
    val queue = open()
    queue.enqueue(title("a"))
    assertEquals(emptyList<String>(), listener.take())
    transfers.last().progress(0, 100)
    transfers.last().progress(40, 100)
    assertEquals(listOf("started 1 a", "progress 1 0/100", "progress 1 40/100"), listener.take())
    assertEquals(40L, host.status.shown?.bytesWritten)
    assertEquals(100L, saved().downloads.single().totalBytes)

    fail(CUT, 40)
    assertEquals(listOf("retrying 1 cut 40 ${host.time + 1_000}"), listener.take())
    assertEquals(listOf("a 1 waiting"), queue.states())
    assertEquals(host.time + 1_000, host.wake)

    host.time += 1_000
    queue.advance()
    assertTrue(transfers.last().request.resume)
    transfers.last().progress(40, 100)
    assertEquals(listOf("started 1 a", "progress 1 40/100"), listener.take())
  }

  @Test
  fun `a transfer that crashes fails its download and not the queue`() {
    val queue = open()
    queue.enqueue(title("a"))
    queue.enqueue(title("b"))
    transfers.last().crash = IllegalArgumentException("Unexpected char in header value: secret")
    end(TransferResult.Completed)

    assertEquals(listOf("failed 1 a other 0"), listener.take())
    assertEquals(listOf("b 2 running"), queue.states())
  }

  // Asked again.

  @Test
  fun `asking for a running download changes nothing`() {
    val queue = open()
    queue.enqueue(title("a"))
    assertEquals(1, queue.enqueue(title("a").copy(access = DownloadAccess("https://new.test", emptyMap()))))

    assertEquals(1, transfers.size)
    assertEquals("https://media.test/a", queue.active().single().url)
  }

  @Test
  fun `asking for one that waits refreshes it in its place`() {
    val queue = open()
    listOf("a", "b", "c").forEach { queue.enqueue(title(it)) }
    queue.enqueue(title("b").copy(access = DownloadAccess("https://new.test", emptyMap())))
    end(TransferResult.Completed)

    assertEquals("https://new.test", transfers.last().request.url)
    assertEquals(listOf("b 2 running", "c -1 queued"), queue.states())
  }

  @Test
  fun `a new download does not continue what an old one left, unless the app says so`() {
    leavePart("a")
    leavePart("b")
    val queue = open()
    queue.enqueue(title("x"))
    queue.enqueue(title("a"))
    queue.enqueue(title("b").copy(keptBytes = 10))

    assertFalse(hasPart("a"))
    assertTrue(hasPart("b"))
  }

  // Failures.

  @Test
  fun `without options the first failure is final, and is not kept for later`() {
    val queue = open()
    queue.enqueue(unmanaged("a"))
    leavePart("a")
    fail(FILE_CHANGED, 10)

    assertEquals(listOf("failed 1 a file_changed 0"), listener.take())
    assertFalse(hasPart("a"))
    assertEquals(emptyList<FailedTransfer>(), queue.takeFailed())
  }

  @Test
  fun `a final failure is kept without its secrets until it is taken, once`() {
    open().enqueue(title("a"))
    leavePart("a")
    fail(OTHER, 10)
    assertEquals(listOf("failed 1 a other 10"), listener.take())
    assertTrue(hasPart("a"))
    assertFalse("1:" in file.readText())

    val next = open()
    assertEquals(listOf(FailedTransfer(path("a"), "a", OTHER, 10, host.time)), next.takeFailed())
    assertEquals(emptyList<FailedTransfer>(), next.takeFailed())
    assertEquals(emptyList<FailedTransfer>(), open().takeFailed())
  }

  @Test
  fun `asking again for a download that failed forgets the failure`() {
    val queue = open()
    queue.enqueue(title("a"))
    fail(OTHER)
    queue.enqueue(title("a"))

    assertEquals(emptyList<FailedTransfer>(), queue.takeFailed())
  }

  @Test
  fun `a last cut is final once the network had its time`() {
    val queue = open()
    queue.enqueue(title("a", limit = 0))
    fail(CUT)
    assertEquals(listOf("retrying 1 cut 0 null"), listener.take())
    assertEquals(host.time + 10_000, host.wake)

    host.time += 10_000
    queue.advance()
    assertEquals(listOf("failed 1 a cut 0"), listener.take())
    assertEquals(QueueStatus(), host.status)
  }

  @Test
  fun `a full disk is looked at again`() {
    val queue = open()
    queue.enqueue(title("a").copy(totalBytes = 100))
    host.free = 50
    fail(NO_SPACE)
    assertEquals(listOf("a 1 waiting"), queue.states())
    assertFalse(host.status.needsAwake)

    host.time += 60_000
    queue.advance()
    assertEquals(listOf("a 1 waiting"), queue.states())
    host.time += 60_000
    host.free = 100
    queue.advance()
    assertEquals(listOf("a 1 running"), queue.states())
  }

  /** Lets a wait end, then fails the try that follows. */
  private fun failAgain(queue: DownloadQueue) {
    host.time = host.wake!!
    queue.advance()
    fail(UNREACHABLE)
  }

  @Test
  fun `the host hears of a long wait at the eleventh failure a minute apart`() {
    val queue = open()
    queue.enqueue(title("a"))
    fail(UNREACHABLE)
    // The two other short waits, then ten of a minute.
    repeat(12) { failAgain(queue) }
    assertFalse(host.status.isLongWait)

    failAgain(queue)
    assertTrue(host.status.isLongWait)
    assertTrue(host.status.goesOnAlone)
  }

  @Test
  fun `a process started again in a long wait has one try, then says so again`() {
    val queue = open()
    queue.enqueue(title("a"))
    fail(UNREACHABLE)
    repeat(13) { failAgain(queue) }

    host.time += 120_000
    val next = open()
    next.advance()
    assertEquals(listOf("a 1 running"), next.states())
    assertFalse(host.status.isLongWait)

    fail(UNREACHABLE)
    assertTrue(host.status.isLongWait)
  }

  @Test
  fun `a transfer that still stops is waited for`() {
    val queue = open()
    queue.enqueue(title("a"))
    fail(UNREACHABLE)
    repeat(13) { failAgain(queue) }
    queue.enqueue(title("b"))
    assertFalse(host.status.isLongWait)
    queue.cancelWaiting("https://media.test/b")
    assertFalse(host.status.isLongWait)

    end(TransferResult.Stopped(0))
    assertTrue(host.status.isLongWait)
  }

  // Pause and cancel.

  @Test
  fun `a pause gives the bytes once the transfer has let go of the file`() {
    val queue = open()
    queue.enqueue(title("a"))
    queue.enqueue(title("b"))
    val paused = mutableListOf<Long?>()
    queue.pause(1) { paused += it }

    assertTrue(transfers.single().stopped)
    assertEquals(emptyList<Long?>(), paused)
    assertEquals(listOf("b -1 queued"), queue.states())

    end(TransferResult.Stopped(40))
    assertEquals(listOf<Long?>(40), paused)
    assertEquals(listOf("b 2 running"), queue.states())
    assertEquals(emptyList<String>(), listener.take())
  }

  @Test
  fun `a pause that comes too late is a finished download`() {
    val queue = open()
    queue.enqueue(title("a"))
    val paused = mutableListOf<Long?>()
    queue.pause(1) { paused += it }
    end(TransferResult.Completed)

    assertEquals(listOf<Long?>(null), paused)
    assertEquals(listOf("completed 1 a"), listener.take())
  }

  @Test
  fun `a download between two tries can be paused, one that is gone cannot`() {
    val queue = open()
    queue.enqueue(title("a"))
    leavePart("a", 40)
    fail(UNREACHABLE, 40)
    val paused = mutableListOf<Long?>()
    queue.pause(1) { paused += it }
    queue.pause(1) { paused += it }

    assertEquals(listOf<Long?>(40, null), paused)
    assertTrue(hasPart("a"))
    assertEquals(SavedQueue(), saved())
  }

  @Test
  fun `a download still in line is paused by its file, and nothing else moves`() {
    val queue = open()
    queue.enqueue(title("a"))
    queue.enqueue(title("b").copy(keptBytes = 40))
    leavePart("b", 40)
    val paused = mutableListOf<Long?>()
    queue.pauseTo(path("b")) { paused += it }
    queue.pauseTo(path("b")) { paused += it }

    assertEquals(listOf<Long?>(40, null), paused)
    assertTrue(hasPart("b"))
    assertFalse(transfers.single().stopped)
    assertEquals(listOf("a 1 running"), queue.states())
    assertEquals(listOf(path("a")), saved().downloads.map { it.destinationPath })
  }

  @Test
  fun `a download that runs or waits is paused by its file too`() {
    val queue = open()
    queue.enqueue(title("a"))
    val paused = mutableListOf<Long?>()
    queue.pauseTo(path("a")) { paused += it }
    assertTrue(transfers.single().stopped)
    assertEquals(emptyList<Long?>(), paused)
    end(TransferResult.Stopped(40))

    queue.enqueue(title("b"))
    leavePart("b", 70)
    fail(UNREACHABLE, 70)
    queue.pauseTo(path("b")) { paused += it }

    assertEquals(listOf<Long?>(40, 70), paused)
    assertTrue(hasPart("b"))
    assertEquals(SavedQueue(), saved())
  }

  @Test
  fun `a cancelled download leaves nothing, even finished in the meantime`() {
    val queue = open()
    queue.enqueue(title("a"))
    assertTrue(queue.cancel(1))
    assertFalse(queue.cancel(1))
    assertFalse(host.status.goesOnAlone)
    // Late news from a transfer nobody follows any more.
    transfers.last().progress(50, 100)
    File(path("a")).writeText("whole")
    end(TransferResult.Completed)

    assertFalse(File(path("a")).exists())
    assertEquals(emptyList<String>(), listener.take())
  }

  @Test
  fun `a download asked for again right after its cancel waits for the file`() {
    val queue = open()
    queue.enqueue(title("a"))
    leavePart("a")
    queue.cancel(1)
    assertEquals(-1, queue.enqueue(title("a")))
    queue.cancelWaiting("https://media.test/a")
    assertEquals(-1, queue.enqueue(title("a")))
    assertTrue("deleted under the old transfer", hasPart("a"))
    assertEquals(1, transfers.size)
    // Still the old transfer.
    transfers.last().progress(10, 100)
    assertEquals(emptyList<String>(), listener.take())

    end(TransferResult.Stopped(10))
    assertFalse(hasPart("a"))
    assertEquals(2, transfers.size)
    assertFalse(transfers.last().request.resume)
    assertEquals(listOf("a 2 running"), queue.states())
  }

  @Test
  fun `a download that waits is cancelled by its address`() {
    val queue = open()
    listOf("a", "b", "c").forEach { queue.enqueue(title(it)) }
    leavePart("b")
    transfers.single().progress(0, 100)
    queue.cancelWaiting("https://media.test/a")
    queue.cancelWaiting("https://media.test/b")

    assertEquals(listOf("a 1 running", "c -1 queued"), queue.states())
    assertFalse(hasPart("b"))
  }

  @Test
  fun `cancelling everything empties the queue and its file`() {
    val queue = open()
    listOf("a", "b").forEach { queue.enqueue(title(it)) }
    queue.cancelAll()
    end(TransferResult.Stopped(0))

    assertEquals(1, transfers.size)
    assertEquals(SavedQueue(), saved())
    assertEquals(QueueStatus(), host.status)
  }

  // Network.

  @Test
  fun `a lost network stops the transfer, which goes on when it is back`() {
    val queue = open()
    queue.enqueue(title("a"))
    queue.onNetwork(NetworkAccess.NONE)
    assertTrue(transfers.single().stopped)
    end(TransferResult.Stopped(40))
    assertEquals(listOf("retrying 1 cut 40 null"), listener.take())
    assertEquals(listOf("a 1 waiting"), queue.states())
    assertEquals(0, saved().downloads.single().attempts)
    assertTrue(host.status.goesOnAlone)
    assertFalse(host.status.needsAwake)

    queue.onNetwork(NetworkAccess.UNMETERED)
    assertTrue(transfers.last().request.resume)
    assertEquals(listOf("a 1 running"), queue.states())
  }

  @Test
  fun `a transfer that broke as the network went is not counted`() {
    val queue = open()
    queue.enqueue(title("a"))
    queue.onNetwork(NetworkAccess.NONE)
    fail(CUT, 40)

    assertEquals(listOf("retrying 1 cut 40 null"), listener.take())
    assertEquals(0, saved().downloads.single().attempts)
  }

  @Test
  fun `nor is one that ends after the network is already back`() {
    val queue = open()
    queue.enqueue(title("a"))
    queue.onNetwork(NetworkAccess.NONE)
    queue.onNetwork(NetworkAccess.UNMETERED)
    fail(CUT, 40)

    assertEquals(listOf("retrying 1 cut 40 null"), listener.take())
    assertEquals(0, saved().downloads.single().attempts)
    assertEquals(listOf("a 1 running"), queue.states())
  }

  @Test
  fun `mobile data lets through only the downloads that accept it`() {
    val queue = open(NetworkAccess.METERED)
    queue.enqueue(title("a").copy(allowMetered = false))
    queue.enqueue(title("b"))

    assertEquals(listOf("a -1 waiting", "b 1 running"), queue.states())
  }

  @Test
  fun `the host knows whether anything that goes on may use mobile data`() {
    val queue = open()
    queue.enqueue(title("a").copy(allowMetered = false))
    assertFalse(host.status.allowsMetered)

    queue.enqueue(title("b"))
    assertTrue(host.status.allowsMetered)

    queue.cancelWaiting("https://media.test/b")
    assertFalse(host.status.allowsMetered)
  }

  @Test
  fun `without options a download takes any network, whatever it says`() {
    open().enqueue(unmanaged("a").copy(allowMetered = false))

    assertTrue(host.status.allowsMetered)
  }

  // The system takes the work back.

  private fun interruptDuringTransfer(queue: DownloadQueue) {
    transfers.last().beforeReturn = {
      host.revokePermission()
      queue.interruptRevoked()
    }
  }

  @Test
  fun `an interrupted transfer keeps its bytes and its place, and counts for nothing`() {
    val queue = open()
    queue.enqueue(title("a"))
    queue.enqueue(title("b"))
    host.allows = false
    interruptDuringTransfer(queue)
    end(TransferResult.Stopped(40))
    assertTrue(transfers.single().stopped)

    assertEquals(listOf("retrying 1 cut 40 null"), listener.take())
    assertEquals(listOf("a 1 queued", "b -1 queued"), queue.states())
    assertEquals(0, saved().downloads.first().attempts)
    assertEquals(1, transfers.size)

    host.allows = true
    queue.advance()
    assertEquals("https://media.test/a", transfers.last().request.url)
    assertTrue(transfers.last().request.resume)
  }

  @Test
  fun `an interrupted transfer that breaks instead of stopping is not counted either`() {
    val queue = open()
    queue.enqueue(title("a"))
    host.allows = false
    interruptDuringTransfer(queue)
    fail(CUT, 40)

    assertEquals(listOf("a 1 queued"), queue.states())
    assertEquals(0, saved().downloads.single().attempts)
  }

  @Test
  fun `a failure before cancellation keeps the partial file and a late cancel leaves the retry alone`() {
    val queue = open()
    queue.enqueue(unmanaged("a"))
    leavePart("a", 40)
    transfers.single().beforeReturn = { host.revokePermission() }

    fail(CUT, 40)
    queue.interruptRevoked()

    assertTrue(hasPart("a"))
    assertEquals(emptyList<String>(), listener.take())
    assertTrue(transfers.last().request.resume)
    assertFalse(transfers.last().stopped)
  }

  @Test
  fun `without options an interrupted download goes on as well`() {
    val queue = open()
    queue.enqueue(unmanaged("a"))
    host.allows = false
    interruptDuringTransfer(queue)
    end(TransferResult.Stopped(40))
    assertTrue(transfers.single().stopped)
    assertEquals(emptyList<String>(), listener.take())

    host.allows = true
    queue.advance()
    assertTrue(transfers.last().request.resume)
  }

  @Test
  fun `an interruption leaves a cancelled transfer to end as one`() {
    val queue = open()
    queue.enqueue(title("a"))
    leavePart("a")
    queue.cancel(1)
    interruptDuringTransfer(queue)
    end(TransferResult.Stopped(10))

    assertFalse(hasPart("a"))
    assertEquals(emptyList<String>(), queue.states())
  }

  @Test
  fun `an interruption leaves a paused transfer to end as one`() {
    val queue = open()
    queue.enqueue(title("a"))
    var paused: Long? = -1
    queue.pause(1) { paused = it }
    interruptDuringTransfer(queue)
    end(TransferResult.Stopped(40))

    assertEquals(40L, paused)
  }

  @Test
  fun `a finished transfer is not lost to an interruption that comes too late`() {
    val queue = open()
    queue.enqueue(title("a"))
    host.allows = false
    interruptDuringTransfer(queue)
    end(TransferResult.Completed)

    assertEquals(listOf("completed 1 a"), listener.take())
    assertEquals(SavedQueue(), saved())
  }

  // With the real keeper, as in [DownloadRuntime]: an interruption waits for a thread of its own,
  // and the app can be back before it runs.

  private val job = object : ServiceKeeper.Service {
    override fun show(need: ServiceNeed) = Unit
    override fun stop() = Unit
  }
  private var jobsAskedFor = 0
  private var takesJobs = true
  private val keeper = ServiceKeeper(isJob = true, isBarred = { !takesJobs }) {
    jobsAskedFor++
    takesJobs
  }

  private fun openKept() = open().also { host.keeper = keeper }

  /** The queue while its first download runs in a job. */
  private fun openInJob(): DownloadQueue {
    val queue = openKept()
    queue.enqueue(title("a"))
    startJob(queue)
    return queue
  }

  /** The system starts the job that was asked for. */
  private fun startJob(queue: DownloadQueue) {
    keeper.onStarted(job, promoted = true)
    queue.advance()
  }

  /** A failure only counts with a permission that holds, see [DownloadQueue.interruptRevoked]. */
  private fun assertHoldsPermission(queue: DownloadQueue) {
    fail(CUT, 40)
    assertEquals(listOf("a 1 waiting"), queue.states())
    assertEquals(1, saved().downloads.single().attempts)
  }

  @Test
  fun `a transfer that a new job took over is not cut by the late stop of the old one`() {
    val queue = openInJob()
    assertTrue(keeper.onStopped(job))
    keeper.onAppOpened()
    queue.advance()
    assertEquals(2, jobsAskedFor)
    startJob(queue)

    queue.interruptRevoked()
    assertFalse(transfers.single().stopped)
    assertHoldsPermission(queue)
  }

  @Test
  fun `it is cut while the new job is still to start, and goes on from its bytes in that job`() {
    val queue = openInJob()
    // From inside the transfer: one whose job is gone before it runs keeps no new byte.
    transfers.single().beforeReturn = {
      assertTrue(keeper.onStopped(job))
      keeper.onAppOpened()
      queue.interruptRevoked()
    }
    end(TransferResult.Stopped(40))
    assertTrue(transfers.single().stopped)
    assertEquals(listOf("a 1 queued"), queue.states())
    assertEquals(2, jobsAskedFor)

    startJob(queue)
    assertEquals(2, transfers.size)
    assertTrue(transfers.last().request.resume)
  }

  @Test
  fun `without the right to any job a quick return to the app cuts nothing`() {
    takesJobs = false
    val queue = openKept()
    keeper.onAppOpened()
    queue.enqueue(title("a"))
    assertTrue(keeper.onAppLeft())
    keeper.onAppOpened()
    queue.advance()

    queue.interruptRevoked()
    assertFalse(transfers.single().stopped)
    assertHoldsPermission(queue)
  }

  @Test
  fun `an interruption still cuts when the app does not come back`() {
    val queue = openInJob()
    assertTrue(keeper.onStopped(job))

    queue.interruptRevoked()
    assertTrue(transfers.single().stopped)
  }

  @Test
  fun `nor does an app that stayed in front keep a transfer the system stops`() {
    keeper.onAppOpened()
    val queue = openInJob()
    assertTrue(keeper.onStopped(job))

    queue.interruptRevoked()
    assertTrue(transfers.single().stopped)
    assertEquals(1, jobsAskedFor)
  }

  @Test
  fun `a lost network cuts even with the app in front and another network there`() {
    keeper.onAppOpened()
    val queue = openInJob()
    keeper.onNetworkGained()
    assertTrue(keeper.onStopped(job, StopCause.LOST_NETWORK))

    queue.interruptRevoked(lostNetwork = true)
    assertTrue(transfers.single().stopped)
  }

  @Test
  fun `a lost network cuts even when the app is back first`() {
    val queue = openInJob()
    assertTrue(keeper.onStopped(job, StopCause.LOST_NETWORK))
    keeper.onAppOpened()
    startJob(queue)

    queue.interruptRevoked(lostNetwork = true)
    assertTrue(transfers.single().stopped)
  }

  /** What [DownloadRuntime.resume] does. */
  private fun openApp(queue: DownloadQueue) {
    keeper.onAppOpened()
    queue.onAppOpened()
  }

  @Test
  fun `opening the app tries a conversion that a full disk stopped again`() {
    val queue = openKept()
    queue.enqueue(title("a", limit = 1).copy(transcoded = true))
    startJob(queue)
    fail(NO_SPACE)
    assertEquals(listOf("a 1 waiting"), queue.states())

    openApp(queue)
    startJob(queue)
    assertEquals(listOf("a 1 running"), queue.states())
  }

  @Test
  fun `with still no room, a conversion gets one try each time the app is opened`() {
    val queue = openKept()
    queue.enqueue(title("a", limit = 1).copy(transcoded = true))
    startJob(queue)
    fail(NO_SPACE)
    for (tries in 2..3) {
      openApp(queue)
      startJob(queue)
      assertEquals(tries, transfers.size)
      fail(NO_SPACE)
      host.time += 3_600_000
      queue.advance()
      assertEquals(listOf("a 1 waiting"), queue.states())
      assertEquals(tries, transfers.size)
    }
  }

  @Test
  fun `a conversion without room lets the others go on, and has its place back once the app opens`() {
    val queue = openKept()
    queue.enqueue(title("a", limit = 1).copy(transcoded = true))
    queue.enqueue(title("b"))
    queue.enqueue(title("c"))
    startJob(queue)
    fail(NO_SPACE)
    assertEquals(listOf("a 1 waiting", "b 2 running", "c -1 queued"), queue.states())

    openApp(queue)
    assertFalse(transfers.last().stopped)
    assertEquals(listOf("a 1 queued", "b 2 running", "c -1 queued"), queue.states())
    end(TransferResult.Completed)
    assertEquals(listOf("a 1 running", "c -1 queued"), queue.states())
  }

  @Test
  fun `opening the app does not bring forward a look at the disk that has its time`() {
    val queue = openKept()
    queue.enqueue(title("a").copy(totalBytes = 100))
    host.free = 50
    startJob(queue)
    fail(NO_SPACE)
    val wake = host.wake

    host.free = 100
    openApp(queue)
    assertEquals(listOf("a 1 waiting"), queue.states())
    assertEquals(wake, host.wake)
  }

  @Test
  fun `a conversion without room is tried by a new process once the app is in front, not before`() {
    val before = openKept()
    before.enqueue(title("a", limit = 1).copy(transcoded = true))
    startJob(before)
    fail(NO_SPACE)

    val queue = openKept()
    queue.advance()
    assertEquals(listOf("a -1 waiting"), queue.states())
    openApp(queue)
    startJob(queue)
    assertEquals(listOf("a 1 running"), queue.states())
  }

  // After the process died.

  @Test
  fun `a killed process picks up where the file is, with its headers`() {
    val first = open()
    first.enqueue(title("a"))
    first.enqueue(title("b"))
    leavePart("a", 40)

    val queue = open()
    assertEquals(listOf("a -1 queued", "b -1 queued"), queue.states())
    assertTrue(transfers.isEmpty())
    queue.advance()

    assertTrue(transfers.single().request.resume)
    assertEquals("https://media.test/a", transfers.single().request.url)
    assertEquals(mapOf("X-Proxy" to "secret"), transfers.single().request.headers)
    assertEquals(40L, host.status.shown?.bytesWritten)
  }

  @Test
  fun `a download that finished as the process died is not started over`() {
    open().enqueue(title("a"))
    File(path("a")).writeText("whole")
    File("${path("a")}.part.validator").writeText("\"etag\"\n5")

    val queue = open()
    queue.advance()
    assertTrue(transfers.isEmpty())
    assertEquals(SavedQueue(), saved())
    assertFalse(hasPart("a"))
    assertEquals("whole", File(path("a")).readText())
  }

  @Test
  fun `a conversion starts over after the process died`() {
    open().enqueue(title("a").copy(transcoded = true))
    leavePart("a", 40)
    open().advance()

    assertFalse(transfers.single().request.resume)
  }

  @Test
  fun `a download whose address is lost waits for the app to ask again`() {
    val first = open()
    first.enqueue(title("a"))
    first.enqueue(title("b"))
    leavePart("a", 40)
    box.loseKey()

    val queue = open()
    queue.advance()
    assertTrue(transfers.isEmpty())
    assertEquals(listOf("a -1 queued", "b -1 queued"), queue.states())
    assertEquals(listOf("", ""), queue.active().map { it.url })
    assertEquals(emptyList<String>(), listener.take())
    assertEquals(QueueStatus(), host.status)

    // Asked for in another order, they keep the one they had.
    host.allows = false
    queue.enqueue(title("b").copy(keptBytes = 0))
    queue.enqueue(title("a").copy(keptBytes = 40))
    host.allows = true
    queue.advance()
    assertEquals("https://media.test/a", transfers.single().request.url)
    assertTrue(transfers.single().request.resume)
  }

  /** Killed while the network had its time to explain the last cut. */
  private fun reopenedAfterLastCut(network: NetworkAccess): DownloadQueue {
    val queue = open(network)
    host.time += 10_000
    queue.advance()
    assertEquals(emptyList<String>(), listener.take())
    assertFalse(host.status.needsAwake)
    return queue
  }

  @Test
  fun `a last cut is explained by a process that starts without a network`() {
    open().enqueue(title("a", limit = 0))
    fail(CUT)

    val queue = reopenedAfterLastCut(NetworkAccess.NONE)
    assertEquals(listOf("a -1 waiting"), queue.states())
    queue.onNetwork(NetworkAccess.UNMETERED)
    assertEquals(listOf("a 1 running"), queue.states())
  }

  @Test
  fun `a last cut does not end a download whose address is lost`() {
    open().enqueue(title("a", limit = 0))
    fail(CUT)
    box.loseKey()

    val queue = reopenedAfterLastCut(NetworkAccess.UNMETERED)
    queue.enqueue(title("a"))
    assertEquals(listOf("a 1 running"), queue.states())
  }

  @Test
  fun `a queue that cannot be saved still runs, and is saved later`() {
    val blocker = File("${file.path}.tmp").also { it.mkdirs() }
    val queue = open()
    queue.enqueue(title("a"))
    assertEquals(listOf("a 1 running"), queue.states())
    assertFalse(file.exists())

    blocker.delete()
    // Nothing changed since, except that the disk has room again.
    queue.advance()
    assertEquals(1, saved().downloads.size)
  }

  @Test
  fun `another item with the same file is refused, not mixed up with the first`() {
    val queue = open()
    queue.enqueue(title("a"))
    queue.enqueue(title("b"))
    for (path in listOf("a", "b")) {
      assertThrows(IllegalStateException::class.java) {
        queue.enqueue(title("c").copy(destinationPath = path(path)))
      }
    }
    assertEquals(listOf("a 1 running", "b -1 queued"), queue.states())
  }

  /** The app only learns the task at the first byte, and goes by the address until then. */
  @Test
  fun `a transfer that still waits for its answer is cancelled by its address`() {
    val queue = open()
    queue.enqueue(title("a"))
    queue.cancelWaiting("https://media.test/a")
    assertTrue(transfers.single().stopped)
    assertEquals(emptyList<String>(), queue.states())
  }

  @Test
  fun `without options, bytes that are kept wait for a network`() {
    val first = open()
    first.enqueue(unmanaged("a"))
    leavePart("a", 40)

    val queue = open(NetworkAccess.NONE)
    queue.advance()
    assertTrue(transfers.isEmpty())
    assertEquals(listOf("a -1 queued"), queue.states())

    queue.onNetwork(NetworkAccess.METERED)
    assertTrue(transfers.single().request.resume)
  }

  @Test
  fun `without options, a file that changed since the last process starts over once`() {
    open().enqueue(unmanaged("a"))
    leavePart("a", 40)
    val queue = open()
    queue.advance()
    fail(FILE_CHANGED)
    assertFalse(transfers.last().request.resume)
    assertEquals(emptyList<String>(), listener.take())

    fail(FILE_CHANGED)
    assertEquals(listOf("failed 1 a file_changed 0"), listener.take())
    assertEquals(emptyList<String>(), queue.states())
  }
}
