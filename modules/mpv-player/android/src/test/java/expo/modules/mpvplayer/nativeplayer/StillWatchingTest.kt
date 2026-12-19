package expo.modules.mpvplayer.nativeplayer

import expo.modules.mpvplayer.nativeplayer.engine.RecordingLocalEngine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The "Still watching?" card at the end of an episode, once the episodes played in a row reach
 * their cap. JS holds the inactivity sign-out while a video plays and lets it count once it stops.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StillWatchingTest {
    private val stateChanges = mutableListOf<Map<String, Any?>>()

    private fun episodeAtTheCap() = PlayerViewModel().also {
        it.engine = RecordingLocalEngine()
        it.apply(PlayerPresentConfigRecord().apply {
            stream = StreamConfigRecord().apply { url = "https://server/stream" }
            metadata = MetadataRecord().apply { itemId = "episode-1" }
            nextEpisode = NextEpisodeRecord().apply {
                itemId = "episode-2"
                stillWatchingRequired = true
            }
        })
        it.emit = { name, payload -> if (name == "onPlaybackStateChange") stateChanges += payload }
    }

    // mpv pauses itself at the end of a file, ExoPlayer does not: with ExoPlayer nothing told JS
    // that playback had stopped, and the card waited with the sign-out held.
    @Test
    fun theCardTellsJsThatPlaybackStopped() {
        val viewModel = episodeAtTheCap()

        viewModel.onPlaybackEnded()

        assertTrue(viewModel.showStillWatching)
        assertEquals(listOf(mapOf<String, Any?>("isPaused" to true, "isPlaying" to false)), stateChanges)
    }
}
