package expo.modules.mpvplayer.nativeplayer

import expo.modules.mpvplayer.nativeplayer.engine.RemoteOnlyEngine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.shadows.ShadowLooper
import java.util.concurrent.TimeUnit

// A chrome over a remote engine is a remote control: its controls stay up, a drag on the bar leaves the
// TV playing and seeks once on release, and the TV's own list decides what plays next, never a countdown.
@RunWith(RobolectricTestRunner::class)
class PlayerViewModelRemoteTest {
    private fun remoteViewModel(engine: RemoteOnlyEngine): PlayerViewModel =
        PlayerViewModel().also {
            it.engine = engine
            it.applyCapabilities(pictureInPictureSupported = false, allowCast = false)
        }

    @Test
    fun aFailedSubtitleDownloadKeepsTheResultsAndAllowsRetry() {
        val viewModel = remoteViewModel(RemoteOnlyEngine())
        viewModel.openSubtitleSearch()
        viewModel.downloadSubtitle("first")
        val result = SubtitleSearchResultRecord().apply { id = "first" }
        viewModel.updateSubtitleSearch(SubtitleSearchStateRecord().apply {
            status = "results"
            results = listOf(result)
            errorMessage = "Download failed"
        })

        assertTrue(viewModel.showSubtitleSearch)
        assertNull(viewModel.downloadingResultId)
        assertEquals(listOf(result), viewModel.subtitleSearchResults)
        assertEquals("Download failed", viewModel.subtitleSearchError)
        viewModel.downloadSubtitle("first")
        assertEquals("first", viewModel.downloadingResultId)
        assertNull(viewModel.subtitleSearchError)
    }

    @Test
    fun applyingASubtitleClosesAndResetsSearch() {
        val viewModel = remoteViewModel(RemoteOnlyEngine())
        viewModel.openSubtitleSearch()
        viewModel.downloadSubtitle("first")
        viewModel.updateSubtitleSearch(SubtitleSearchStateRecord().apply { status = "applied" })

        assertFalse(viewModel.showSubtitleSearch)
        assertEquals("idle", viewModel.subtitleSearchStatus)
        assertTrue(viewModel.subtitleSearchResults.isEmpty())
        assertNull(viewModel.downloadingResultId)
    }

    @Test
    fun aSubtitleDownloadBlocksAnotherDownloadAndSearchEvenAfterReopening() {
        val viewModel = remoteViewModel(RemoteOnlyEngine())
        val events = mutableListOf<String>()
        viewModel.emit = { name, _ -> events += name }
        viewModel.openSubtitleSearch()
        viewModel.downloadSubtitle("first")
        viewModel.updateSubtitleSearch(SubtitleSearchStateRecord().apply { status = "downloading" })
        viewModel.closeSubtitleSearch()
        viewModel.openSubtitleSearch()
        viewModel.searchSubtitles("fra")
        viewModel.downloadSubtitle("second")

        assertEquals("first", viewModel.downloadingResultId)
        assertEquals("downloading", viewModel.subtitleSearchStatus)
        assertEquals(listOf("onSubtitleSearchRequested", "onSubtitleDownloadRequested"), events)
    }

    @Test
    fun remoteControlsNeverHide() {
        val viewModel = remoteViewModel(RemoteOnlyEngine())
        // Loaded and playing: what lets a local chrome hide its controls.
        viewModel.onLoadingChanged(isLoading = false)
        viewModel.onPauseChanged(isPaused = false)

        viewModel.scheduleAutoHide()
        ShadowLooper.idleMainLooper(PlayerConstants.AUTO_HIDE_DELAY_MS * 3, TimeUnit.MILLISECONDS)

        assertTrue(viewModel.isPlaying)
        assertTrue(viewModel.controlsVisible)
    }

    @Test
    fun aRemoteScrubNeverPausesAndSeeksOnceOnRelease() {
        val engine = RemoteOnlyEngine()
        val viewModel = remoteViewModel(engine)
        viewModel.onPauseChanged(isPaused = false)

        viewModel.startScrubbing()
        viewModel.updateScrub(30.0)
        viewModel.updateScrub(40.0)
        viewModel.finishScrubbing(40.0)
        viewModel.beginScrub()
        viewModel.nudgeScrub(5.0)
        viewModel.commitScrub()

        assertEquals(0, engine.pauses)
        assertEquals(0, engine.played)
        assertEquals(listOf("seekTo 40.0", "seekTo 45.0"), engine.seeks)
    }

