package expo.modules.mpvplayer

/** What tearing a player's mpv down does to its handle. [MPVLib] is the real one. */
interface MpvTeardownHandle {
    fun setOptionString(name: String, value: String): Int
    fun command(cmd: Array<String>)
    fun removeObserver(observer: MPVLib.EventObserver)
    fun detachSurface()
    fun destroy()
}

/**
 * Tears one player's mpv down, on a background thread, and frees it.
 *
 * [release] hands the player slot on (the offscreen sink, the mpv ownership) once mpv no
 * longer renders into the surface, BEFORE the handle is destroyed: a destroy that hangs
 * costs that one handle, as every handle cost before, never the next player.
 */
internal fun tearDownMpv(
    handle: MpvTeardownHandle,
    observer: MPVLib.EventObserver,
    release: () -> Unit,
    logError: (String) -> Unit,
) {
    // Drop force-window BEFORE issuing stop. With keep-open=always +
    // force-window=yes, mpv tears down the decoder at stop time but
    // tries to keep the VO alive — which fires an internal
    // video-reconfig. On libmpv 1.0's gpu-next/android backend that
    // reconfig path crashes with "Missing surface pointer" because we
    // detach the Surface below before mpv's worker reaches the
    // reconfig step (command() is async). Setting force-window=no
    // first makes mpv tear VO down cleanly instead of attempting a
    // doomed re-init, eliminating the fatal VO error and the
    // "playback won't restart" aftermath.
    try {
        handle.setOptionString("force-window", "no")
    } catch (e: Exception) {
        logError("Error clearing force-window: ${e.message}")
    }
    try {
        // Stop playback — flushes demuxer queue and signals MediaCodec
        // to release its hardware decoders.
        handle.command(arrayOf("stop"))
    } catch (e: Exception) {
        logError("Error stopping mpv playback: ${e.message}")
    }
    try {
        handle.removeObserver(observer)
    } catch (e: Exception) {
        logError("Error removing mpv observer: ${e.message}")
    }
    try {
        handle.detachSurface()
    } catch (e: Exception) {
        logError("Error detaching mpv surface: ${e.message}")
    } finally {
        release()
    }
    try {
        // Without it the native side keeps the handle, with its mpv core,
        // threads and font caches, until the process ends.
        handle.destroy()
    } catch (e: Exception) {
        logError("Error destroying mpv: ${e.message}")
    }
}
