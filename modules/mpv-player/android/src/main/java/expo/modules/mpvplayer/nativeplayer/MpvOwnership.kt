package expo.modules.mpvplayer.nativeplayer

/**
 * Process-global ownership registry for libmpv renderers.
 *
 * A renderer keeps its token until asynchronous decoder teardown completes.
 * Replacement renderers wait for that release instead of overlapping native
 * handles or failing during rapid navigation.
 *
 * A player comes before a preview: the native player, or a film in the JS
 * player, is what the viewer asked for (a remote Play, a group starting), where
 * the preview is a decorative clip (the subtitle preview in Settings). A preview
 * is an embedded view's claim that offers a way to give the renderer up. A
 * player's claim goes ahead of the previews waiting and asks the preview holding
 * the renderer to stop. Without that, a preview on a screen under the player
 * held it for as long as that screen stayed, and the player never started. A
 * player is never asked to stop, and keeps its turn behind the players before it.
 *
 * Audio never waits: [tryClaim] takes mpv only when nobody holds it, and any
 * claim preempts it (the audio engine stops, then releases), so starting a
 * video stops the music and the music never plays over a video.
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
        val onPreempted: (() -> Unit)?,
        val onAcquired: () -> Unit,
    ) {
        val isPreview: Boolean get() = owner == Owner.EMBEDDED_VIEW && onPreempted != null

        // The audio engine is asked once: its stop already releases the token.
        var audioPreempted = false
    }

    private var currentClaim: Claim? = null
    private val pendingClaims = mutableListOf<Claim>()

    val owner: Owner
        @Synchronized get() = currentClaim?.owner ?: Owner.NONE

    /**
     * [onPreempted] makes an embedded view's claim a preview: it runs when a
     * player wants the renderer this claim holds, and the view stops its
     * renderer, which releases the token. A claim without it is never asked.
     */
    fun claim(
        owner: Owner,
        token: Any,
        onPreempted: (() -> Unit)? = null,
        onAcquired: () -> Unit,
    ) {
        var preempt: (() -> Unit)? = null
        val acquired = synchronized(this) {
            val claim = Claim(owner, token, onPreempted, onAcquired)
            val current = currentClaim
            if (current == null) {
                currentClaim = claim
                return@synchronized true
            }
            if (!claim.isPreview) {
                // Behind every claim that is not a preview, ahead of the previews after them.
                pendingClaims.add(pendingClaims.indexOfLast { !it.isPreview } + 1, claim)
                if (current.isPreview) preempt = current.onPreempted
            } else {
                pendingClaims.add(claim)
            }
            if (current.owner == Owner.AUDIO && !current.audioPreempted) {
                current.audioPreempted = true
                preempt = current.onPreempted
            }
            false
        }

        if (acquired) onAcquired()
        preempt?.invoke()
    }

    /** For audio: false at once when anything holds mpv, never queued. */
    fun tryClaim(owner: Owner, token: Any, onPreempted: () -> Unit): Boolean = synchronized(this) {
        if (currentClaim != null) return false
        currentClaim = Claim(owner, token, onPreempted) {}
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

            val next = pendingClaims.removeFirstOrNull()
            currentClaim = next
            next
        }

        nextClaim?.onAcquired?.invoke()
    }
}
