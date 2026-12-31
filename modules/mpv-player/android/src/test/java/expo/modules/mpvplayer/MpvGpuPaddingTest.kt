package expo.modules.mpvplayer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MpvGpuPaddingTest {
    private val set = mutableListOf<Pair<String, String>>()
    private val warnings = mutableListOf<String>()
    private val record: (String, String) -> Int = { name, value -> set.add(name to value); 0 }

    private fun padding(voDriver: String = "gpu", directDecoding: Boolean = true) =
        MpvGpuPadding(voDriver, directDecoding, warnings::add)

    private fun openedWith(width: Int?, height: Int?, fps: Double?): String {
        set.clear()
        padding().opened(width, height, fps, record)
        return set.single().second
    }

    // A 1920x818 film showed the whole 1920x1088 decoder buffer, its empty part in green.
    @Test
    fun cropsFromTheFirstFrame() {
        padding().loading(record)

        assertEquals(listOf("gpu-dumb-mode" to "no"), set)
        assertEquals(emptyList<String>(), warnings)
    }

    @Test
    fun keepsCroppingWhatTheGpuCanDraw() {
        assertEquals("no", openedWith(1920, 818, 24.0))
        assertEquals("no", openedWith(1280, 720, 60.0))
        assertEquals("no", openedWith(1920, 1080, 60.0))
        assertEquals("no", openedWith(3840, 2160, 23.976))
        assertEquals("no", openedWith(3840, 2160, 30.0))
    }

    // On the Google TV Streamer the full path dropped 33 % of the frames of a 4K film at 60 fps,
    // against 10 % on mpv's own choice.
    @Test
    fun leavesFast4kToMpv() {
        assertEquals("auto", openedWith(3840, 2160, 60.0))
        assertEquals("auto", openedWith(3840, 2160, 50.0))
        assertEquals("auto", openedWith(3840, 1600, 59.94))
    }

    // A stream can come without its size or its rate: a slow picture is better than a green one.
    @Test
    fun keepsCroppingWhatItKnowsNothingOf() {
        assertEquals("no", openedWith(null, null, null))
        assertEquals("no", openedWith(3840, 2160, null))
        assertEquals("no", openedWith(null, null, 60.0))
    }

    // The player keeps its mpv from one video to the next.
    @Test
    fun cropsAgainAfterAFast4kVideo() {
        val padding = padding()
        padding.loading(record)
        padding.opened(3840, 2160, 60.0, record)
        padding.loading(record)

        assertEquals(listOf("no", "auto", "no"), set.map { it.second })
    }

    // gpu-next crops by itself, and a decoder that copies its frames has no padding to show.
    @Test
    fun leavesTheOtherOutputsAlone() {
        for (padding in listOf(padding(voDriver = "gpu-next"), padding(directDecoding = false))) {
            padding.loading(record)
            padding.opened(1920, 818, 24.0, record)
        }

        assertEquals(emptyList<Pair<String, String>>(), set)
    }

    // The mpv docs say the option may go away; without it the green is back.
    @Test
    fun saysWhenMpvRefusesIt() {
        MpvGpuPadding("gpu", true, warnings::add).loading { _, _ -> -5 }

        assertEquals(1, warnings.size)
        assertTrue(warnings[0], warnings[0].contains("gpu-dumb-mode"))
    }
}
