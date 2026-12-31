package expo.modules.mpvplayer.nativeplayer.onscreen

import org.junit.Assert.assertEquals
import org.junit.Test

class CardArrangementTest {
    private fun arrange(widths: List<Int>, available: Int) =
        CardArrangement.of(widths, available, gap = 8, wide = 200, narrow = 158)

    @Test
    fun allInOneRowWhereTheyFit() {
        assertEquals(CardArrangement(5, 200), arrange(listOf(150, 150, 150, 150, 150), 800))
    }

    // Upright, 350 wide: two short names side by side.
    @Test
    fun aRowMoreOnlyWhenNeeded() {
        assertEquals(CardArrangement(2, 200), arrange(listOf(150, 160, 170), 350))
    }

    // Two long names would take a row each: both are cut instead.
    @Test
    fun longNamesAreCutBeforeARowMoreIsTaken() {
        assertEquals(CardArrangement(2, 158), arrange(listOf(190, 190, 120), 340))
    }

    @Test
    fun oneUnderTheOtherInTheNarrowestWindow() {
        assertEquals(CardArrangement(1, 200), arrange(listOf(190, 190), 220))
        assertEquals(CardArrangement(1, 120), arrange(listOf(190, 190), 120))
    }

    @Test
    fun nobodyTakesNoRoom() {
        assertEquals(CardArrangement(5, 200), arrange(emptyList(), 350))
    }

    @Test
    fun aRowThatDoesNotFitIsLeftOut() {
        fun rows(room: Int, rows: Int = 3) = CardArrangement.rowsIn(room, rows, height = 42, gap = 8, spare = 6)
        assertEquals(CardRows(3, gap = 8, lift = 0), rows(room = 142))
        assertEquals("closer together and up before one goes", CardRows(3, gap = 4, lift = 6), rows(room = 128))
        assertEquals(CardRows(2, gap = 4, lift = 6), rows(room = 127))
        assertEquals(CardRows(0, gap = 4, lift = 6), rows(room = 35, rows = 1))
        assertEquals(CardRows(0, gap = 4, lift = 6), rows(room = -20))
    }
}
