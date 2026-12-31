package expo.modules.backgrounddownloader

import expo.modules.backgrounddownloader.TransferFailure.Companion.CUT
import expo.modules.backgrounddownloader.TransferFailure.Companion.FILE_CHANGED
import expo.modules.backgrounddownloader.TransferFailure.Companion.INCOMPLETE
import expo.modules.backgrounddownloader.TransferFailure.Companion.NO_SPACE
import expo.modules.backgrounddownloader.TransferFailure.Companion.OTHER
import expo.modules.backgrounddownloader.TransferFailure.Companion.UNREACHABLE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NOW = 1_000_000L

internal fun policy(limit: Int = 5) =
  RetryPolicy(limit, listOf(1_000, 2_000, 4_000), intervalMs = 60_000, networkLossGraceMs = 10_000)

internal fun managed(name: String = "a", limit: Int = 5) = QueuedDownload(
  destinationPath = "/files/$name.mp4",
  access = DownloadAccess("https://media.test/$name", mapOf("X-Proxy" to "secret")),
  details = DownloadDetails(itemId = name, title = "Title $name"),
  retry = policy(limit)
)

private fun conversion() = managed(limit = 1).copy(transcoded = true)

private fun http(status: Int) = TransferFailure(TransferFailure.Kind.HTTP, status)

private fun failed(
  download: QueuedDownload,
  failure: TransferFailure,
  keptBytes: Long = 0,
  network: NetworkAccess = NetworkAccess.UNMETERED
) = QueueRules.afterFailure(download.copy(state = QueueState.RUNNING), failure, keptBytes, network, NOW)

private fun next(
  vararg downloads: QueuedDownload,
  network: NetworkAccess = NetworkAccess.UNMETERED,
  now: Long = NOW
) = QueueRules.nextToStart(downloads.toList(), network, now)?.details?.itemId

/** After [longWaits] waits of a whole interval, the short ones before them. */
private fun serverGone(longWaits: Int, name: String = "a") = managed(name).copy(
  state = QueueState.WAITING_SERVER, tries = policy().delaysMs.size + longWaits, retryAt = NOW + 60_000
)

private fun diskFull(waits: Int, name: String = "a") = managed(name).copy(
  state = QueueState.WAITING_SPACE, tries = waits, retryAt = NOW + 60_000, totalBytes = 900
)

private fun isLongWait(
  vararg downloads: QueuedDownload,
  network: NetworkAccess = NetworkAccess.UNMETERED
) = QueueRules.isLongWait(downloads.toList(), network)

class QueueRulesTest {
  // What a failure calls for.

  @Test
  fun `a server out of reach or asking for patience is waited for without a limit`() {
    // GATEWAY_STATUSES in utils/errors.ts, then the three that ask for patience.
    val statuses = listOf(421, 444, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530, 408, 425, 429)
    for (failure in listOf(UNREACHABLE) + statuses.map(::http)) {
      val waiting = failed(managed().copy(attempts = 5, tries = 40), failure)!!
      assertEquals("$failure", QueueState.WAITING_SERVER, waiting.state)
      assertEquals("$failure", 5, waiting.attempts)
      assertEquals("$failure", NOW + 60_000, waiting.retryAt)
    }
  }

  @Test
  fun `the first waits are short and then steady`() {
    val waits = (0..4).map { failed(managed().copy(tries = it), UNREACHABLE)!!.retryAt!! - NOW }
    assertEquals(listOf(1_000L, 2_000L, 4_000L, 60_000L, 60_000L), waits)
  }

  @Test
  fun `a transfer that breaks with the server there is counted`() {
    for (failure in listOf(CUT, INCOMPLETE, http(500))) {
      assertEquals("$failure", 1, failed(managed(), failure)!!.attempts)
    }
  }

