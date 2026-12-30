package expo.modules.mpvplayer.playback

import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import java.util.concurrent.TimeUnit

/**
 * A start or a resume is published from the position playback is asked to move from, but mpv
 * starts moving later, and a start lands on the keyframe before its start position. The
 * session extrapolated from the publish and ran ahead of the picture until the next pause,
 * under the drift republish's threshold, so apps that follow the session's position
 * (subtitle overlays, lock screen) stayed out of sync.
 *
 * A rate change is published from the clock at the change, but the player plays out its queued
 * audio at the old rate first: after a hold-to-speed release at 2x the session settled ~0.5 s
 * behind the picture until the next pause.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StartRepublishTest {
    private class Target : MediaPlaybackTarget {
        var position = 10.0
        var playing = false
        var buffering = false
        override val isPlaying get() = playing
        override val isBuffering get() = buffering
        override val positionSeconds get() = position
        override val durationSeconds = 3600.0
        var speed = 1.0
        override val playbackSpeed get() = speed
        override val nowPlaying: NowPlayingInfo? = null
        override val isNetworkSource = false
        override fun play() {}
        override fun pause() {}
        override fun seekTo(seconds: Double) {}
        override fun seekBy(seconds: Double) {}
    }

    private val target = Target()
    private val controller =
        MediaPlaybackController(RuntimeEnvironment.getApplication(), target, "Test").apply {
            start()
            updatePlaybackState()
        }

    private fun resume() {
        target.playing = true
        controller.updatePlaybackState()
    }

    private fun tick(afterMs: Long, position: Double) {
        ShadowLooper.idleMainLooper(afterMs, TimeUnit.MILLISECONDS)
        target.position = position
        controller.onPositionTick()
    }

    @Test
    fun theFirstTickThatMovesAfterAResumeIsRepublished() {
        resume()
        tick(afterMs = 100, position = 10.0)
        assertEquals(10_000L, controller.publishedPositionMs)

        tick(afterMs = 300, position = 10.04)
        assertEquals(10_040L, controller.publishedPositionMs)
        controller.release()
    }

    @Test
    fun onlyTheFirstTickAfterAResumeIsRepublished() {
        resume()
        tick(afterMs = 400, position = 10.04)
        tick(afterMs = 1000, position = 11.04)

        assertEquals(10_040L, controller.publishedPositionMs)
        controller.release()
    }

    // A film started from its page: published at its start position while loading, then mpv
    // starts from the keyframe before it.
    @Test
    fun aStartIsRepublishedWhereTheClockStarted() {
        target.position = 600.0
        target.playing = true
        target.buffering = true
        controller.updatePlaybackState()
        target.buffering = false
        controller.updatePlaybackState()
        tick(afterMs = 200, position = 599.0)

        assertEquals(599_000L, controller.publishedPositionMs)
        controller.release()
    }

    // Hold-to-speed released at 2x.
    @Test
    fun theFirstTickThatMovesAtTheNewRateIsRepublished() {
        target.speed = 2.0
        resume()
        tick(afterMs = 100, position = 10.04)
        target.position = 20.0
        target.speed = 1.0
        controller.updatePlaybackState()
        tick(afterMs = 0, position = 20.0)
        tick(afterMs = 1000, position = 21.5)
        assertEquals(20_000L, controller.publishedPositionMs)

        tick(afterMs = 1000, position = 22.5)
        assertEquals(22_500L, controller.publishedPositionMs)

        tick(afterMs = 1000, position = 23.5)
        assertEquals(22_500L, controller.publishedPositionMs)
        controller.release()
    }

    // A rate that changed without a publish (joining a group ends a hold) is corrected by the
    // drift republish once the clock has fallen 1.5 s behind the published rate.
    @Test
    fun aRateChangedWithoutAPublishIsRepublishedByTheDrift() {
        target.speed = 2.0
        resume()
        tick(afterMs = 100, position = 10.0)
        tick(afterMs = 300, position = 10.04)
        target.speed = 1.0

        tick(afterMs = 1000, position = 11.04)
        assertEquals(10_040L, controller.publishedPositionMs)

        tick(afterMs = 700, position = 11.74)
        assertEquals(11_740L, controller.publishedPositionMs)
        controller.release()
    }

    @Test
    fun aPauseBeforeTheClockMovesCancelsIt() {
        resume()
        target.playing = false
        controller.updatePlaybackState()
        tick(afterMs = 400, position = 10.5)

        assertEquals(10_000L, controller.publishedPositionMs)
        controller.release()
    }
}
