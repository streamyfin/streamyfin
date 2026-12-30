package expo.modules.mpvplayer

import android.media.MediaCodecInfo.CodecProfileLevel as Level
import org.junit.Assert.assertEquals
import org.junit.Test

class VideoDecodersTest {
    private val main10At61 = listOf(Level.HEVCProfileMain10 to Level.HEVCMainTierLevel61)

    private fun decoder(profileLevels: List<Pair<Int, Int>> = emptyList(), upTo: Int = 0) =
        HardwareDecoder(profileLevels) { frameRate -> frameRate <= upTo }

    private fun answer(hevcLevel: Int?, hevc: Int = 0, av1: Int = 0, vp9: Int = 0) =
        mapOf("hevcLevel" to hevcLevel, "max8kFrameRate" to mapOf("hevc" to hevc, "av1" to av1, "vp9" to vp9))

    @Test fun aDecoderThatStopsAt4kKeepsItsLevelAndTakesNo8k() {
        assertEquals(answer(183), videoDecoders(hevc = listOf(decoder(main10At61))))
    }

    @Test fun theRateIsTheHighestUsualOneTheDecoderTakesAt8k() {
        for ((upTo, rate) in listOf(240 to 120, 60 to 60, 59 to 30, 24 to 24, 10 to 0)) {
            assertEquals(
                answer(183, hevc = rate, av1 = rate, vp9 = rate),
                videoDecoders(
                    hevc = listOf(decoder(main10At61, upTo)),
                    av1 = listOf(decoder(upTo = upTo)),
                    vp9 = listOf(decoder(upTo = upTo)),
                ),
            )
        }
    }

    // FFmpeg opens the first one that declares the profile, however capable the next is.
    @Test fun theDecoderThePlayerOpensAnswersAlone() {
        val stopsAt4k = decoder(listOf(Level.HEVCProfileMain10 to Level.HEVCMainTierLevel51))
        val takes8k = decoder(main10At61, upTo = 60)
        assertEquals(answer(153), videoDecoders(hevc = listOf(stopsAt4k, takes8k)))
        assertEquals(answer(183, hevc = 60), videoDecoders(hevc = listOf(takes8k, stopsAt4k)))
        assertEquals(answer(null, av1 = 30), videoDecoders(av1 = listOf(decoder(upTo = 30), takes8k)))
    }

    @Test fun aMain10DecoderAnswersBeforeAnEightBitOne() {
        val eightBit = decoder(listOf(Level.HEVCProfileMain to Level.HEVCMainTierLevel62), upTo = 120)
        assertEquals(answer(183, hevc = 30), videoDecoders(hevc = listOf(eightBit, decoder(main10At61, upTo = 30))))
        assertEquals(answer(186, hevc = 120), videoDecoders(hevc = listOf(eightBit)))
    }

    @Test fun aCodecWithoutAHardwareDecoderTakesNo8k() {
        assertEquals(answer(null), videoDecoders())
    }
}
