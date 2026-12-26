package expo.modules.mpvplayer.playback

import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * A book on the lock screen jumps back and forward by the user's seconds, where music shows
 * previous and next. Android 13+ draws the session's custom actions next to play and pause.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SessionJumpActionsTest {
    private class Target(override val jumpControls: Boolean) : MediaPlaybackTarget {
        val seeks = mutableListOf<Double>()
        override val isPlaying = true
        override val isBuffering = false
        override val positionSeconds = 0.0
        override val durationSeconds = 0.0
        override val playbackSpeed = 1.0
        override val nowPlaying: NowPlayingInfo? = null
        override val isNetworkSource = false
        override val seekBackSeconds = 15.0
        override val seekForwardSeconds = 45.0
        override fun play() {}
        override fun pause() {}
        override fun seekTo(seconds: Double) {}
        override fun seekBy(seconds: Double) {
            seeks += seconds
        }
    }

    private val app = RuntimeEnvironment.getApplication()

    @Test
    fun jumpControlsPublishTwoCustomActions() {
        val target = Target(jumpControls = true)
        val controller = MediaPlaybackController(app, target, "Test")

        val actions = controller.buildPlaybackState().customActions

        assertEquals(2, actions.size)
        actions.forEach { controller.handleCustomAction(it.action) }
        assertEquals(listOf(-15.0, 45.0), target.seeks)
    }

    @Test
    fun aVideoPublishesNoCustomAction() {
        val controller = MediaPlaybackController(app, Target(jumpControls = false), "Test")

        assertEquals(0, controller.buildPlaybackState().customActions.size)
    }
}
