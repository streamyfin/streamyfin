package expo.modules.mpvplayer.nativeplayer

import expo.modules.mpvplayer.nativeplayer.engine.RecordingLocalEngine
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// The next episode loads into the same player, and that brought the controls back
// although they were still locked.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ControlsLockTest {
    private fun episode(id: String) = PlayerPresentConfigRecord().apply {
        stream = StreamConfigRecord().apply { url = "https://server/$id" }
        metadata = MetadataRecord().apply { itemId = id }
    }

    private fun lockedPlayer() = PlayerViewModel().also {
        it.engine = RecordingLocalEngine()
        it.apply(episode("episode-1"))
        it.lockControls()
    }

    @Test
    fun theNextEpisodeLeavesLockedControlsHidden() {
        val viewModel = lockedPlayer()

        viewModel.prepareForReload()
        viewModel.apply(episode("episode-2"))

        assertTrue(viewModel.controlsLocked)
        assertFalse(viewModel.controlsVisible)
    }

    @Test
    fun aPauseLeavesLockedControlsHidden() {
        val viewModel = lockedPlayer()

        viewModel.onPauseChanged(true)

        assertFalse(viewModel.controlsVisible)
    }

    @Test
    fun unlockingShowsTheControls() {
        val viewModel = lockedPlayer()

        viewModel.unlockControls()

        assertFalse(viewModel.controlsLocked)
        assertTrue(viewModel.controlsVisible)
    }
}
