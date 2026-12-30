package expo.modules.mpvplayer.nativeplayer.remote

import expo.modules.mpvplayer.nativeplayer.remote.RemoteSlot.ARTWORK
import expo.modules.mpvplayer.nativeplayer.remote.RemoteSlot.BAR
import expo.modules.mpvplayer.nativeplayer.remote.RemoteSlot.BOTTOM_ROW
import expo.modules.mpvplayer.nativeplayer.remote.RemoteSlot.HEADER
import expo.modules.mpvplayer.nativeplayer.remote.RemoteSlot.TITLES
import expo.modules.mpvplayer.nativeplayer.remote.RemoteSlot.TRANSPORT
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// Where each layout puts the six slots of the remote screen (design §3.1, §3.2), and the transport's sizes.
// Same cases as iOS's RemoteArrangementTests.
class RemoteArrangementTest {
    @Test
    fun uprightStacksTheSixSlotsTopToBottom() {
        val a = RemoteArrangement.of(RemoteLayout.PORTRAIT)
        assertEquals(listOf(HEADER, ARTWORK, TITLES, BAR, TRANSPORT, BOTTOM_ROW), a.column)
        assertEquals(emptyList<RemoteSlot>(), a.topBar)
        assertNull(a.beside)
        assertEquals(emptyList<RemoteSlot>(), a.bottom)
    }

    @Test
    fun couchedPutsTheMenusInTheTopBarAndTheRestBesideTheArtwork() {
        // The large image on the left, the titles, the bar and the transport on the right (Gauvain, 19/11).
        val a = RemoteArrangement.of(RemoteLayout.LANDSCAPE)
        assertEquals(listOf(HEADER, BOTTOM_ROW), a.topBar)
        assertEquals(ARTWORK, a.beside)
        assertEquals(listOf(TITLES, BAR, TRANSPORT), a.column)
        assertEquals(emptyList<RemoteSlot>(), a.bottom)
    }

    @Test
    fun wideTakesTheCouchedTopBar() {
        // A tablet on its side: the menus across the top as on a couched phone, nothing at the bottom (818).
        assertEquals(
            RemoteArrangement(
                topBar = listOf(HEADER, BOTTOM_ROW),
                beside = ARTWORK,
                column = listOf(TITLES, BAR, TRANSPORT),
                bottom = emptyList(),
                spaces = listOf(0, 3),
            ),
            RemoteArrangement.of(RemoteLayout.WIDE),
        )
    }

    @Test
    fun everyLayoutPlacesEachSlotOnce() {
        RemoteLayout.entries.forEach { layout ->
            val a = RemoteArrangement.of(layout)
            val placed = a.topBar + listOfNotNull(a.beside) + a.column + a.bottom
            assertEquals("$layout", RemoteSlot.entries.sorted(), placed.sorted())
        }
    }

    // The pause and skip buttons stand a little further from the bar's times above them and the TV's row below
    // them than the other slots from each other (Gauvain, 09/12, on an iPhone held sideways with an episode image).
    @Test
    fun theTransportStandsFurtherFromItsNeighbours() {
        val wider = PlayerConstants.REMOTE_TRANSPORT_SLOT_GAP_DP
        val common = PlayerConstants.REMOTE_SLOT_GAP_DP
        assertTrue(wider > common)
        RemoteLayout.entries.forEach { layout ->
            val a = RemoteArrangement.of(layout)
            assertEquals("$layout first", 0.0, a.gapAbove(0), 0.0)
            for (i in 1 until a.column.size) {
                val besideTransport = a.column[i] == TRANSPORT || a.column[i - 1] == TRANSPORT
                assertEquals("$layout ${a.column[i]}", if (besideTransport) wider else common, a.gapAbove(i), 0.0)
            }
        }
    }

