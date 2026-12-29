package expo.modules.mpvplayer.nativeplayer

import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * mpv seeks to a keyframe (hr-seek=no), so it lands before the requested target. The session
 * kept the target it was given at the seek until the next pause: the landing was usually
 * closer than the drift republish's threshold.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SeekLandingRepublishTest {
    @Test
    fun theSessionIsRepublishedWhereTheSeekLanded() {
        val viewModel = PlayerViewModel()
        val published = mutableListOf<Double>()
        viewModel.onPlaybackStateSync = { published += viewModel.displayPosition }

        viewModel.seekLocal(100.0)
        viewModel.onSeekCompleted(requestId = 1, position = 96.5, duration = 3600.0, cacheSeconds = 0.0)

        assertEquals(listOf(100.0, 96.5), published)
    }

    @Test
    fun aStaleSeekCompletionPublishesNothing() {
        val viewModel = PlayerViewModel()
        var publishes = 0
        viewModel.onPlaybackStateSync = { publishes++ }

        viewModel.seekLocal(100.0)
        viewModel.seekLocal(200.0)
        viewModel.onSeekCompleted(requestId = 1, position = 96.5, duration = 3600.0, cacheSeconds = 0.0)

        assertEquals(2, publishes)
    }

    // A paused seek lands while a finger drags the bar: the session gets the landing, the bar
    // stays under the finger, and a drag cancelled there leaves the session on the landing.
    @Test
    fun aLandingDuringADragIsPublishedAndTheBarStaysUnderTheFinger() {
        val viewModel = PlayerViewModel()
        val session = MediaSessionController(RuntimeEnvironment.getApplication(), viewModel) {}
        val published = mutableListOf<Double>()
        viewModel.onPlaybackStateSync = { published += session.target.positionSeconds }

        viewModel.seekLocal(100.0)
        viewModel.startScrubbing()
        viewModel.updateScrub(300.0)
        viewModel.onSeekCompleted(requestId = 1, position = 96.5, duration = 3600.0, cacheSeconds = 0.0)

        assertEquals(listOf(100.0, 96.5), published)
        assertEquals(300.0, viewModel.barPosition, 0.0)

        viewModel.endScrubDrag(seeks = false)
        assertEquals(96.5, session.target.positionSeconds, 0.0)
    }
}
