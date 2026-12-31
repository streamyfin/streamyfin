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
        assertEquals(3 to 8, CardArrangement.rowsIn(room = 142, rows = 3, height = 42, gap = 8))
        assertEquals("closer together before one goes", 3 to 4, CardArrangement.rowsIn(room = 134, rows = 3, height = 42, gap = 8))
        assertEquals(2 to 4, CardArrangement.rowsIn(room = 133, rows = 3, height = 42, gap = 8))
        assertEquals(0 to 4, CardArrangement.rowsIn(room = 41, rows = 1, height = 42, gap = 8))
        assertEquals(0 to 4, CardArrangement.rowsIn(room = -20, rows = 2, height = 42, gap = 8))
    }
}
