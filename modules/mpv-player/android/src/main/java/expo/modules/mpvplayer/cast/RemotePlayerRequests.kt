package expo.modules.mpvplayer.cast

import android.os.SystemClock
import androidx.annotation.VisibleForTesting

/**
 * Asks JS for the remote player from outside its screens: the Cast notification, through
 * [RemotePlayerLaunchActivity], and the local player's Remote. A request made while no module listens (the app
 * starting from the notification, a JS reload) is kept for the next mount; the event and the mount both take it
 * through [consume], so only one of them opens the player.
 */
object RemotePlayerRequests {
    /** Milliseconds, counting deep sleep: a request kept while the phone slept is as old as it looks. */
    @VisibleForTesting
    internal var clock: () -> Long = { SystemClock.elapsedRealtime() }

    private var requestedAt: Long? = null
    private var listener: (() -> Unit)? = null

    fun request() {
        // Kept before it is announced: the listener's own consume() finds it.
        val heard = synchronized(this) {
            requestedAt = clock()
            listener
        }
        heard?.invoke()
    }

    /**
     * How long ago the kept request was made, in ms, once; null when none is kept. JS counts its wait from the
     * request: one kept while no JS listened has waited already.
     */
    @Synchronized
    fun consume(): Long? {
        val at = requestedAt ?: return null
        requestedAt = null
        return (clock() - at).coerceAtLeast(0L)
    }

    /** The module of the JS instance in place; the remover leaves a later module's listener alone. */
    @Synchronized
    fun listen(listener: () -> Unit): () -> Unit {
        this.listener = listener
        return {
            synchronized(this) {
                if (this.listener === listener) this.listener = null
            }
        }
    }
}
