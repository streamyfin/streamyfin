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
 * Audio never waits: [tryClaim] takes mpv only when no player holds it or waits
 * for it, and a player's claim preempts it (the audio engine stops, then
 * releases), so starting a video stops the music and the music never plays over
 * a video. A preview is silent: it runs beside the audio.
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
    private var audioClaim: Claim? = null
    private val pendingClaims = mutableListOf<Claim>()

    val owner: Owner
        @Synchronized get() = (currentClaim ?: audioClaim)?.owner ?: Owner.NONE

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
        val preempts = mutableListOf<() -> Unit>()
        val acquired = synchronized(this) {
            val claim = Claim(owner, token, onPreempted, onAcquired)
            if (claim.isPreview) {
                pendingClaims.add(claim)
            } else {
                // Behind every claim that is not a preview, ahead of the previews after them.
                pendingClaims.add(pendingClaims.indexOfLast { !it.isPreview } + 1, claim)
                currentClaim?.takeIf { it.isPreview }?.onPreempted?.let(preempts::add)
                audioClaim?.takeIf { !it.audioPreempted }?.let {
                    it.audioPreempted = true
                    it.onPreempted?.let(preempts::add)
                }
            }
            nextClaim()
        }

        acquired?.onAcquired?.invoke()
        preempts.forEach { it() }
    }

    /** For audio: false at once when a player holds mpv or waits for it, never queued. */
    fun tryClaim(owner: Owner, token: Any, onPreempted: () -> Unit): Boolean = synchronized(this) {
        val player = currentClaim?.isPreview == false || pendingClaims.any { !it.isPreview }
        if (audioClaim != null || player) return false
        audioClaim = Claim(owner, token, onPreempted) {}
        true
    }

    fun cancel(token: Any) {
        val acquired = synchronized(this) {
            pendingClaims.removeAll { it.token === token }
            nextClaim()
        }
        acquired?.onAcquired?.invoke()
    }

    fun release(token: Any) {
        val acquired = synchronized(this) {
            when {
                currentClaim?.token === token -> currentClaim = null
                audioClaim?.token === token -> audioClaim = null
                else -> return
            }
            nextClaim()
        }
        acquired?.onAcquired?.invoke()
    }

    /** The first claim waiting, once nothing it cannot run beside is left; a player waits for the audio too. */
    private fun nextClaim(): Claim? {
        val next = pendingClaims.firstOrNull() ?: return null
        if (currentClaim != null || (audioClaim != null && !next.isPreview)) return null
        currentClaim = next
        return pendingClaims.removeAt(0)
    }
}
