package expo.modules.mpvplayer.nativeplayer

import expo.modules.mpvplayer.nativeplayer.engine.RecordingLocalEngine
import expo.modules.mpvplayer.nativeplayer.engine.RemoteOnlyEngine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/**
 * The bar shows the item's length as soon as it opens. Nothing but the bar goes by it until the player has read the
 * stream's own: no seek, no countdown, no length on the lock screen.
 */
@RunWith(RobolectricTestRunner::class)
class PlayerViewModelOpeningLengthTest {
    private val engine = RecordingLocalEngine()
    private val progress = mutableListOf<Map<String, Any?>>()
    private val nextRequests = mutableListOf<Map<String, Any?>>()

    private fun config(id: String, length: Double?, startAt: Double = 0.0, live: Boolean = false) =
        PlayerPresentConfigRecord().apply {
            stream = StreamConfigRecord().apply {
                url = "https://server/$id"
                startPositionSec = startAt
                isLive = live
            }
            metadata = MetadataRecord().apply {
                itemId = id
                durationSec = length
            }
        }

    private fun opening(config: PlayerPresentConfigRecord) = PlayerViewModel().also {
        it.engine = engine
        it.emit = { name, payload ->
            if (name == "onProgress") progress += payload
            if (name == "onNextEpisodeRequested") nextRequests += payload
        }
        it.applyCapabilities(pictureInPictureSupported = false, allowCast = false)
        it.apply(config)
    }

    /** As NativePlayerSession.load does. */
    private fun PlayerViewModel.swap(config: PlayerPresentConfigRecord) {
        prepareForReload()
        apply(config)
    }

    private fun next() = NextEpisodeRecord().apply {
        itemId = "next"
        countdownSeconds = 30.0
    }

    @Test
    fun aFilmOpensAtTheServersLengthThenTakesTheFilesOwn() {
        val viewModel = opening(config("film", 7200.0, startAt = 600.0))
        assertEquals(7200.0, viewModel.duration, 0.0)

        viewModel.onPositionChanged(600.0, duration = 7195.5, cacheSeconds = 0.0)
        assertEquals(7195.5, viewModel.duration, 0.0)
    }

    // ExoPlayer ticks every second while it opens, with no length yet: the bar went back to empty.
    @Test
    fun aTickWithoutALengthKeepsTheOneShown() {
        val viewModel = opening(config("film", 7200.0, startAt = 600.0))

        viewModel.onPositionChanged(600.0, duration = 0.0, cacheSeconds = 0.0)

        assertEquals(7200.0, viewModel.duration, 0.0)
        assertEquals(0.0, progress.single()["duration"])
        assertEquals(0.0, progress.single()["progress"])
    }

    @Test
    fun aQualityChangeKeepsTheLengthTheNextEpisodeTakesItsOwn() {
        val viewModel = opening(config("one", 1500.0))
        viewModel.onPositionChanged(10.0, duration = 1498.0, cacheSeconds = 0.0)

        viewModel.swap(config("one", 1500.0, startAt = 10.0))
        assertEquals(1498.0, viewModel.duration, 0.0)

        viewModel.swap(config("two", 1320.0))
        assertEquals(1320.0, viewModel.duration, 0.0)

        viewModel.swap(config("three", null))
        assertEquals(0.0, viewModel.duration, 0.0)
    }

    @Test
    fun aChannelOpenedAfterAFilmHasNoLength() {
        val viewModel = opening(config("film", 7200.0))
        viewModel.onPositionChanged(10.0, duration = 7200.0, cacheSeconds = 0.0)

        viewModel.swap(config("channel", 3600.0, live = true))

        assertEquals(0.0, viewModel.duration, 0.0)
    }

    // Resumed in the last seconds: the next episode's card counted down over a film still opening.
    @Test
    fun theNextEpisodeCardWaitsForTheStreamsOwnLength() {
        val viewModel = opening(config("film", 7200.0, startAt = 7190.0))
        viewModel.onPauseChanged(isPaused = false)

        viewModel.updateNextEpisode(next())
        viewModel.onPositionChanged(7190.0, duration = 0.0, cacheSeconds = 0.0)
        assertNull(viewModel.countdownRemaining)

        viewModel.onPositionChanged(7190.0, duration = 7200.0, cacheSeconds = 0.0)
        assertNotNull(viewModel.countdownRemaining)
        assertEquals(emptyList<Map<String, Any?>>(), nextRequests)
    }

