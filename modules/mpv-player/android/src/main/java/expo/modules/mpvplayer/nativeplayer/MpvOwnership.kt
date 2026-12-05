package expo.modules.mpvplayer.nativeplayer

/**
 * Process-global ownership registry for libmpv renderers.
 *
 * A renderer keeps its token until asynchronous decoder teardown completes.
 * Replacement renderers wait for that release instead of overlapping native
 * handles or failing during rapid navigation.
 *
 * The native player comes before a preview: it is what the viewer asked for (a
 * remote Play, a group starting), where the preview is a decorative clip (the
 * subtitle preview in Settings). A preview is an embedded view's claim that
 * offers a way to give the renderer up. The native player's claim goes ahead of
 * the previews waiting and asks the preview holding the renderer to stop.
 * Without that, a preview on a screen under the player held it for as long as
 * that screen stayed, and the player never started. Every other claim, the JS
 * player's film among them, keeps its turn and is never asked to stop.
 */
object MpvOwnership {
    enum class Owner {
        NONE,
        EMBEDDED_VIEW,
        NATIVE_SESSION,
    }

    private data class Claim(
        val owner: Owner,
        val token: Any,
        val onPreempted: (() -> Unit)?,
        val onAcquired: () -> Unit,
    ) {
        val isPreview: Boolean get() = owner == Owner.EMBEDDED_VIEW && onPreempted != null
    }

    private var currentClaim: Claim? = null
    private val pendingClaims = mutableListOf<Claim>()

    val owner: Owner
        @Synchronized get() = currentClaim?.owner ?: Owner.NONE

    /**
     * [onPreempted] makes an embedded view's claim a preview: it runs when a
     * native player wants the renderer this claim holds, and the view stops its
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
            if (owner == Owner.NATIVE_SESSION) {
                // Behind every claim that is not a preview, ahead of the previews after them.
                pendingClaims.add(pendingClaims.indexOfLast { !it.isPreview } + 1, claim)
                if (current.isPreview) preempt = current.onPreempted
            } else {
                pendingClaims.add(claim)
            }
            false
        }

        if (acquired) onAcquired()
        preempt?.invoke()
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