    // The TV moves on by itself while a drag is held: the position dragged to was the last item's, so the
    // release seeks nothing.
    @Test
    fun aDragHeldWhileTheTargetChangesItemsSeeksNothingOnRelease() {
        val engine = RemoteOnlyEngine().apply { currentItemId = "episode-1" }
        val viewModel = remoteViewModel(engine)
        viewModel.onPauseChanged(isPaused = false)

        viewModel.startScrubbing()
        viewModel.updateScrub(90.0)
        engine.currentItemId = "episode-2"
        viewModel.onPositionChanged(3.0, 1200.0, 0.0)
        viewModel.finishScrubbing(90.0)
        assertFalse(viewModel.isScrubbing)
        // The bar goes back to where the target is, not the position dragged on the last item.
        assertEquals(3.0, viewModel.displayPosition, 0.0)

        viewModel.beginScrub()
        viewModel.nudgeScrub(5.0)
        engine.currentItemId = "episode-3"
        viewModel.onPositionChanged(4.0, 1200.0, 0.0)
        viewModel.commitScrub()
        assertEquals(4.0, viewModel.displayPosition, 0.0)

        viewModel.beginScrub()
        viewModel.nudgeScrub(5.0)
        engine.currentItemId = "episode-4"
        viewModel.onPositionChanged(5.0, 1200.0, 0.0)
        viewModel.commitScrubAndPlay()
        assertEquals(5.0, viewModel.displayPosition, 0.0)

        assertFalse(viewModel.isScrubbing)
        assertEquals(emptyList<String>(), engine.seeks)
    }

    // The TV's state disables the bar while a drag is held (it reconnects): the drag ends there, seeks nothing, and
    // the bar goes back to where the TV is. A drag on a bar still enabled seeks as before.
    @Test
    fun aDragOnABarTheTvDisablesSeeksNothing() {
        val engine = RemoteOnlyEngine()
        val viewModel = remoteViewModel(engine)
        viewModel.onPauseChanged(isPaused = false)
        viewModel.onPositionChanged(12.0, 1200.0, 0.0)

        viewModel.startScrubbing()
        viewModel.updateScrub(90.0)
        viewModel.endScrubDrag(seeks = false)

        assertFalse(viewModel.isScrubbing)
        assertEquals(12.0, viewModel.displayPosition, 0.0)
        assertEquals(emptyList<String>(), engine.seeks)

        viewModel.startScrubbing()
        viewModel.updateScrub(40.0)
        viewModel.endScrubDrag(seeks = true)
        assertEquals(listOf("seekTo 40.0"), engine.seeks)
    }

    // The item is unknown while the target loads: only a move from one known item to another drops the drag.
    @Test
    fun aDragOverAnUnknownItemStillSeeks() {
        val engine = RemoteOnlyEngine()
        val viewModel = remoteViewModel(engine)
        viewModel.onPauseChanged(isPaused = false)

        viewModel.startScrubbing()
        engine.currentItemId = "episode-1"
        viewModel.finishScrubbing(30.0)

        viewModel.startScrubbing()
        engine.currentItemId = null
        viewModel.finishScrubbing(40.0)

        assertEquals(listOf("seekTo 30.0", "seekTo 40.0"), engine.seeks)
    }

    @Test
    fun theArtworkDoubleTapSeeksWithThePillWhateverTheSetting() {
        val engine = RemoteOnlyEngine()
        val viewModel = remoteViewModel(engine)
        assertFalse(viewModel.uiOptions.doubleTapToSeekEnabled)

        // The video's double tap stays behind its setting; the remote artwork has no tap to share it with.
        viewModel.doubleTapSeek(forward = true)
        assertEquals(emptyList<String>(), engine.seeks)

        viewModel.seekWithPill(forward = true)

        assertEquals(listOf("seekTo ${viewModel.uiOptions.seekForwardSec}"), engine.seeks)
        assertEquals(true, viewModel.doubleTapSeekForward)
    }

    @Test
    fun aRemoteEndNeverStartsACountdown() {
        val viewModel = remoteViewModel(RemoteOnlyEngine())
        val emitted = mutableListOf<String>()
        viewModel.emit = { name, _ -> emitted += name }
        viewModel.updateNextEpisode(NextEpisodeRecord().apply {
            itemId = "next"
            title = "Next"
            countdownSeconds = 10.0
        })
        viewModel.updateSegments(listOf(MediaSegmentRecord().apply {
            type = "Outro"
            startSec = 80.0
            endSec = 100.0
        }))
        viewModel.onPauseChanged(isPaused = false)

        viewModel.onPositionChanged(95.0, 100.0, 0.0)
        ShadowLooper.idleMainLooper(2, TimeUnit.SECONDS)
        viewModel.onPlaybackEnded()

        assertNull(viewModel.countdownRemaining)
        assertTrue("no next-episode request: $emitted", "onNextEpisodeRequested" !in emitted)
    }

    // The remote screen draws no "still watching" card and runs no countdown: what follows the end is the screen
    // model's to decide (RemoteScreenModel), from the state of the TV, so the view model reports and closes nothing.
    @Test
    fun aRemoteEndLeavesWhatFollowsToTheScreenModel() {
        val viewModel = remoteViewModel(RemoteOnlyEngine())
        val emitted = mutableListOf<String>()
        val dismissals = mutableListOf<String>()
        viewModel.emit = { name, _ -> emitted += name }
        viewModel.onDismissRequested = { reason -> dismissals += reason }
        viewModel.updateNextEpisode(NextEpisodeRecord().apply {
            itemId = "next"
            title = "Next"
            stillWatchingRequired = true
        })
        viewModel.onPauseChanged(isPaused = false)

        viewModel.onPlaybackEnded()

        assertFalse(viewModel.showStillWatching)
        assertTrue("no end reported: $emitted", "onPlaybackEnded" !in emitted)
        assertTrue("no dismissal: $dismissals", dismissals.isEmpty())
    }
}
