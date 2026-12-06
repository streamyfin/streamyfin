package expo.modules.mpvplayer

/**
 * A play or pause asked for before the first file is loaded, applied after that load's autoplay.
 *
 * mpv is created after the CA export, and its owner loads the file once mpv and the surface
 * are both ready, then autoplays in the same main-thread turn. A pause asked for before that,
 * while the export ran or while the surface was gone, had no file to act on and the autoplay
 * undid it. It is held instead, and posted behind the autoplay by the first load.
 */
internal class MpvStartupPause {
    private var beforeFirstLoad = false
    private var held: Boolean? = null
    // Bumped by every start and stop, so a posted call from an older start is dropped.
    private var generation = 0L

    /** A new start: calls are held until its first load. */
    @Synchronized fun started() {
        generation++
        held = null
        beforeFirstLoad = true
    }

    /** Keeps [paused] before the first load; false means the call goes to mpv now. */
    @Synchronized fun hold(paused: Boolean): Boolean {
        if (!beforeFirstLoad) return false
        held = paused
        return true
    }

    /** The first load since the start: the held call goes to [post], to run after the autoplay. */
    fun loaded(post: (Runnable) -> Unit, apply: (paused: Boolean) -> Unit) {
        val paused: Boolean
        val loadGeneration: Long
        synchronized(this) {
            if (!beforeFirstLoad) return
            beforeFirstLoad = false
            paused = held ?: return
            held = null
            loadGeneration = generation
        }
        post(Runnable {
            if (synchronized(this) { generation == loadGeneration }) apply(paused)
        })
    }

    /** A stop: nothing is held, and a call already posted is dropped. */
    @Synchronized fun clear() {
        generation++
        held = null
        beforeFirstLoad = false
    }
}