  // The transfer reports a web page sent in place of the file with the status it came with.
  @Test
  fun `a page in place of the file is counted and keeps the bytes`() {
    for (failure in listOf(http(200), http(206))) {
      val waiting = failed(managed(), failure, keptBytes = 100)!!
      assertEquals("$failure", listOf(1L, 100L), listOf(waiting.attempts.toLong(), waiting.keptBytes))
      assertNull("$failure", failed(managed().copy(attempts = 5), failure))
    }
  }

  @Test
  fun `an original fails at the sixth break without progress`() {
    assertNotNull(failed(managed().copy(attempts = 4), INCOMPLETE))
    assertNull(failed(managed().copy(attempts = 5), INCOMPLETE))
  }

  @Test
  fun `new ground gives an original its tries back`() {
    val waiting = failed(managed().copy(attempts = 5, tries = 5, reachedBytes = 100), CUT, keptBytes = 101)!!
    assertEquals(1, waiting.attempts)
    assertEquals(1, waiting.tries)
    assertEquals(101, waiting.reachedBytes)
  }

  @Test
  fun `the same ground again gives nothing back`() {
    val waiting = failed(managed().copy(attempts = 2, reachedBytes = 100), CUT, keptBytes = 100)!!
    assertEquals(3, waiting.attempts)
  }

  @Test
  fun `a conversion has one new try whatever it had received`() {
    val waiting = failed(conversion(), INCOMPLETE, keptBytes = 500)!!
    assertEquals(0, waiting.keptBytes)
    assertNull(failed(waiting, INCOMPLETE, keptBytes = 900))
  }

  @Test
  fun `a refused address and a missing file are for the app to settle`() {
    for (failure in listOf(http(401), http(403), http(404), http(400), OTHER)) {
      assertNull("$failure", failed(managed(), failure))
    }
  }

  @Test
  fun `a changed file starts over once`() {
    for (failure in listOf(FILE_CHANGED, http(416))) {
      val again = failed(managed().copy(attempts = 3, keptBytes = 50, reachedBytes = 50), failure)!!
      assertEquals("$failure", QueueState.QUEUED, again.state)
      assertEquals("$failure", listOf(0L, 0L, 0L), listOf(again.keptBytes, again.reachedBytes, again.attempts.toLong()))
      assertNull("$failure", failed(again, failure))
    }
  }

  @Test
  fun `a download without a policy fails at once but still starts a changed file over`() {
    val plain = managed().copy(retry = null)
    for (failure in listOf(UNREACHABLE, CUT, http(503), NO_SPACE)) assertNull("$failure", failed(plain, failure))
    assertNull(failed(plain, UNREACHABLE, network = NetworkAccess.NONE))
    assertNotNull(failed(plain, FILE_CHANGED))
  }

  // Room on the device.

  @Test
  fun `a full disk keeps the bytes and is looked at again when the size is known`() {
    val waiting = failed(managed().copy(totalBytes = 900), NO_SPACE, keptBytes = 200)!!
    assertEquals(QueueState.WAITING_SPACE, waiting.state)
    assertEquals(200, waiting.keptBytes)
    assertEquals(NOW + 60_000, waiting.retryAt)
    assertEquals(QueueState.WAITING_SPACE, QueueRules.afterSpaceCheck(waiting, 699, NOW).state)
    assertEquals(QueueState.QUEUED, QueueRules.afterSpaceCheck(waiting, 700, NOW).state)
  }

  @Test
  fun `the size of a conversion is its estimate`() {
    val sized = conversion().copy(details = DownloadDetails(estimatedTotalBytes = 400))
    assertEquals(400L, QueueRules.spaceNeeded(failed(sized, NO_SPACE)!!))
  }

  @Test
  fun `a full disk with an unknown size waits for the app`() {
    val waiting = failed(managed(), NO_SPACE)!!
    assertNull(waiting.retryAt)
    assertFalse(QueueRules.goesOnAlone(waiting))
  }