    // Couched on a 360dp phone held sideways (800 x 360), the column beside the image has 268 of room; a title on two
    // lines made its slots 229.3 tall, 269.3 with the gaps of 16 and 24, and it scrolled by 1.3 (10/12). The fixed gaps
    // now give way, all by the same share, before the column scrolls, and no slot shrinks; with room, or before the
    // slots are measured, they keep the design's sizes; never below zero, past which the column scrolls as before.
    @Test
    fun theColumnsGapsGiveWayBeforeItScrolls() {
        RemoteLayout.entries.forEach { layout ->
            val a = RemoteArrangement.of(layout)
            val design = a.column.indices.map { a.gapAbove(it) }
            assertEquals("$layout room", design, a.fittingGaps(1000.0, 200.0))
            assertEquals("$layout unmeasured", design, a.fittingGaps(268.0, 0.0))
            assertEquals("$layout floor", design.map { 0.0 }, a.fittingGaps(268.0, 300.0))
        }
        val couched = RemoteArrangement.of(RemoteLayout.LANDSCAPE)
        val slots = 269.3 - 40.0
        val gaps = couched.fittingGaps(268.0, slots)
        assertEquals(268.0, slots + gaps.sum(), 1e-9)
        val share = (268.0 - slots) / 40.0
        gaps.forEachIndexed { i, gap -> assertEquals("couched gap $i", couched.gapAbove(i) * share, gap, 1e-9) }
    }

    // The column's free height, when the screen is taller than its slots: upright it splits above and below the
    // artwork, which floats in the middle of its zone while the titles, the bar, the transport and the TV's row
    // stay together at the bottom (as Spotify's player does).
    @Test
    fun uprightLeavesTheFreeHeightAroundTheArtwork() {
        val a = RemoteArrangement.of(RemoteLayout.PORTRAIT)
        assertEquals(listOf(a.column.indexOf(ARTWORK), a.column.indexOf(TITLES)), a.spaces)
    }

    @Test
    fun couchedSharesTheFreeHeightAroundTheBar() {
        // As tall as the image: the titles level with its top, the transport with its bottom, the bar between.
        val a = RemoteArrangement.of(RemoteLayout.LANDSCAPE)
        assertEquals(listOf(a.column.indexOf(BAR), a.column.indexOf(TRANSPORT)), a.spaces)
    }

    @Test
    fun wideCentersTheGroupOnTheArtwork() {
        // Above the titles and below the transport, by equal shares: the three stand together, level with the image.
        val a = RemoteArrangement.of(RemoteLayout.WIDE)
        assertEquals(listOf(0, a.column.size), a.spaces)
    }

    @Test
    fun theTransportKeepsTheChromeSizes() {
        RemoteLayout.entries.forEach { layout ->
            val t = RemoteTransport.of(layout)
            assertEquals("$layout", listOf(48.0, 52.0, 68.0), listOf(t.sideDp, t.seekDp, t.playDp))
        }
    }

    @Test
    fun theTransportGapNarrowsOnlyUpright() {
        assertEquals(20.0, RemoteTransport.of(RemoteLayout.PORTRAIT).gapDp, 0.0)
        assertEquals(28.0, RemoteTransport.of(RemoteLayout.LANDSCAPE).gapDp, 0.0)
        assertEquals(28.0, RemoteTransport.of(RemoteLayout.WIDE).gapDp, 0.0)
    }

    @Test
    fun subtitlesLightUpOnlyForARealTrack() {
        assertEquals(true, RemoteActive.subtitlesOn(selectedIndex = 3))
        assertEquals(true, RemoteActive.subtitlesOn(selectedIndex = 0))
        assertEquals(false, RemoteActive.subtitlesOn(selectedIndex = -1))
        assertEquals(false, RemoteActive.subtitlesOn(selectedIndex = null))
    }

    // The remote "more" menu holds what the remote capabilities leave of the local one: quality and chapters. An
    // item with neither opened an empty menu, so the button is not drawn.
    @Test
    fun theMoreButtonShowsOnlyWithChaptersOrQualities() {
        assertEquals(false, RemoteMore.shows(chapters = 0, qualities = 0))
        assertEquals(true, RemoteMore.shows(chapters = 3, qualities = 0))
        assertEquals(true, RemoteMore.shows(chapters = 0, qualities = 2))
    }

    // The audio screen's holds the technical info at least: always there.
    @Test
    fun theAudioScreensMoreButtonAlwaysShows() {
        assertEquals(true, RemoteMore.shows(chapters = 0, qualities = 0, audio = true))
        assertEquals(false, RemoteMore.shows(chapters = 0, qualities = 0, audio = false))
    }
}
