package expo.modules.mpvplayer.nativeplayer

import org.junit.Assert.assertEquals
import org.junit.Test

/** The same cases as iOS (tests/native/OpeningLengthTests.swift). */
class OpeningLengthTest {
    private fun assertLength(expected: Double, sameItem: Boolean, shown: Double, hint: Double?, isLive: Boolean = false) =
        assertEquals(expected, OpeningLength.value(sameItem, shown, hint, isLive), 0.0)

    @Test
    fun aSwapOfTheSameItemKeepsTheLengthShown() {
        assertLength(5400.0, sameItem = true, shown = 5400.0, hint = 5400.0)
        assertLength(5400.0, sameItem = true, shown = 5400.0, hint = null)
    }

    @Test
    fun aNewItemOpensAtTheLengthTheServerGives() {
        assertLength(7200.0, sameItem = false, shown = 0.0, hint = 7200.0)
        assertLength(1500.0, sameItem = false, shown = 5400.0, hint = 1500.0)
    }

    @Test
    fun aNewItemWithoutAUsableLengthOpensWithNone() {
        for (hint in listOf(null, 0.0, -1.0, Double.NaN, Double.POSITIVE_INFINITY)) {
            assertLength(0.0, sameItem = false, shown = 5400.0, hint = hint)
        }
    }

    @Test
    fun aLiveChannelHasNoLength() {
        assertLength(0.0, sameItem = true, shown = 120.0, hint = 7200.0, isLive = true)
        assertLength(0.0, sameItem = false, shown = 0.0, hint = 7200.0, isLive = true)
    }
}