  @Test
  fun `the app in front gives a try to a wait for room without an end, whatever its size says`() {
    val endless = failed(conversion(), NO_SPACE)!!
    val sized = endless.copy(details = DownloadDetails(estimatedTotalBytes = 400))
    for (waiting in listOf(endless, sized)) {
      val tried = QueueRules.onAppOpened(waiting)
      assertEquals(waiting.copy(state = QueueState.QUEUED, tries = 0), tried)
    }
    val others = listOf(managed(), diskFull(1), serverGone(1), failed(conversion().copy(attempts = 1), CUT)!!)
    for (other in others) assertEquals(other, QueueRules.onAppOpened(other))
  }

  // The network.

  @Test
  fun `without the network it needs a failure costs nothing`() {
    val queued = failed(managed().copy(attempts = 5), CUT, network = NetworkAccess.NONE)!!
    assertEquals(QueueState.QUEUED, queued.state)
    assertEquals(5, queued.attempts)
    assertEquals(QueueState.QUEUED, failed(managed().copy(allowMetered = false), CUT, network = NetworkAccess.METERED)!!.state)
  }

  @Test
  fun `a cut explained by a network lost right after is given back`() {
    val waiting = failed(conversion(), CUT)!!
    val explained = QueueRules.withoutNetwork(waiting, NOW + 10_000)
    assertEquals(QueueState.QUEUED, explained.state)
    assertEquals(0, explained.attempts)
    assertNull(explained.retryAt)
    assertEquals(1, QueueRules.withoutNetwork(waiting, NOW + 10_001).attempts)
  }

  @Test
  fun `an answer from the server proves that the network was there`() {
    val waiting = failed(failed(managed(), CUT)!!, http(500))!!
    assertEquals(2, QueueRules.withoutNetwork(waiting, NOW + 1).attempts)
  }

  @Test
  fun `the last cut waits for news of the network before it is final`() {
    val last = failed(conversion().copy(attempts = 1), CUT)!!
    assertEquals(NOW + 10_000, last.failsAt)
    assertFalse(QueueRules.isOver(last, NOW + 9_999))
    assertTrue(QueueRules.isOver(last, NOW + 10_000))
    assertNull("not a try", next(last, managed("b"), now = NOW + 5_000))
    val explained = QueueRules.withoutNetwork(last, NOW + 5_000)
    assertEquals(QueueState.QUEUED, explained.state)
    assertFalse(QueueRules.isOver(explained, NOW + 60_000))
  }

  @Test
  fun `only a server wait is touched by a lost network`() {
    for (state in listOf(QueueState.QUEUED, QueueState.RUNNING, QueueState.WAITING_SPACE)) {
      val download = managed().copy(state = state, attempts = 2)
      assertEquals(download, QueueRules.withoutNetwork(download, NOW))
    }
  }

  // The order.

  @Test
  fun `one at a time in the order they came`() {
    assertEquals("a", next(managed("a"), managed("b")))
    assertNull(next(managed("a").copy(state = QueueState.RUNNING), managed("b")))
  }

  @Test
  fun `a download that waits for Wi-Fi lets the next one pass`() {
    val wifiOnly = managed("a").copy(allowMetered = false)
    assertEquals("b", next(wifiOnly, managed("b"), network = NetworkAccess.METERED))
    assertEquals("a", next(wifiOnly, managed("b")))
    assertNull(next(wifiOnly, managed("b"), network = NetworkAccess.NONE))
  }

  @Test
  fun `a download without a policy never waits for a network`() {
    assertEquals("a", next(managed("a").copy(retry = null, allowMetered = false), network = NetworkAccess.NONE))
  }

  @Test
  fun `a short wait keeps its turn`() {
    val retrying = failed(managed("b"), UNREACHABLE)!!
    assertNull(next(managed("a"), retrying))
    assertEquals("b", next(managed("a"), retrying, now = NOW + 1_000))
  }

