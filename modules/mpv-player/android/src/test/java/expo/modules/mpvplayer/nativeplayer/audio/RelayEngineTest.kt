package expo.modules.mpvplayer.nativeplayer.audio

import expo.modules.mpvplayer.cast.engine.RecordingDelegate
import expo.modules.mpvplayer.nativeplayer.ChromeCapabilities
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.isRemote
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The relay plays nothing: it holds what JS publishes of the audio session, and turns each press into one action.
// Twin of RelayEngineTests.swift: the same cases, names and values.
class RelayEngineTest {
    private var now = 0.0
    private val actions = mutableListOf<RelayAction>()
    private val delegate = RecordingDelegate()
    private val engine = RelayEngine({ now }, { actions += it }).also { it.delegate = delegate }

    private val heard: Int
        get() = delegate.run { positions.size + seeksCompleted.size + pauses.size + loadings.size + readyToSeek }

    private fun publish(
        playing: Boolean = true,
        loading: Boolean = false,
        at: Double = 10.0,
        of: Double = 240.0,
        rate: Double = 1.0,
        item: String? = "a",
    ) = engine.publish(playing, loading, positionSec = at, durationSec = of, rate = rate, itemId = item)

    @Test
    fun aPressSendsOneActionAndChangesNothing() {
        publish(playing = false)
        val before = heard
        engine.play()
        assertEquals(listOf(RelayAction.Play), actions)
        assertTrue(engine.isPausedState)
        assertEquals(before, heard)

        publish(playing = true)
        assertFalse(engine.isPausedState)
        assertEquals(listOf(true, false), delegate.pauses)
    }

    @Test
    fun pauseWhilePlayingSendsPause() {
        publish()
        engine.pause()
        engine.togglePause()
        assertFalse(engine.isPausedState)
        publish(playing = false)
        engine.togglePause()
        assertEquals(listOf(RelayAction.Pause, RelayAction.Pause, RelayAction.Play), actions)
    }

    @Test
    fun aSeekSendsItsTargetAndHoldsIt() {
        publish()
        engine.seekTo(90.0)
        assertEquals(listOf(RelayAction.Seek(90.0)), actions)
        assertEquals(90.0, engine.currentPosition, 0.0)

        // A position from before the seek.
        engine.publishPosition(11.0, 240.0)
        assertEquals(listOf(10.0), delegate.positions)
        assertEquals(90.0, engine.currentPosition, 0.0)

        // The session's answer.
        engine.publishPosition(90.2, 240.0)
        engine.publishPosition(91.0, 240.0)
        assertEquals(listOf(10.0, 90.2, 91.0), delegate.positions)
        assertEquals(91.0, engine.currentPosition, 0.0)
    }

    // Android's chrome numbers its seeks: the answer carries the number, what follows is ordinary progress.
    @Test
    fun theAnswerToATrackedSeekCarriesItsNumber() {
        publish()
        engine.seekToTracked(90.0, exact = false, requestId = 7L)
        engine.publishPosition(11.0, 240.0)
        engine.publishPosition(90.2, 240.0)
        engine.publishPosition(91.0, 240.0)

        assertEquals(listOf(RelayAction.Seek(90.0)), actions)
        assertEquals(listOf(7L to 90.2), delegate.seeksCompleted)
        assertEquals(listOf(10.0, 91.0), delegate.positions)
    }

    @Test
    fun aHoldEndsAfterItsDelay() {
        publish()
        engine.seekTo(90.0)
        now = PlayerConstants.RELAY_SEEK_HOLD_MS + 1.0
        engine.publishPosition(12.0, 240.0)
        assertEquals(listOf(10.0, 12.0), delegate.positions)
        assertEquals(12.0, engine.currentPosition, 0.0)
    }

    @Test
    fun aHoldEndsWhenTheItemChanges() {
        publish()
        engine.seekTo(230.0)
        publish(at = 0.0, item = "b")
        assertEquals(listOf(10.0, 0.0), delegate.positions)
        assertEquals(0.0, engine.currentPosition, 0.0)
        assertEquals("b", engine.currentItemId)
    }

