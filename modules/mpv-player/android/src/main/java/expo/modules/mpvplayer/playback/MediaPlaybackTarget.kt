package expo.modules.mpvplayer.playback

import android.media.AudioAttributes

/**
 * What a player exposes to [MediaPlaybackController]: its state for the
 * media session and notification, and the commands that come back from the
 * lock screen, the notification, headphones and audio focus.
 *
 * Both Android players implement it: the embedded JS-route MpvPlayerView and
 * the fully native player (through PlayerViewModel).
 */
interface MediaPlaybackTarget {
    val isPlaying: Boolean
    val isBuffering: Boolean
    val positionSeconds: Double
    val durationSeconds: Double
    val playbackSpeed: Double
    val nowPlaying: NowPlayingInfo?

    /**
     * A network stream also needs the Wi-Fi radio kept awake while the screen
     * is off; a downloaded file only needs the CPU.
     */
    val isNetworkSource: Boolean

    /**
     * How far fast forward and rewind go from the session and notification: the
     * user's skip settings where the player has them.
     */
    val seekForwardSeconds: Double get() = 30.0
    val seekBackSeconds: Double get() = 10.0

    /**
     * A live stream cannot be sought: no seek, fast forward, rewind or restart
     * is offered for it, so a headset cannot jump past the live edge or back
     * to the start of the stream.
     */
    val canSeek: Boolean get() = true

    val canSkipToNext: Boolean get() = false

    /** Previous restarts the item when solo, so it is offered by default. */
    val canSkipToPrevious: Boolean get() = true

    /**
     * Music goes on when the app is swiped away: the service stays and the
     * player is told nothing. A video pauses (or ends itself) instead.
     */
    val keepsServiceAfterTaskRemoved: Boolean get() = false

    /**
     * Jump back and forward by [seekBackSeconds] and [seekForwardSeconds] as
     * session custom actions, which Android 13+ draws beside play and pause.
     */
    val jumpControls: Boolean get() = false

    /**
     * Music: the notification shows previous and next where a video or a book has rewind and fast
     * forward. Android 12 and older only, later versions draw the session's own actions.
     */
    val trackControls: Boolean get() = false

    /** What the audio focus request says is playing. */
    val focusContentType: Int get() = AudioAttributes.CONTENT_TYPE_MOVIE

    /**
     * A pause asked of the target that [isPlaying] does not show yet. The controller waits for it rather than ask
     * for the focus back for a state from before the pause. False when the target cannot tell.
     */
    val pauseInFlight: Boolean get() = false

    fun play()
    fun pause()

    /**
     * Pause for something the user did not press: headphones unplugged,
     * another app took audio focus. Defaults to [pause].
     */
    fun pauseForInterruption() = pause()

    /**
     * Pause because a play could not get the audio focus: a call holds it.
     * Defaults to [pauseForInterruption].
     */
    fun pauseForRefusedFocus() = pauseForInterruption()

    /** The focus came back after a transient loss (a call ended). */
    fun resumeAfterInterruption() {}

    fun seekTo(seconds: Double)
    fun seekBy(seconds: Double)
    fun skipToNext() {}
    fun skipToPrevious() = seekTo(0.0)
    fun stop() {}

    /** Lower the volume for a transient duck; null restores it. */
    fun duck(percent: Int?) {}

    /** The user swiped the app away from recents. Defaults to [pause]. */
    fun onTaskRemoved() = pause()
}

data class NowPlayingInfo(
    val title: String,
    val subtitle: String? = null,
    val album: String? = null,
    val artworkUri: String? = null,
    val artworkHeaders: Map<String, String>? = null,
)
