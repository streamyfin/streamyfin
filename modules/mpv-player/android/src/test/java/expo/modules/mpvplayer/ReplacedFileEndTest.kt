package expo.modules.mpvplayer

import android.os.Looper
import expo.modules.mpvplayer.nativeplayer.MetadataRecord
import expo.modules.mpvplayer.nativeplayer.NextEpisodeRecord
import expo.modules.mpvplayer.nativeplayer.PlayerPresentConfigRecord
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.StreamConfigRecord
import expo.modules.mpvplayer.nativeplayer.engine.RecordingLocalEngine
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The end of an episode announced while the next one is on its way.
 *
 * The countdown asks for the next episode as the current one ends, so mpv's end of file can reach
 * the player after the next file was asked for. Taken for the end of that next file, it closed the
 * player on it, or skipped it for the one after.
 *
 * The renderer runs with no mpv behind it: events are handed in as mpv's event thread hands them.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ReplacedFileEndTest {
    private val outcomes = mutableListOf<String>()
    private val viewModel = PlayerViewModel().also {
        it.engine = RecordingLocalEngine()
        it.onDismissRequested = { reason -> outcomes += "closed: $reason" }
        it.emit = { name, _ -> if (name == "onNextEpisodeRequested") outcomes += "next episode asked for" }
    }
    private val renderer = MPVLayerRenderer(RuntimeEnvironment.getApplication()).also { it.delegate = viewModel }

    /** What the session does to change episode, in one turn of the main thread. */
    private fun load(episode: String, next: String? = null) {
        viewModel.prepareForReload()
        viewModel.apply(PlayerPresentConfigRecord().apply {
            stream = StreamConfigRecord().apply { url = "https://server/$episode" }
            metadata = MetadataRecord().apply { itemId = episode }
            nextEpisode = next?.let {
                NextEpisodeRecord().apply {
                    itemId = it
                    countdownSeconds = 15.0
                }
            }
        })
        renderer.load(VideoLoadConfig(url = "https://server/$episode"))
    }

    private fun fileStarts() {
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        renderer.eventProperty("eof-reached", false)
    }

    private fun endOfFile() = renderer.eventProperty("eof-reached", true)

    private fun runMain() = shadowOf(Looper.getMainLooper()).idle()

    private fun playing(episode: String, next: String? = null) {
        load(episode, next)
        fileStarts()
        runMain()
    }

    @Test
    fun anEndAnnouncedAfterTheNextFileWasAskedForDoesNotCloseThePlayer() {
        playing("episode-2")
        load("episode-3")

        endOfFile()
        runMain()

        assertEquals(emptyList<String>(), outcomes)
    }

    @Test
    fun anEndAnnouncedAfterTheNextFileWasAskedForDoesNotSkipIt() {
        playing("episode-2")
        load("episode-3", next = "episode-4")

        endOfFile()
        runMain()

        assertEquals(emptyList<String>(), outcomes)
    }

    // mpv's thread reads the end just before the swap, and the main thread hears of it just after.
    @Test
    fun anEndStillOnItsWayWhenTheNextFileIsAskedForFinishesNothing() {
        playing("episode-2")

        endOfFile()
        load("episode-3")
        runMain()

        assertEquals(emptyList<String>(), outcomes)
    }

    @Test
    fun theNextFileStillEndsOnceItsOwnEndComes() {
        playing("episode-2")
        load("episode-3", next = "episode-4")
        endOfFile()
        fileStarts()
        runMain()
        assertEquals(emptyList<String>(), outcomes)

        endOfFile()
        endOfFile()
        runMain()

        assertEquals(listOf("next episode asked for"), outcomes)
    }

    @Test
    fun anEndWithNothingToFollowClosesThePlayer() {
        playing("episode-2")

        endOfFile()
        runMain()

        assertEquals(listOf("closed: playbackEnded"), outcomes)
    }
}