    // mpv drops a seek asked for before the file is open, while JS would hold its target as the position.
    @Test
    fun theBarSeeksNothingUntilTheStreamIsOpen() {
        val viewModel = opening(config("film", 7200.0, startAt = 600.0))
        viewModel.onPauseChanged(isPaused = false)

        viewModel.seekToFraction(0.5f)
        viewModel.startScrubbing()
        viewModel.updateScrub(3600.0)
        assertFalse(viewModel.isScrubbing)
        viewModel.finishScrubbing(viewModel.scrubPosition)
        assertFalse(viewModel.adjustPosition(toward = 700f, said = 600.0))

        assertEquals(emptyList<String>(), engine.seeks)
        assertEquals(0, engine.pauses)
        assertEquals(600.0, viewModel.displayPosition, 0.0)
        assertEquals(emptyList<Map<String, Any?>>(), progress)

        viewModel.onPositionChanged(600.0, duration = 7200.0, cacheSeconds = 0.0)
        viewModel.seekToFraction(0.5f)
        viewModel.startScrubbing()
        viewModel.updateScrub(1800.0)
        assertTrue(viewModel.isScrubbing)
        viewModel.finishScrubbing(viewModel.scrubPosition)
        assertEquals(listOf("seekTo 3600.0", "seekTo 1800.0"), engine.seeks)
    }

    // The drag paused the film: Auto then loads the new stream paused, and only the release starts it again.
    @Test
    fun aDragANewStreamTakesAwayPlaysOnWithoutASeek() {
        val viewModel = opening(config("film", 7200.0))
        viewModel.onPositionChanged(600.0, duration = 7200.0, cacheSeconds = 0.0)
        viewModel.onPauseChanged(isPaused = false)
        viewModel.startScrubbing()
        viewModel.updateScrub(3600.0)
        assertEquals(1, engine.pauses)

        viewModel.swap(config("film", 7200.0, startAt = 600.0))
        viewModel.updateScrub(3700.0)
        viewModel.finishScrubbing(viewModel.scrubPosition)

        assertEquals(1, engine.played)
        assertEquals(emptyList<String>(), engine.seeks)
        assertEquals(600.0, viewModel.displayPosition, 0.0)

        // The next drag, refused, owes no play to the one before.
        viewModel.startScrubbing()
        viewModel.finishScrubbing(viewModel.scrubPosition)
        assertEquals(1, engine.played)
    }

    // The system takes the gesture away instead of a finger lifting: same thing.
    @Test
    fun aDragCancelledAfterANewStreamPlaysOnToo() {
        val viewModel = opening(config("film", 7200.0))
        viewModel.onPositionChanged(600.0, duration = 7200.0, cacheSeconds = 0.0)
        viewModel.onPauseChanged(isPaused = false)
        viewModel.startScrubbing()

        viewModel.swap(config("film", 7200.0, startAt = 600.0))
        viewModel.endScrubDrag(seeks = false)

        assertEquals(1, engine.played)
        assertEquals(emptyList<String>(), engine.seeks)
    }

    // The remote screen closes on a drag down that scrubs nothing, and a Cast engine refuses its own early seeks.
    @Test
    fun aRemoteBarTakesADragWhileTheTvLoads() {
        val viewModel = opening(config("film", 7200.0)).also { it.engine = RemoteOnlyEngine() }

        viewModel.startScrubbing()

        assertTrue(viewModel.isScrubbing)
    }

    // A skip is not held to a length the server may have wrong.
    @Test
    fun aSkipWhileOpeningIsNotBoundByTheServersLength() {
        val viewModel = opening(config("film", 605.0, startAt = 600.0))

        viewModel.seekTo(630.0)

        assertEquals(listOf("seekTo 630.0"), engine.seeks)
        assertEquals(0.0, progress.single()["duration"])
    }

    // A length there gives the lock screen a bar to drag, over a stream that takes no seek yet.
    @Test
    fun theLockScreenWaitsForTheStreamsOwnLength() {
        val viewModel = opening(config("film", 7200.0))
        val session = MediaSessionController(RuntimeEnvironment.getApplication(), viewModel) {}
        var published = 0
        viewModel.onMetadataSync = { published++ }

        assertEquals(0.0, session.target.durationSeconds, 0.0)

        viewModel.onPositionChanged(1.0, duration = 7200.0, cacheSeconds = 0.0)
        assertEquals(7200.0, session.target.durationSeconds, 0.0)
        assertEquals(1, published)
    }
}
