package expo.modules.mpvplayer

import android.util.Log
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Sends what the UI thread asks of one mpv instance to it, in order, on a thread of its own.
 *
 * Setting an mpv property or running a command waits for the player core, and the core can stop
 * answering for seconds, or for good when a TV's hardware decoder hangs. On the UI thread that
 * wait is an ANR.
 *
 * One queue per mpv instance: a call stuck in a hung instance never delays the next one's.
 */
internal class MpvControlQueue {
    @Volatile private var thread: Thread? = null

    // The thread ends when idle, so a queue nobody closes leaves none behind.
    private val worker = ThreadPoolExecutor(
        1, 1, IDLE_SECONDS, TimeUnit.SECONDS, LinkedBlockingQueue(),
        { task -> Thread(task, "mpv-controls").apply { isDaemon = true }.also { thread = it } },
        ThreadPoolExecutor.DiscardPolicy(),
    ).apply { allowCoreThreadTimeOut(true) }

    @Volatile private var file = 0L

    // Calls mpv is through with, and how many those were when a wait last ran out. While they are
    // the same, mpv has answered nothing since, and further waits would only add up.
    private val finished = AtomicLong()
    @Volatile private var finishedAtTimeout = -1L

    private val waiting = ConcurrentHashMap.newKeySet<CountDownLatch>()

    /** Runs [control] after what is already queued; dropped once [close] was called. */
    fun post(control: () -> Unit) {
        worker.execute {
            try {
                control()
            } catch (e: Exception) {
                Log.e(TAG, "mpv control failed: ${e.message}")
            }
            finished.incrementAndGet()
        }
    }

    /** As [post], for what only means something in the current file, like a seek. */
    fun postForFile(control: () -> Unit) {
        val queuedFor = file
        post { if (queuedFor == file) control() }
    }

    /**
     * Queues [load], which replaces the file. What [postForFile] or an earlier [replaceFile] still
     * has waiting is dropped. Called on one thread, the main one.
     */
    fun replaceFile(load: () -> Unit) {
        file++
        postForFile(load)
    }

    /** As [replaceFile], but to open the same file again: what waits for it still runs before. */
    fun reopenFile(load: () -> Unit) = postForFile(load)

    /**
     * As [post], but waits for [control], for [timeoutMs] at most: for a call the caller needs done
     * before it goes on, like taking a surface away from mpv. Returns whether it was done in time;
     * if not, it still runs when mpv answers, unless [close] comes first.
     *
     * After a wait ran out, the next ones do not wait until mpv answers something, unless [patient].
     */
    fun postAndWait(timeoutMs: Long, patient: Boolean = false, control: () -> Unit): Boolean {
        if (worker.isShutdown) return false
        if (Thread.currentThread() === thread) {
            control()
            return true
        }
        val released = CountDownLatch(1)
        val done = AtomicBoolean()
        waiting += released
        try {
            post {
                try {
                    control()
                } finally {
                    done.set(true)
                    released.countDown()
                }
            }
            // Closed before this was among the waiting ones: nobody would release it.
            if (worker.isShutdown) return done.get()
            val givenUp = !patient && finished.get() == finishedAtTimeout
            if (released.await(if (givenUp) 0 else timeoutMs, TimeUnit.MILLISECONDS)) return done.get()
            // Counted before the last look, so an answer in between is not taken for silence.
            val finishedNow = finished.get()
            if (done.get()) return true
            if (!patient) finishedAtTimeout = finishedNow
            return false
        } finally {
            waiting -= released
        }
    }

    /** What [read] returns, or [fallback] when it does not within [timeoutMs]. */
    fun <T> ask(timeoutMs: Long, fallback: T, patient: Boolean = false, read: () -> T): T {
        var answer = fallback
        // The latch orders the write before this read; a late answer is not looked at.
        return if (postAndWait(timeoutMs, patient) { answer = read() }) answer else fallback
    }

    /**
     * Drops what is waiting and takes nothing more. [last], if any, runs after the call in progress,
     * which is not waited for here. Whoever waits is let go. Only the first call counts: a second
     * one would drop the first one's [last]. Called on one thread, the main one.
     */
    fun close(last: (() -> Unit)? = null) {
        if (worker.isShutdown) return
        worker.queue.clear()
        last?.let(::post)
        worker.shutdown()
        waiting.forEach(CountDownLatch::countDown)
    }

    private companion object {
        const val TAG = "MpvControlQueue"
        const val IDLE_SECONDS = 5L
    }
}
