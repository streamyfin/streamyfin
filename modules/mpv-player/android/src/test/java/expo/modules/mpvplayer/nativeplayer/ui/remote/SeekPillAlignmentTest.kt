package expo.modules.mpvplayer.nativeplayer.ui.remote

import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import org.junit.Assert.assertEquals
import org.junit.Test

// The artwork's halves keep their direction in right-to-left languages (RemoteGestures.artworkTapSeek reads the
// tap from the left edge), so the pill that answers a double tap stays on the half that was tapped.
class SeekPillAlignmentTest {
    private val pill = IntSize(40, 40)
    private val artwork = IntSize(200, 200)

    @Test
    fun thePillShowsOnTheHalfThatSeeksThatWayInBothDirections() {
        LayoutDirection.values().forEach { direction ->
            assertEquals("forward, $direction", 160, seekPillAlignment(forward = true).align(pill, artwork, direction).x)
            assertEquals("back, $direction", 0, seekPillAlignment(forward = false).align(pill, artwork, direction).x)
        }
    }
}
