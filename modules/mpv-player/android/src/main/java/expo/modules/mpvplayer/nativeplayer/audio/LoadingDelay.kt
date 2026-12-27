package expo.modules.mpvplayer.nativeplayer.audio

import expo.modules.mpvplayer.nativeplayer.PlayerConstants

/**
 * Whether a load shows on the audio screen: once it has lasted AUDIO_LOADING_DELAY_MS, until it ends. The next track
 * loads for a moment, and the bar greyed out for that moment blinked. What a load refuses (a seek), it refuses at once:
 * this is only what is drawn. [schedule] runs an action after a delay and hands back its cancel (mainLooperSchedule);
 * [onShown] when the delay runs out: [shows] changes by itself then, and only then. Main thread only. Twin:
 * LoadingDelay.swift.
 */
class LoadingDelay(
    private val schedule: (delayMs: Long, action: () -> Unit) -> (() -> Unit),
    private val onShown: () -> Unit,
) {
    var shows = false
        private set
    private var loading = false
    private var cancel: (() -> Unit)? = null

    fun update(loading: Boolean) {
        if (loading == this.loading) return
        this.loading = loading
        close()
        shows = false
        if (!loading) return
        cancel = schedule(PlayerConstants.AUDIO_LOADING_DELAY_MS) {
            cancel = null
            shows = true
            onShown()
        }
    }

    /** The screen closes: nothing shows after it. */
    fun close() {
        cancel?.invoke()
        cancel = null
    }
}
