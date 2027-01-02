package expo.modules.mpvplayer.nativeplayer

import org.junit.Assert.assertEquals
import org.junit.Test

class DisplayModeSettleTest {
    private val settle = DisplayModeSettle(requestedModeId = 9, timeoutMs = 1_500L)

    @Test
    fun waitsWhileTheDisplayIsStillOnTheModeItIsLeaving() {
        assertEquals(DisplayModeSettle.State.WAITING, settle.state(currentModeId = 8, elapsedMs = 0))
        assertEquals(DisplayModeSettle.State.WAITING, settle.state(currentModeId = 8, elapsedMs = 1_499))
    }

    @Test
    fun settlesOnceTheDisplayReportsTheMode() {
        // ~210 ms is what the window manager took on the Amlogic box this was measured on.
        assertEquals(DisplayModeSettle.State.SETTLED, settle.state(currentModeId = 9, elapsedMs = 210))
    }

    // A refused or slow switch must never hold playback.
    @Test
    fun givesUpAtTheTimeout() {
        assertEquals(DisplayModeSettle.State.GAVE_UP, settle.state(currentModeId = 8, elapsedMs = 1_500))
    }

    // No display to ask is not a mode to settle on: the timeout is what ends it.
    @Test
    fun aDisplayThatReportsNoModeWaitsOutTheTimeout() {
        assertEquals(DisplayModeSettle.State.WAITING, settle.state(currentModeId = null, elapsedMs = 0))
        assertEquals(DisplayModeSettle.State.GAVE_UP, settle.state(currentModeId = null, elapsedMs = 1_500))
    }
}