  @Test
  fun `a long wait goes behind the queue`() {
    val down = failed(managed("a").copy(tries = 3), UNREACHABLE)!!
    assertEquals("b", next(down, managed("b")))
    assertEquals("b", next(down, managed("b"), now = NOW + 60_000))
    assertNull(next(down))
    assertEquals("a", next(down, now = NOW + 60_000))
  }

  @Test
  fun `the longest wait goes first`() {
    val down = managed("a").copy(state = QueueState.WAITING_SERVER, tries = 9, retryAt = NOW - 1)
    assertEquals("b", next(down, down.copy(details = DownloadDetails("b"), retryAt = NOW - 2)))
  }

  @Test
  fun `a full disk holds the queue`() {
    val full = failed(managed("a").copy(totalBytes = 900), NO_SPACE)!!
    assertNull(next(full, managed("b"), now = NOW + 60_000))
  }

  @Test
  fun `a wait longer than any wait is due since the clock went back`() {
    val waiting = failed(managed(), UNREACHABLE)!!
    assertEquals("a", next(waiting, now = waiting.retryAt!! - 60_001))
  }

  @Test
  fun `so is a last cut further away than the time it is given`() {
    val last = failed(conversion().copy(attempts = 1), CUT)!!
    assertFalse(QueueRules.isOver(last, NOW))
    assertTrue(QueueRules.isOver(last, NOW - 1))
  }

  @Test
  fun `a delay longer than the interval is waited for`() {
    val patient = managed().copy(retry = policy().copy(delaysMs = listOf(120_000)))
    val waiting = failed(patient, UNREACHABLE)!!
    assertFalse(QueueRules.isDue(waiting, NOW))
    assertTrue(QueueRules.isDue(waiting, NOW + 120_000))
  }

  @Test
  fun `a download without its address neither starts nor holds the others`() {
    val lost = managed("a").copy(access = null)
    assertEquals("b", next(lost, lost.copy(state = QueueState.WAITING_SPACE), managed("b")))
    assertFalse(QueueRules.goesOnAlone(lost))
  }

  // The clock.

  @Test
  fun `the next look is at the first wait to end`() {
    val soon = failed(managed("a"), UNREACHABLE)!!
    val later = failed(managed("b").copy(tries = 3), UNREACHABLE)!!
    assertEquals(NOW + 1_000, QueueRules.nextLookAt(listOf(managed("c"), later, soon), NOW))
    assertEquals(NOW + 60_000, QueueRules.nextLookAt(listOf(later, soon), NOW + 1_000))
    assertNull(QueueRules.nextLookAt(listOf(managed()), NOW))
  }

  @Test
  fun `the device stays awake for a transfer and short waits only`() {
    assertTrue(QueueRules.needsAwake(managed().copy(state = QueueState.RUNNING)))
    assertTrue(QueueRules.needsAwake(failed(managed(), UNREACHABLE)!!))
    assertFalse(QueueRules.needsAwake(failed(managed().copy(tries = 3), UNREACHABLE)!!))
    assertFalse(QueueRules.needsAwake(managed()))
  }

  // Long waits, after which the system says when to look again.

  @Test
  fun `a wait is long from the eleventh try a minute apart`() {
    assertFalse(isLongWait(serverGone(10)))
    assertTrue(isLongWait(serverGone(11)))
  }

  @Test
  fun `a wait for room is long from the eleventh look as well`() {
    var waiting = failed(managed().copy(totalBytes = 900), NO_SPACE)!!
    repeat(9) { waiting = QueueRules.afterSpaceCheck(waiting, 0, NOW) }
    assertFalse(isLongWait(waiting))
    assertTrue(isLongWait(QueueRules.afterSpaceCheck(waiting, 0, NOW)))
  }

