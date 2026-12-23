package expo.modules.mpvplayer.nativeplayer

import org.junit.Assert.assertEquals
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
}
