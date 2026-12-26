package expo.modules.mpvplayer.nativeplayer

import expo.modules.mpvplayer.nativeplayer.engine.RecordingLocalEngine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Hold-to-speed changed the engine's rate without a publish, and the session read the base
 * speed, so it stayed at 1.0 through a hold: apps that follow it fell behind by the time held
 * (8.3 s after a 9 s hold at 2x), once more on every hold.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class HoldSpeedRepublishTest {
    @Test
    fun aHoldIsPublishedAtTheHoldRateAndItsReleaseAtTheBaseSpeed() {
        val viewModel = PlayerViewModel()
        val rates = mutableListOf<Double>()
        viewModel.onPlaybackStateSync = { rates += viewModel.playbackRate }

        viewModel.startHoldSpeed()
        viewModel.stopHoldSpeed()

        assertEquals(listOf(viewModel.uiOptions.holdToSpeedRate, 1.0), rates)
    }

    // Joining a group clears the hold, so the last thing published must be the cleared rate.
    @Test
    fun joiningAGroupDuringAHoldEndsPublishedAtTheBaseSpeed() {
        val viewModel = PlayerViewModel()
        val rates = mutableListOf<Double>()
        viewModel.onPlaybackStateSync = { rates += viewModel.playbackRate }

        viewModel.startHoldSpeed()
        viewModel.updateSyncPlay(SyncPlayStateRecord().apply {
            groupId = "group"
            connected = true
        })

        assertEquals(1.0, viewModel.playbackRate, 0.0)
        assertEquals(1.0, rates.last(), 0.0)
    }

    // A speed picked during a hold wins at once: the hold ends, and lifting the finger changes nothing.
    @Test
    fun aSpeedPickedDuringAHoldReplacesTheHold() {
        val viewModel = PlayerViewModel()
        val engine = RecordingLocalEngine()
        viewModel.engine = engine
        val rates = mutableListOf<Double>()
        viewModel.onPlaybackStateSync = { rates += viewModel.playbackRate }

        viewModel.startHoldSpeed()
        viewModel.setSpeed(1.5)

        assertFalse(viewModel.isHoldSpeedActive)
        assertEquals(1.5, viewModel.playbackRate, 0.0)
        assertEquals(1.5, rates.last(), 0.0)

        viewModel.stopHoldSpeed()

        assertEquals(1.5, viewModel.playbackRate, 0.0)
        assertEquals(listOf("setSpeed ${viewModel.uiOptions.holdToSpeedRate}", "setSpeed 1.5"), engine.speeds)
    }
}
