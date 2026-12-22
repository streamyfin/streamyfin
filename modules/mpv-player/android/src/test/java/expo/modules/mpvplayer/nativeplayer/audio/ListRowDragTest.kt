package expo.modules.mpvplayer.nativeplayer.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// A row held by its handle in the list panel: when the list scrolls under it, where it lands, and which rows may be
// asked for meanwhile. Android only, the system does it on iOS.
class ListRowDragTest {
    /** A list 1000 high: it scrolls in its first and last 100, by 800 a second at most. */
    private fun step(middle: Float, seconds: Float = 0.5f) = ListRowDrag.scrollStep(middle, height = 1000f, seconds)

    /** Eleven rows, r0 playing. */
    private val panel = PlayerListPanelModel().apply(
        PlayerList(
            id = "queue", title = "Queue", caption = null, note = null, emptyText = "", editable = true, currentId = "r0",
            currentLabel = null, nextLabel = null, offset = 0, total = 11, first = 0,
            rows = (0 until 11).map { PlayerListRow("r$it", "Track $it") },
        ),
    )

    /** The middles of the rows [shown], 50 high, the first at the top. */
    private fun middles(shown: IntRange) = shown.associate { "r$it" to (it - shown.first) * 50f + 25f }

    @Test
    fun awayFromTheEdgesTheListStands() {
        for (middle in listOf(100f, 500f, 900f)) assertEquals("at $middle", 0f, step(middle), 0.01f)
    }

    @Test
    fun nearAnEdgeTheListScrollsThatWayFasterAsItNears() {
        for ((middle, scrolled) in listOf(50f to -200f, 0f to -400f, 950f to 200f, 1000f to 400f)) {
            assertEquals("at $middle", scrolled, step(middle), 0.01f)
        }
    }

    @Test
    fun pastAnEdgeItScrollsNoFaster() {
        assertEquals(-400f, step(-300f), 0.01f)
        assertEquals(400f, step(1300f), 0.01f)
    }

    @Test
    fun theStepFollowsTheTimeBetweenTwoFrames() {
        assertEquals(8f, step(1000f, seconds = 0.01f), 0.01f)
    }

    @Test
    fun aListNotLaidOutYetStands() {
        assertEquals(0f, ListRowDrag.scrollStep(middle = 0f, height = 0f, seconds = 0.5f), 0f)
    }

    @Test
    fun theRowLandsOnTheNearestPlace() {
        assertEquals(2, ListRowDrag.landing(panel, middle = 130f, middles(0..5)))
        // Scrolled: its own place is off the screen.
        assertEquals(6, ListRowDrag.landing(panel, middle = 130f, middles(4..9)))
        assertEquals(9, ListRowDrag.landing(panel, middle = 900f, middles(4..9)))
    }

    @Test
    fun theRowNeverLandsAboveTheCurrentOne() {
        assertEquals(1, ListRowDrag.landing(panel, middle = -80f, middles(0..5)))
        assertNull(ListRowDrag.landing(panel, middle = 25f, middles(0..0)))
    }

    // JS sends the rows around the one asked for, half a window each way.
    @Test
    fun aNewWindowIsAskedForWhileItKeepsTheHeldRow() {
        assertTrue(ListRowDrag.keepsHeldRow(held = 200, visible = 365, count = 400))
        assertTrue(ListRowDrag.keepsHeldRow(held = 200, visible = 30, count = 400))
        assertFalse(ListRowDrag.keepsHeldRow(held = 165, visible = 365, count = 400))
        assertFalse(ListRowDrag.keepsHeldRow(held = 350, visible = 30, count = 400))
    }
}
