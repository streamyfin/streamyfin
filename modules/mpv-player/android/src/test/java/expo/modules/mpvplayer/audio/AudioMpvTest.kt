package expo.modules.mpvplayer.audio

import org.junit.Assert.assertEquals
import org.junit.Test
import kotlin.math.log10
import kotlin.math.pow

/** The Swift twin (tests/native/AudioMpvTests.swift) pins the same values. */
class AudioMpvTest {
    @Test
    fun `a stream is held ten minutes ahead, in 40 MiB at most`() {
        assertEquals(
            mapOf("cache-secs" to "600", "demuxer-max-bytes" to "32MiB", "demuxer-max-back-bytes" to "8MiB"),
            AudioMpv.cacheOptions,
        )
    }

    @Test
    fun `a track plays at its gain, whatever mpv's volume curve`() {
        // mpv's volume is cubic: at 50 it plays at an eighth of the level.
        for (db in listOf(0.0, -2.0, -8.0, -24.0)) {
            val played = (AudioMpv.volume(10.0.pow(db / 20)) / 100).pow(3)
            assertEquals(db, 20 * log10(played), 1e-9)
        }
        assertEquals(0.0, AudioMpv.volume(0.0), 0.0)
        assertEquals(100.0, AudioMpv.volume(1.0), 0.0)
    }
}
