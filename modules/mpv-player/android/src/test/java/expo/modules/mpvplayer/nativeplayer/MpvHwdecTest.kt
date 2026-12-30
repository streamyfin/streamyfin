package expo.modules.mpvplayer.nativeplayer

import org.junit.Assert.assertEquals
import org.junit.Test

/** What mpv's `hwdec` is set to for each device and each thing the config can carry. */
class MpvHwdecTest {
    @Test
    fun anEmulatorDecodesInSoftwareWhateverIsAsked() {
        assertEquals("no", resolveMpvHwdec("direct", isTv = false, isEmulator = true))
        assertEquals("no", resolveMpvHwdec(null, isTv = true, isEmulator = true))
    }

    @Test
    fun aTvKeepsDirectDecoding() {
        assertEquals("mediacodec", resolveMpvHwdec(null, isTv = true, isEmulator = false))
        assertEquals("mediacodec", resolveMpvHwdec("copy", isTv = true, isEmulator = false))
    }

    @Test
    fun aPhoneCopiesUnlessDirectIsAsked() {
        for (asked in listOf(null, "copy", "", "anything")) {
            assertEquals("mediacodec-copy", resolveMpvHwdec(asked, isTv = false, isEmulator = false))
        }
    }

    // mpv tries the list in order: a phone that refuses direct decoding plays through the copy.
    @Test
    fun directOnAPhoneFallsBackToTheCopyByItself() {
        assertEquals("mediacodec,mediacodec-copy", resolveMpvHwdec("direct", isTv = false, isEmulator = false))
    }
}
