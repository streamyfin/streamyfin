package expo.modules.mpvplayer.audio

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import kotlin.math.log10
import kotlin.math.pow

/**
 * The Swift twin (tests/native/AudioMpvTests.swift) pins the same values, the playlist apart: it knows a file by its
 * entry. Robolectric only provides a real org.json.
 */
@RunWith(RobolectricTestRunner::class)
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

    @Test
    fun `a file appended once the list has run out does not start by itself`() {
        fun starts(playlist: String) = JSONArray(playlist).let { entries ->
            AudioMpv.startsAppended((0 until entries.length()).map(entries::getJSONObject))
        }
        assertEquals(true, starts("""[{"id":1,"filename":"a","current":true,"playing":true}]"""))
        // A load just sent: chosen, not opened yet.
        assertEquals(true, starts("""[{"id":1,"filename":"a","current":true}]"""))
        // The file ended, or was cut, with none behind it: mpv is idle.
        assertEquals(false, starts("""[{"id":1,"filename":"a"}]"""))
        assertEquals(true, AudioMpv.startsAppended(null))
    }
}
