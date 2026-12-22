package expo.modules.mpvplayer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MpvSeekPrecisionTest {
    private val set = mutableListOf<Pair<String, String>>()
    private val warnings = mutableListOf<String>()

    // A film resumed at 612 s started at 500, its keyframe before, and the app reported 510 (#2457).
    // mpv seeks to its start option with the default precision, which "no" made a keyframe one.
    @Test
    fun startsALoadAtItsExactPosition() {
        applyMpvSeekPrecision({ name, value -> set.add(name to value); 0 }, warnings::add)

        assertEquals(listOf("hr-seek" to "absolute"), set)
        assertEquals(emptyList<String>(), warnings)
    }

    @Test
    fun saysWhenMpvRefusesIt() {
        applyMpvSeekPrecision({ _, _ -> -5 }, warnings::add)

        assertEquals(1, warnings.size)
        assertTrue(warnings[0], warnings[0].contains("hr-seek"))
    }

    // The default is exact now, so a scrub that did not name its precision would decode from the
    // keyframe to its target, and could not cut short an exact start still decoding.
    @Test
    fun scrubsToTheKeyframe() {
        assertEquals(listOf("seek", "754.5", "absolute+keyframes"), mpvSeekTo(754.5, exact = false).toList())
    }

    @Test
    fun seeksExactlyForSyncPlay() {
        assertEquals(listOf("seek", "754.5", "absolute+exact"), mpvSeekTo(754.5, exact = true).toList())
    }

    @Test
    fun skipsToTheKeyframe() {
        assertEquals(listOf("seek", "-10.0", "relative+keyframes"), mpvSeekBy(-10.0).toList())
    }
}
