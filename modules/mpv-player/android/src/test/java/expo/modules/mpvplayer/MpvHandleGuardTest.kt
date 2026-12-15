package expo.modules.mpvplayer

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.Assert.*
import org.junit.Test

class MpvHandleGuardTest {
    private val guard = MpvHandleGuard()
    private var destroys = 0

    @Test fun aCallAfterDestroyNeverReachesTheFreedHandle() {
        guard.destroy { destroys++ }
        var reached = false
        assertEquals("destroyed", guard.use("destroyed") { reached = true; "native" })
        assertFalse(reached)
    }

    @Test fun theHandleIsFreedOnce() {
        assertTrue(guard.destroy { destroys++ })
        assertFalse(guard.destroy { destroys++ })
        assertEquals(1, destroys)
    }

    // A worker read the handle before the teardown nulled it and is still in mpv.
    @Test fun destroyWaitsForACallInFlight() {
        val inCall = CountDownLatch(1)
        val leaveCall = CountDownLatch(1)
        val worker = thread(isDaemon = true) { guard.use(Unit) { inCall.countDown(); leaveCall.await() } }
        try {
            assertTrue(inCall.await(1, TimeUnit.SECONDS))
            val teardown = thread(isDaemon = true) { guard.destroy { destroys++ } }
            teardown.join(200)
            assertEquals("freed under a call in flight", 0, destroys)

            leaveCall.countDown()
            teardown.join(1000)
            assertEquals(1, destroys)
        } finally {
            leaveCall.countDown()
            worker.join(1000)
        }
    }

    // libmpv's destroy joins its event thread, and an event callback can still be
    // calling into the handle: that call has to return instead of waiting on destroy.
    @Test fun aCallMadeWhileTheHandleIsBeingFreedDoesNotDeadlock() {
        var answer: String? = null
        guard.destroy {
            val eventThread = thread(isDaemon = true) { answer = guard.use("destroyed") { "native" } }
            eventThread.join(1000)
            assertFalse("event thread stuck", eventThread.isAlive)
        }
        assertEquals("destroyed", answer)
    }
}
