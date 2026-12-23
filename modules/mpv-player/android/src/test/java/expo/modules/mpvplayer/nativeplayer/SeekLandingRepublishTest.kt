package expo.modules.mpvplayer.nativeplayer

import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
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
}
