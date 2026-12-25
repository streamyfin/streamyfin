package expo.modules.mpvplayer.playback

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The buttons of the notification itself, which Android 12 and older show. Music got a video's:
 * rewind and fast forward, with no way to change track.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NotificationActionsTest {
    private class Target(override val trackControls: Boolean) : MediaPlaybackTarget {
        val commands = mutableListOf<String>()
        override val isPlaying = true
        override val isBuffering = false
        override val positionSeconds = 0.0
        override val durationSeconds = 0.0
        override val playbackSpeed = 1.0
        override val nowPlaying: NowPlayingInfo? = null
        override val isNetworkSource = false
        // A video has a next episode as well: that alone does not make its buttons change tracks.
        override val canSkipToNext = true
        override fun play() {}
        override fun pause() {
            commands += "pause"
        }
        override fun seekTo(seconds: Double) {}
        override fun seekBy(seconds: Double) {
            commands += "seekBy $seconds"
        }
        override fun skipToNext() {
            commands += "next"
        }
        override fun skipToPrevious() {
            commands += "previous"
        }
    }

    @After
    fun forget() = PlaybackLabels.set(emptyMap())

    private val app = RuntimeEnvironment.getApplication()

    /** The titles shown, and what pressing each one does. */
    private fun press(target: Target): List<String> {
        val controller = MediaPlaybackController(app, target, "Test")
        val actions = controller.buildNotification(app).actions
        actions.forEach { controller.handleAction(shadowOf(it.actionIntent).savedIntent.action) }
        return actions.map { it.title.toString() }
    }

    @Test
    fun musicChangesTracks() {
        val target = Target(trackControls = true)
        assertEquals(listOf("Previous track", "Pause", "Next track"), press(target))
        assertEquals(listOf("previous", "pause", "next"), target.commands)
    }

    @Test
    fun eachButtonSaysWhatJsSent() {
        PlaybackLabels.set(
            mapOf(
                "previousTrack" to "Piste précédente", "nextTrack" to "Piste suivante", "pause" to "Mettre en pause",
                "skipBack" to "Reculer", "skipForward" to "Avancer",
            )
        )
        assertEquals(listOf("Piste précédente", "Mettre en pause", "Piste suivante"), press(Target(trackControls = true)))
        assertEquals(listOf("Reculer", "Mettre en pause", "Avancer"), press(Target(trackControls = false)))
    }

    @Test
    fun aVideoKeepsItsJumps() {
        val target = Target(trackControls = false)
        assertEquals(listOf("Skip back", "Pause", "Skip forward"), press(target))
        assertEquals(listOf("seekBy -10.0", "pause", "seekBy 30.0"), target.commands)
    }
}
