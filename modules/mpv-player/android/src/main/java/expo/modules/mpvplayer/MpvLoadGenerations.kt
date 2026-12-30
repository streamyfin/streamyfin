package expo.modules.mpvplayer

/**
 * Tells the file mpv is playing apart from the one the latest load() asked for.
 *
 * load() runs on the main thread and only asks mpv to replace the file. Until
 * mpv starts the new one, the time-pos, duration and paused clock delivered on
 * the event thread still describe the file being replaced, while JS reports
 * the first position after a swap at once, under the new item: one stale value
 * near the end of the old file marks the new item played. Mirror of the load
 * generations in the iOS renderer.
 *
 * A load replaced before mpv got to its file never starts, so a start is
 * matched to its load by the playlist entry mpv made for it, not by order.
 */
internal class MpvLoadGenerations {
    private val lock = Any()
    // Loads whose file mpv has not started yet, oldest first: entry id (null
    // when it could not be read) to generation.
    private val pending = ArrayDeque<Pair<Long?, Long>>()
    @Volatile private var requested = 0L
    // The load between open() and queue(), on its way into mpv; 0 for none.
    private var underWay = 0L
    // Loads up to this one went to an mpv instance that was torn down.
    private var discarded = 0L
    @Volatile private var active = 0L
    // The generation whose file mpv started and has not dropped since; 0 for none.
    private var started = 0L

    /** Main thread, as load() starts. */
    fun begin(): Long = synchronized(lock) { ++requested }

    /**
     * As the load of [generation] is handed to mpv. Later than [begin], which may have run for a
     * newer load already: a start in between must not count for that one.
     */
    fun open(generation: Long) {
        synchronized(lock) { if (generation > discarded) underWay = generation }
    }

    /** Once loadfile has made the playlist entry of [generation]. */
    fun queue(generation: Long, entryId: Long?) {
        synchronized(lock) {
            if (generation <= discarded) return@synchronized
            underWay = 0L
            // Its file already started, before this call (onStartFile).
            if (generation == active) return@synchronized
            pending.addLast(entryId to generation)
        }
    }

    /**
     * Event thread, at MPV_EVENT_START_FILE, with the entry mpv is playing:
     * null once mpv no longer plays the file that started, because a newer
     * load took it out of the playlist or because mpv already dropped it. A
     * 401 is answered in a few ms, before the event thread reads the playlist.
     * Returns whether a load became current.
     */
    fun onStartFile(entryId: Long?): Boolean = synchronized(lock) {
        // No load waiting: no other file was due to start, so this is the file
        // of the load() still on its way to queue(). Made current now, so that
        // the idle of a drop that also beats queue() is reported.
        if (pending.isEmpty() && underWay != 0L) return@synchronized activateUnderWay()
        if (entryId == null) {
            // With the latest load the only one waiting, no other file can have
            // started: the dropped file was its own, and onIdle reports it.
            // A newer load waiting, or begun, means it replaced that file. With
            // an older load still waiting, the start may be that load's file,
            // replaced: not a drop either, so a fast failure right after a load
            // whose file never started still spins (libmpv 1.1 passes the end
            // reason to eventEndFile, but MpvEventForwarder does not forward it).
            if (pending.size != 1 || pending.first().second != requested) return@synchronized false
            activateAt(0)
            return@synchronized true
        }
        // A load whose entry id could not be read falls back to order, so it
        // still becomes current instead of holding every position back.
        val index = pending.indexOfFirst { it.first == entryId }.takeIf { it >= 0 }
            ?: pending.indexOfFirst { it.first == null }
        if (index >= 0) {
            activateAt(index)
            return@synchronized true
        }
        // An entry no waiting load made is the one the load() on its way to
        // queue() just made: mpv got to it before the replaced loads still
        // waiting. Made current now for the same reason as above.
        if (underWay == 0L) return@synchronized false
        activateUnderWay()
    }

    private fun activateUnderWay(): Boolean {
        active = underWay
        started = underWay
        // Every load still waiting was queued before it, so it replaced them.
        pending.clear()
        return true
    }

    private fun activateAt(index: Int) {
        active = pending[index].second
        started = active
        // The loads queued before it were replaced before mpv got to their file.
        repeat(index + 1) { pending.removeFirst() }
    }

    /**
     * Event thread, at MPV_EVENT_IDLE: the latest load's generation when mpv
     * dropped its file, once, else null.
     *
     * mpv goes idle only when nothing is left to play. With keep-open=always
     * the end of a file pauses instead, and the idle of the stop load() sends
     * comes before the new file starts. So mpv going idle once the latest
     * load's file started means it gave that file up: it could not open it,
     * or found nothing to play in it. libmpv 1.0 passes no END_FILE reason,
     * and libmpv 1.1 sends END_FILE elsewhere: the idle shows a failed load
     * under both. mpv marks MPV_EVENT_IDLE deprecated but still sends it to
     * every client in 0.41 and 0.42; check it again on an mpv upgrade.
     */
    fun onIdle(): Long? = synchronized(lock) {
        val dropped = started.takeIf { it != 0L && it == requested }
        started = 0L
        dropped
    }

    /** Teardown: nothing is current until the next load's file starts. */
    fun reset() {
        synchronized(lock) {
            pending.clear()
            discarded = requested
            underWay = 0L
            active = 0
            started = 0L
        }
    }

    /** The current file's generation, or null while a load waits for its file. */
    val current: Long?
        get() = active.takeIf { it == requested }

    /**
     * Runs [action] if the value or event it handles belongs to the file the
     * latest load() asked for, and returns that file's generation, or null.
     * Atomic with [begin]: what was read before a load cannot land after it, in
     * the cache that load seeded or on the start it armed. [begin] waits on the
     * main thread meanwhile, so [action] must not call mpv.
     */
    fun ifCurrent(action: () -> Unit): Long? = synchronized(lock) { current?.also { action() } }

    /**
     * As [ifCurrent], but only while [generation] is the current one: an event handler that waited
     * for mpv may come back to another file, or to another mpv. Returns whether [action] ran.
     */
    fun ifStillCurrent(generation: Long, action: () -> Unit): Boolean = synchronized(lock) {
        (current == generation).also { if (it) action() }
    }

    /** Main thread: whether nothing was loaded since [generation] was current. */
    fun isLatest(generation: Long): Boolean = generation == requested
}