    @Test
    fun aSeekIsClampedToTheItem() {
        publish()
        engine.seekTo(-5.0)
        engine.seekToExact(999.0)
        publish(of = 0.0, item = "b")
        engine.seekTo(999.0)
        // Nothing can be said of a place that is no number.
        engine.seekTo(Double.NaN)
        assertEquals(listOf(RelayAction.Seek(0.0), RelayAction.Seek(240.0), RelayAction.Seek(999.0)), actions)
    }

    @Test
    fun aSkipAddsToThePublishedPosition() {
        publish(at = 100.0)
        engine.seekBy(-15.0)
        // A second press before the session answers goes on from the first one's target.
        engine.seekBy(-15.0)
        assertEquals(listOf(RelayAction.Seek(85.0), RelayAction.Seek(70.0)), actions)
    }

    @Test
    fun thePositionIsNeverInvented() {
        publish()
        now = 10_000.0
        assertEquals(10.0, engine.currentPosition, 0.0)
        assertEquals(listOf(10.0), delegate.positions)
    }

    @Test
    fun aRateIsAskedNotApplied() {
        publish()
        engine.setSpeed(1.5)
        assertEquals(listOf(RelayAction.Rate(1.5)), actions)
        assertEquals(1.0, engine.getSpeed(), 0.0)
        publish(rate = 1.5)
        assertEquals(1.5, engine.getSpeed(), 0.0)
    }

    @Test
    fun nextAndPreviousAreActions() {
        publish()
        engine.skipToNext()
        engine.skipToPrevious()
        assertEquals(listOf(RelayAction.Next, RelayAction.Previous), actions)
        assertEquals("a", engine.currentItemId)
    }

    @Test
    fun loadingAndReadinessAreSaidOnce() {
        publish(loading = true, at = 0.0, of = 0.0)
        publish(loading = true, at = 0.0, of = 0.0)
        assertEquals(listOf(true), delegate.loadings)
        assertEquals(0, delegate.readyToSeek)

        publish()
        publish(item = "b")
        assertEquals(listOf(true, false), delegate.loadings)
        assertEquals(1, delegate.readyToSeek)
        assertEquals(listOf(false), delegate.pauses)
    }

    @Test
    fun itReadsAsARemoteEngine() {
        var started = 0
        engine.start(PlayerEngine.Owner.NATIVE_SESSION) { started += 1 }
        assertEquals(1, started)
        assertTrue(engine.isRemote)
        assertFalse(engine.canChangeSpeed)
        assertFalse(engine.isTv)
        assertNull(engine.targetVolume)

        val chrome = ChromeCapabilities.of(engine.isRemote, pictureInPictureSupported = true, engine.canChangeSpeed)
        assertEquals(
            listOf(false, false, false, false, true),
            chrome.run { listOf(sleepTimer, speed, autoHide, pausesWhileScrubbing, technicalInfoFromJs) },
        )
    }

    @Test
    fun afterShutdownItSaysNothing() {
        publish()
        val before = heard
        engine.stop()
        engine.play()
        engine.seekTo(90.0)
        publish(playing = false, loading = true, at = 20.0)
        engine.publishPosition(21.0, 240.0)
        assertEquals(emptyList<RelayAction>(), actions)
        assertEquals(before, heard)
    }

    @Test
    fun anActionReadsAsTheContractSaysIt() {
        val bodies = listOf<Pair<RelayAction, Map<String, Any>>>(
            RelayAction.Play to mapOf("type" to "play"),
            RelayAction.Pause to mapOf("type" to "pause"),
            RelayAction.Next to mapOf("type" to "next"),
            RelayAction.Previous to mapOf("type" to "previous"),
            RelayAction.Seek(90.0) to mapOf("type" to "seek", "positionSec" to 90.0),
            RelayAction.Rate(1.5) to mapOf("type" to "rate", "rate" to 1.5),
        )
        for ((action, body) in bodies) assertEquals(body, action.body())
    }
}
