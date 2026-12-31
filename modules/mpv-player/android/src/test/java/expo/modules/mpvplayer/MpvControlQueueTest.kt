package expo.modules.mpvplayer

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MpvControlQueueTest {
    private val queue = MpvControlQueue()
    private val coreAnswers = CountDownLatch(1)
    private val sent = CopyOnWriteArrayList<String>()

    @After fun tearDown() {
        coreAnswers.countDown()
        queue.close()
    }

    /** An mpv call that waits for the core, as every one does while a decoder hangs. */
    private fun hangTheCore() {
        val entered = CountDownLatch(1)
        queue.post {
            entered.countDown()
            coreAnswers.await()
        }
        assertTrue(entered.await(5, TimeUnit.SECONDS))
    }

    private fun drain() {
        val done = CountDownLatch(1)
        queue.post { done.countDown() }
        assertTrue(done.await(5, TimeUnit.SECONDS))
    }

    @Test(timeout = 10_000) fun aControlReturnsWhileMpvDoesNotAnswer() {
        hangTheCore()
        queue.post { sent += "pause" }
        assertEquals(emptyList<String>(), sent)
        coreAnswers.countDown()
        drain()
        assertEquals(listOf("pause"), sent)
    }

    @Test(timeout = 10_000) fun controlsReachMpvInTheOrderTheyWereAskedFor() {
        hangTheCore()
        queue.post { sent += "pause" }
        queue.postForFile { sent += "seek" }
        queue.post { sent += "play" }
        coreAnswers.countDown()
        drain()
        assertEquals(listOf("pause", "seek", "play"), sent)
    }

    @Test(timeout = 10_000) fun aSeekForTheReplacedFileIsDroppedAndAPauseIsNot() {
        hangTheCore()
        queue.postForFile { sent += "seek in the old file" }
        queue.post { sent += "pause" }
        queue.replaceFile { sent += "load" }
        queue.postForFile { sent += "seek in the new file" }
        coreAnswers.countDown()
        drain()
        assertEquals(listOf("pause", "load", "seek in the new file"), sent)
    }

    @Test(timeout = 10_000) fun aCallThatIsWaitedForIsDoneWhenItReturns() {
        assertTrue(queue.postAndWait(5_000) { sent += "detach" })
        assertEquals(listOf("detach"), sent)
    }

    @Test(timeout = 10_000) fun waitingGivesUpOnAHungMpvAndOnAClosedQueue() {
        hangTheCore()
        assertFalse(queue.postAndWait(100) { sent += "detach" })
        queue.close()
        assertFalse(queue.postAndWait(5_000) { sent += "attach" })
        assertEquals(emptyList<String>(), sent)
    }

    @Test(timeout = 10_000) fun aFailedControlDoesNotStopTheNext() {
        queue.post { throw IllegalStateException("mpv refused") }
        queue.post { sent += "play" }
        drain()
        assertEquals(listOf("play"), sent)
    }

    @Test(timeout = 10_000) fun onlyTheLatestOfTheWaitingLoadsRuns() {
        hangTheCore()
        queue.replaceFile { sent += "first" }
        queue.replaceFile { sent += "second" }
        coreAnswers.countDown()
        drain()
        assertEquals(listOf("second"), sent)
    }

    @Test(timeout = 10_000) fun waitsDoNotAddUpWhileMpvHangs() {
        hangTheCore()
        assertEquals("none", queue.ask(200, "none") { "answer" })
        val startedAt = System.nanoTime()
        repeat(20) { assertEquals("none", queue.ask(1_000, "none") { "answer" }) }
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt) < 900)
        coreAnswers.countDown()
        drain()
        assertEquals("answer", queue.ask(5_000, "none") { "answer" })
    }

    // A track list read off the UI thread: "no answer" would read as "no tracks".
    @Test(timeout = 10_000) fun aPatientReadStillWaitsAfterAnotherOneGaveUp() {
        hangTheCore()
        assertEquals("none", queue.ask(50, "none") { "answer" })
        var answer = ""
        val reader = thread { answer = queue.ask(60_000, "none", patient = true) { "answer" } }
        while (reader.isAlive && reader.state != Thread.State.TIMED_WAITING) Thread.sleep(5)
        assertTrue("Gave up without waiting", reader.isAlive)
        coreAnswers.countDown()
        reader.join(5_000)
        assertEquals("answer", answer)
    }

    // The thread that reads track lists serves the next player too.
    @Test(timeout = 5_000) fun closingLetsGoOfWhoeverWaits() {
        hangTheCore()
        var answer = ""
        val reader = thread { answer = queue.ask(60_000, "none", patient = true) { "answer" } }
        while (reader.state != Thread.State.TIMED_WAITING) Thread.sleep(5)
        queue.close()
        reader.join(2_000)
        assertFalse(reader.isAlive)
        assertEquals("none", answer)
        assertEquals("none", queue.ask(60_000, "none", patient = true) { "answer" })
    }

    @Test(timeout = 10_000) fun aCallThatRanOutOfTimeRunsBeforeALaterOne() {
        hangTheCore()
        assertFalse(queue.postAndWait(50) { sent += "detach" })
        queue.post { sent += "attach" }
        coreAnswers.countDown()
        drain()
        assertEquals(listOf("detach", "attach"), sent)
    }

    // A read inside a queued control would wait for itself.
    @Test(timeout = 10_000) fun waitingOnTheQueuesOwnThreadRunsAtOnce() {
        queue.post { sent += queue.ask(5_000, "none") { "answer" } }
        drain()
        assertEquals(listOf("answer"), sent)
    }

    @Test(timeout = 10_000) fun closingDropsWhatWaitsAndReturnsWhileMpvHangs() {
        val worker = hangTheCoreForGood()
        queue.post { sent += "pause" }
        queue.close { sent += "teardown" }
        queue.post { sent += "play" }
        assertEquals(emptyList<String>(), sent)
        coreAnswers.countDown()
        assertEndsWithOnly("teardown", worker)
    }

    // The embedded player is stopped by destroy() and again as its view goes away.
    @Test(timeout = 10_000) fun closingAgainKeepsTheTeardown() {
        val worker = hangTheCoreForGood()
        queue.close { sent += "teardown" }
        queue.close()
        queue.close { sent += "another" }
        coreAnswers.countDown()
        assertEndsWithOnly("teardown", worker)
    }

    /** As [hangTheCore], in native code, which does not see the interrupt of a shutdown. */
    private fun hangTheCoreForGood(): Thread {
        val entered = CountDownLatch(1)
        lateinit var worker: Thread
        queue.post {
            worker = Thread.currentThread()
            entered.countDown()
            while (coreAnswers.count > 0) runCatching { coreAnswers.await() }
        }
        assertTrue(entered.await(5, TimeUnit.SECONDS))
        return worker
    }

    /** A closed queue's thread ends once nothing is left to run. */
    private fun assertEndsWithOnly(call: String, worker: Thread) {
        worker.join(5_000)
        assertFalse(worker.isAlive)
        assertEquals(listOf(call), sent)
    }
}
