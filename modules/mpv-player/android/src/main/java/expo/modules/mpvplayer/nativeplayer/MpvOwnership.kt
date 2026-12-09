package expo.modules.mpvplayer.nativeplayer

import java.util.ArrayDeque

/**
 * Process-global ownership registry for libmpv renderers.
 *
 * A renderer keeps its token until asynchronous decoder teardown completes.
 * Replacement renderers wait for that release instead of overlapping native
 * handles or failing during rapid navigation.
 *
 * Audio never waits: [tryClaim] takes mpv only when nobody holds it, and a
 * video claim preempts it (the audio engine stops, then releases), so starting
 * a video stops the music and the music never plays over a video.
 */
object MpvOwnership {
    enum class Owner {
        NONE,
        EMBEDDED_VIEW,
        NATIVE_SESSION,
        AUDIO,
    }

    private class Claim(
        val owner: Owner,
        val token: Any,
        val onPreempt: (() -> Unit)?,
        val onAcquired: () -> Unit,
    ) {
        var preempted = false
    }

    private var currentClaim: Claim? = null
    private val pendingClaims = ArrayDeque<Claim>()

    val owner: Owner
        @Synchronized get() = currentClaim?.owner ?: Owner.NONE

    /**
     * Waits for mpv, then runs [onAcquired]. A holder that can give mpv up
     * ([onPreempt] set) is asked to, once, when a claim queues behind it.
     */
    fun claim(owner: Owner, token: Any, onPreempt: (() -> Unit)? = null, onAcquired: () -> Unit) {
        var preempt: (() -> Unit)? = null
        val acquired = synchronized(this) {
            val claim = Claim(owner, token, onPreempt, onAcquired)
            val current = currentClaim
            if (current == null) {
                currentClaim = claim
                true
            } else {
                pendingClaims.addLast(claim)
                if (current.onPreempt != null && !current.preempted) {
                    current.preempted = true
                    preempt = current.onPreempt
                }
                false
            }
        }

        if (acquired) onAcquired()
        preempt?.invoke()
    }

    /** For audio: false at once when a video holds mpv, never queued. */
    fun tryClaim(owner: Owner, token: Any, onPreempt: () -> Unit): Boolean = synchronized(this) {
        if (currentClaim != null) return false
        currentClaim = Claim(owner, token, onPreempt) {}
        true
    }

    @Synchronized
    fun cancel(token: Any) {
        pendingClaims.removeAll { it.token === token }
    }

    fun release(token: Any) {
        val nextClaim = synchronized(this) {
            val current = currentClaim
            if (current?.token !== token) return

            val next = pendingClaims.pollFirst()
            currentClaim = next
            next
        }

        nextClaim?.onAcquired?.invoke()
    }
}
