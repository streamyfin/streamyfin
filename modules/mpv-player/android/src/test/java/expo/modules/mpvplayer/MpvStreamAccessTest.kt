package expo.modules.mpvplayer

import java.net.Socket
import java.net.URL
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** What mpv is told to open and to send, by what the app gives with the stream. */
class MpvStreamAccessTest {
    private val app = mapOf("Authorization" to "MediaBrowser Token=\"\"", "Accept-Language" to "fr")
    private val gateway = mapOf("X-Gateway-Token" to "invented")

    private fun isDirect(access: MpvStreamAccess, headers: Map<String, String>?) = access.use {
        assertEquals(headers, it.headers)
        assertEquals(STREAM, it.address(STREAM))
        assertEquals(SUBTITLE, it.address(SUBTITLE))
        assertTrue(it.serves("https://elsewhere.test/2"))
    }

    private fun isRelayed(access: MpvStreamAccess) = access.use {
        assertNull(it.headers)
        assertTrue(it.address(STREAM).startsWith("http://127.0.0.1:"))
    }

    @Test
    fun aStreamWithoutTheUsersHeadersIsOpenedAsItIs() {
        isDirect(MpvStreamAccess.forVideo(STREAM, app), app)
        isDirect(MpvStreamAccess.forVideo(STREAM, null), null)
        isDirect(MpvStreamAccess.forVideo(STREAM, emptyMap()), emptyMap())
        isDirect(MpvStreamAccess.forAudio(STREAM, emptyMap()), emptyMap())
        isDirect(MpvStreamAccess.forAudio(STREAM, mapOf("accept-language" to "fr")), mapOf("accept-language" to "fr"))
    }

    @Test
    fun whatAChannelRequiresIsSentByMpv() {
        val required = mapOf("User-Agent" to "Mozilla/5.0", "Referer" to "https://channel.test/")
        isDirect(MpvStreamAccess.forVideo(STREAM, required), required)
    }

    @Test
    fun aLocalFileIsOpenedAsItIs() {
        MpvStreamAccess.forVideo("file:///data/film.mkv", app + gateway).use {
            assertEquals("file:///data/film.mkv", it.address("file:///data/film.mkv"))
        }
    }

    @Test
    fun aStreamWithTheUsersHeadersIsRelayed() {
        isRelayed(MpvStreamAccess.forVideo(STREAM, app + gateway))
        isRelayed(MpvStreamAccess.forAudio(STREAM, gateway))
    }

    /** The app looks a subtitle up by the URL it gave. */
    @Test
    fun aSubtitleIsKnownByItsOwnUrl() {
        MpvStreamAccess.forVideo(STREAM, app + gateway).use {
            val address = it.address(SUBTITLE)
            assertNotEquals(SUBTITLE, address)
            assertEquals(SUBTITLE, it.original(address))
            assertEquals("/data/other.srt", it.original("/data/other.srt"))
        }
    }

    private fun answers(access: MpvStreamAccess) = runCatching {
        Socket("127.0.0.1", URL(access.address(STREAM)).port).close()
    }.isSuccess

    @Test
    fun aHungMpvLeavesNothingOpen() {
        val slot = MpvStreamAccessSlot()
        val (playing, opening, late) = List(3) { MpvStreamAccess.forVideo(STREAM, app + gateway) }
        slot.set(playing)
        // loadfile does not return: nobody closes the one it replaces.
        assertSame(playing, slot.set(opening))
        assertTrue(answers(playing) && answers(opening))

        slot.close()
        slot.set(late)

        assertFalse(answers(playing) || answers(opening) || answers(late))
        assertNull(slot.get())
    }

    @Test
    fun theOneThatPlaysIsKept() {
        MpvStreamAccessSlot().use { slot ->
            val (first, second) = List(2) { MpvStreamAccess.forVideo(STREAM, app + gateway) }
            slot.set(first)
            slot.set(second)?.let(slot::drop)

            assertSame(second, slot.get())
            assertTrue(answers(second))
            assertFalse(answers(first))
        }
    }

    @Test
    fun anotherServersTrackDoesNotGoThroughTheRelay() {
        MpvStreamAccess.forAudio(STREAM, gateway).use {
            assertTrue(it.serves("https://server.test/Audio/2/stream"))
            assertFalse(it.serves("https://elsewhere.test/Audio/2/stream"))
        }
    }

    private companion object {
        const val STREAM = "https://server.test/Videos/1/stream.mkv?static=true"
        const val SUBTITLE = "https://server.test/Videos/1/1/Subtitles/3/0/Stream.srt?api_key=a b"
    }
}
