package expo.modules.mpvplayer

import expo.modules.mpvplayer.nativeplayer.PlayerConstants

/**
 * Bounds what an exact start adds to the wait for the first image.
 *
 * An exact start decodes from the keyframe before its position, which on a slow network or with
 * keyframes far apart takes many seconds. Past [PlayerConstants.EXACT_START_FALLBACK_MS] the film
 * starts on that keyframe instead. Counted from the seek, once the file is open: a slow server
 * takes that time either way.
 *
 * [arm] and the scheduled task run on the main thread, [onSeekStarted] on mpv's event thread, and
 * [cancel] on either.
 */
internal class MpvStartFallback(
    private val schedule: (task: Runnable, delayMs: Long) -> Unit,
    private val unschedule: (task: Runnable) -> Unit,
    private val seekToKeyframe: (seconds: Double) -> Unit,
) {
    // The start waiting for its image, or null.
    private var position: Double? = null
    private var task: Runnable? = null

    val isArmed: Boolean
        @Synchronized get() = position != null

    /** A load: [startPosition] is where it was asked to start. */
    @Synchronized fun arm(startPosition: Double?) {
        cancel()
        position = startPosition?.takeIf { it > 0 }
    }

    /** mpv began a seek in the loaded file: its start's, while one is waiting. */
    @Synchronized fun onSeekStarted() {
        if (position == null || task != null) return
        val due = object : Runnable {
            override fun run() {
                takeIfDue(this)?.let(seekToKeyframe)
            }
        }
        task = due
        schedule(due, PlayerConstants.EXACT_START_FALLBACK_MS)
    }

    /** The first image came, or something else decides the position now. */
    @Synchronized fun cancel() {
        task?.let(unschedule)
        task = null
        position = null
    }

    // The task may already be off the queue when it is cancelled, so it checks that it still counts.
    @Synchronized private fun takeIfDue(due: Runnable): Double? {
        if (task !== due) return null
        return position.also {
            task = null
            position = null
        }
    }
}
