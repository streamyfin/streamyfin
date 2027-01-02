package expo.modules.mpvplayer.audio

import expo.modules.mpvplayer.MpvStreamAccess
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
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

    @Test
    fun `mpv goes on to the next track by itself only when nothing about it differs`() {
        val headers = mapOf("X-Gateway-Token" to "invented")
        val next = AudioTrack(id = "2", url = "https://server.test/Audio/2/stream", headers = headers, title = "Two")
        val playing = listOf(JSONObject("""{"id":1,"current":true}"""))
        MpvStreamAccess.forAudio("https://server.test/Audio/1/stream", headers).use { access ->
            assertSame(access, AudioMpv.accessForNext(next, access, headers, true, playing))
            assertNull(AudioMpv.accessForNext(next, access, headers, false, playing))
            assertNull(AudioMpv.accessForNext(next, access, emptyMap(), true, playing))
            assertNull(AudioMpv.accessForNext(next.copy(url = "https://elsewhere.test/2"), access, headers, true, playing))
            assertNull(AudioMpv.accessForNext(next, access, headers, true, listOf(JSONObject("""{"id":1}"""))))
            assertNull(AudioMpv.accessForNext(next, null, headers, true, playing))
        }
    }

    // Each list is what mpv was told, "" being its own way.
    private fun told(steps: AudioFastSeek.(MutableList<String>) -> Unit) =
        mutableListOf<String>().also { told -> AudioFastSeek { told += it }.steps(told) }

    @Test
    fun `a file nobody vouched for keeps the exact seek`() {
        assertEquals(emptyList<String>(), told { load(false); started(); loaded() })
    }

    // Said again, mpv would drop what it opened ahead.
    @Test
    fun `a next track that seeks the same way changes nothing`() {
        assertEquals(listOf(FAST), told { load(true); started(); loaded(); queue(true); started(); loaded() })
    }

    @Test
    fun `the next track gets its own seek, once the one before it is open`() {
        assertEquals(listOf(FAST, ""), told { told -> load(true); queue(false); assertEquals(listOf(FAST), told); started(); loaded() })
        assertEquals(listOf(FAST), told { load(false); started(); loaded(); queue(true) })
        assertEquals(listOf(FAST), told { told -> load(false); started(); loaded(); started(); queue(true); assertEquals(emptyList<String>(), told); started(); loaded() })
    }

    @Test
    fun `a track queued as the playing one ends waits for the one between them`() {
        assertEquals(emptyList<String>(), told { load(false); started(); loaded(); queue(false); closed(); queue(true) })
    }

    @Test
    fun `a cut file opens again its own way, whatever the file mpv moved on to says`() {
        assertEquals(
            listOf(FAST, "", FAST),
            told { told ->
                load(false); started(); loaded(); queue(true); closed()
                load(false); queue(true); loaded()
                assertEquals(listOf(FAST, ""), told)
                started(); loaded()
            },
        )
    }

    @Test
    fun `a load over a queued track leaves nothing of it behind`() {
        assertEquals(listOf(FAST, "", FAST), told { load(true); started(); loaded(); queue(false); load(true); started(); loaded() })
    }

    // mpv can open it before the engine reads that the file before it is loaded, and it would keep the wrong way for good.
    @Test
    fun `a next track that seeks another way waits for the file before it`() {
        val seek = AudioFastSeek { }
        seek.load(true)
        assertFalse(seek.queue(false))
        assertTrue(seek.queue(true) && seek.queue(null))
        seek.started()
        assertFalse(seek.queue(false))
        seek.loaded()
        assertTrue(seek.queue(false))
        seek.closed()
        assertFalse(seek.queue(true))
    }

    private companion object {
        const val FAST = "fflags=+fastseek"
    }
}
