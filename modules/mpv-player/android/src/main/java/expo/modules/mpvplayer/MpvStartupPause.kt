package expo.modules.mpvplayer

/**
 * A play or pause asked for before the first file is loaded, applied after that load's autoplay.
 *
 * mpv is created after the CA export, and its owner loads the file once mpv and the surface
 * are both ready, then autoplays in the same main-thread turn. A pause asked for before that,
 * while the export ran or while the surface was gone, had no file to act on and the autoplay
 * undid it. It is held instead, and the first load posts it behind the autoplay.
 */
internal class MpvStartupPause {
    private var beforeFirstLoad = false
    private var held: Boolean? = null
    // Bumped by every start, stop and newer call, so a posted call that is no longer the latest is dropped.
    private var generation = 0L
    // The thread whose load posted the held call, until that call runs or is dropped.
    private var loadThread: Thread? = null
    // The last call that reached mpv, the held one once applied. Set on the calling thread, unlike
    // mpv's pause property, which its event thread reports later.
    private var lastRequest: Boolean? = null

    /** Whether the last call that reached mpv was a pause; null when none did since the stop. */
    val lastRequestPaused: Boolean?
        @Synchronized get() = lastRequest

    /** A new start: calls are held until its first load. */
    @Synchronized fun started() {
        generation++
        held = null
        beforeFirstLoad = true
        loadThread = null
        lastRequest = null
    }

    /**
     * Keeps [paused] before the first load; false means the call goes to mpv now.
     *
     * Once the load posted the held call, a call from another thread is newer and drops it. The
     * load's own thread only makes the caller's autoplay in that time, as the held call is posted
     * at the front of its queue.
     */
    @Synchronized fun hold(paused: Boolean): Boolean {
        if (beforeFirstLoad) {
            held = paused
            return true
        }
        val waiting = loadThread
        if (waiting != null && waiting !== Thread.currentThread()) {
            generation++
            loadThread = null
        }
        lastRequest = paused
        return false
    }

    /** The first load since the start: the held call goes to [postFirst], to run right after the autoplay. */
    fun loaded(postFirst: (Runnable) -> Unit, apply: (paused: Boolean) -> Unit) {
        val paused: Boolean
        val loadGeneration: Long
        synchronized(this) {
            if (!beforeFirstLoad) return
            beforeFirstLoad = false
            paused = held ?: return
            held = null
            loadGeneration = generation
            loadThread = Thread.currentThread()
        }
        postFirst(Runnable {
            // Applied under the lock: a newer call from another thread lands before or after, never between.
            synchronized(this) {
                if (generation != loadGeneration) return@Runnable
                loadThread = null
                lastRequest = paused
                apply(paused)
            }
        })
    }

    /** A stop: nothing is held, and a call already posted is dropped. */
    @Synchronized fun clear() {
        generation++
        held = null
        beforeFirstLoad = false
        loadThread = null
        lastRequest = null
    }
}
