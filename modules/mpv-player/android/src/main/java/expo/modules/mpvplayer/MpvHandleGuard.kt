package expo.modules.mpvplayer

import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.read
import kotlin.concurrent.write

/**
 * Keeps calls into one mpv handle from crossing its destroy.
 *
 * libmpv frees the native instance in `destroy()` while the Java object keeps
 * its address, so a call that reads the handle on one thread while the
 * teardown destroys it on another dereferences freed memory. Calls share a
 * read lock; [destroy] takes the write lock only to mark the handle
 * destroyed, which waits for the calls in flight. The native destroy runs
 * after the lock is released: it joins mpv's event thread, and an event
 * callback calling in then gets the no-op answer instead of a deadlock.
 */
internal class MpvHandleGuard {
    private val lock = ReentrantReadWriteLock()
    private var destroyed = false

    /** [call] on the live handle, or [ifDestroyed] without touching it. */
    fun <T> use(ifDestroyed: T, call: () -> T): T =
        lock.read { if (destroyed) ifDestroyed else call() }

    /** Runs [destroy] once no call is in flight; false when it already ran. */
    fun destroy(destroy: () -> Unit): Boolean {
        val first = lock.write {
            (!destroyed).also { destroyed = true }
        }
        if (first) destroy()
        return first
    }
}