  @Test
  fun `once there is room the server gets its short waits again`() {
    val looked = diskFull(20).copy(retryAt = NOW)
    val ready = QueueRules.afterSpaceCheck(looked, 900, NOW)
    assertEquals(QueueState.QUEUED, ready.state)

    val refused = failed(QueueRules.started(ready), UNREACHABLE)!!
    assertEquals(NOW + policy().delaysMs.first(), refused.retryAt)
    assertFalse(isLongWait(refused))
  }

  @Test
  fun `the tries on a server do not count as looks at the disk`() {
    val full = failed(managed().copy(totalBytes = 900, tries = 20), NO_SPACE)!!
    assertFalse(isLongWait(full))
  }

  @Test
  fun `no wait is long while a download can go on`() {
    for (other in listOf(
      managed("b"), managed("b").copy(state = QueueState.RUNNING), serverGone(-1, "b"), serverGone(10, "b")
    )) {
      assertFalse("$other", isLongWait(serverGone(11), other))
    }
    assertTrue(isLongWait(serverGone(11), serverGone(40, "b")))
  }

  @Test
  fun `the last cut is not a long wait`() {
    val last = failed(managed().copy(attempts = 5, tries = 40), CUT)!!
    assertFalse(isLongWait(last))
  }

  @Test
  fun `what a full disk holds does not keep the phone awake`() {
    assertTrue(isLongWait(diskFull(11), managed("b"), serverGone(1, "c")))
    // Neither of these is held: one looks at the disk by itself, the other keeps its turn.
    assertFalse(isLongWait(diskFull(11), diskFull(10, "b")))
    assertFalse(isLongWait(diskFull(11), serverGone(0, "b")))
  }

  @Test
  fun `a queue that waits for its network is left to the system`() {
    assertFalse(isLongWait(managed(), network = NetworkAccess.NONE))
    assertFalse(isLongWait(managed().copy(allowMetered = false), network = NetworkAccess.METERED))
  }

  @Test
  fun `a download that waits for Wi-Fi does not keep the phone awake for another`() {
    val wifiOnly = managed("b").copy(allowMetered = false)
    assertTrue(isLongWait(serverGone(11), wifiOnly, network = NetworkAccess.METERED))
    assertFalse(isLongWait(serverGone(11), wifiOnly))
  }

  @Test
  fun `downloads that only the app can start do not count`() {
    val lost = managed("b").copy(access = null)
    assertFalse(isLongWait(lost))
    assertTrue(isLongWait(serverGone(11), lost, diskFull(1, "c").copy(retryAt = null)))
  }

  // The app asking again.

  @Test
  fun `asking again brings a new address and ends the wait`() {
    val waiting = failed(managed().copy(attempts = 2), CUT, keptBytes = 70)!!
    val again = QueueRules.askedAgain(waiting, managed().copy(access = DownloadAccess("https://new.test/a", emptyMap())))
    assertEquals("https://new.test/a", again.access?.url)
    assertEquals(QueueState.QUEUED, again.state)
    assertEquals(70, again.keptBytes)
    assertNull(again.retryAt)
  }

  @Test
  fun `asking again for a conversion drops the bytes of the original`() {
    assertEquals(0, QueueRules.askedAgain(managed().copy(keptBytes = 70), conversion()).keptBytes)
  }

  @Test
  fun `an address is not printed`() {
    assertFalse(managed().toString().contains("media.test") || managed().toString().contains("secret"))
  }

  @Test
  fun `one that waits for room nobody can tell lets the others through`() {
    val stuck = failed(conversion(), NO_SPACE)!!
    assertNull(stuck.retryAt)
    assertEquals("b", next(stuck, managed("b")))
  }

  @Test
  fun `the size of a file goes with its bytes`() {
    val sized = managed().copy(totalBytes = 900, keptBytes = 70)
    assertEquals(900, QueueRules.askedAgain(sized, managed()).totalBytes)
    assertEquals(-1, QueueRules.askedAgain(sized, conversion()).totalBytes)
    assertEquals(-1, failed(sized, FILE_CHANGED)!!.totalBytes)
  }
}
