package expo.modules.mpvplayer

import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MpvResumePlaylistTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val local = "file:///data/user/0/app/cache/resume-playlist/s1/master.m3u8"

    // FFmpeg only starts where the playlist says when it is told to, and mpv keeps a
    // short read-ahead for a local file although every segment comes from the server.
    @Test
    fun startsALocalPlaylistWhereItSaysWithTheNetworkCache() {
        assertArrayEquals(
            arrayOf("loadfile", local, "replace", "-1", "demuxer-lavf-o=prefer_x_start=1,cache=yes"),
            mpvLoadCommand(local, "auto"),
        )
    }

    @Test
    fun keepsTheCacheTheUserTurnedOff() {
        assertEquals("demuxer-lavf-o=prefer_x_start=1", mpvLoadCommand(local, "no").last())
    }

    @Test
    fun loadsEverythingElseAsBefore() {
        for (url in listOf(
            "https://jellyfin.example.com/videos/1/master.m3u8?ApiKey=a",
            "file:///data/user/0/app/files/film.mp4",
        )) {
            assertArrayEquals(arrayOf("loadfile", url, "replace"), mpvLoadCommand(url, "auto"))
        }
    }

    // The Wi-Fi lock follows this: without it the segments stop with the screen off.
    @Test
    fun countsALocalPlaylistAsANetworkSource() {
        assertTrue(isNetworkStream(local))
        assertTrue(isNetworkStream("HTTPS://jellyfin.example.com/videos/1/stream.mkv"))
        assertFalse(isNetworkStream("file:///data/user/0/app/files/film.mp4"))
        assertFalse(isNetworkStream(null))
    }

    // Left open, FFmpeg would wait for more segments at the end of the film.
    @Test
    fun closesThePlaylistOnceTheFileIsLoaded() {
        val film = folder.newFolder("resume-playlist", "s1")
        val media = film.resolve("main.m3u8").apply { writeText("#EXTM3U") }

        closeResumePlaylist("file://${film.path}/master.m3u8")

        assertEquals("#EXTM3U\n#EXT-X-ENDLIST\n", media.readText())
    }

    // Until the new film is loaded the one on screen may be loaded again, after the TV's
    // screensaver for one. A newer folder is a film asked for meanwhile.
    @Test
    fun removesThePlaylistsOlderThanTheOneLoaded() {
        val (old, current, newer) = listOf("old", "current", "newer").mapIndexed { index, name ->
            folder.newFolder("resume-playlist", name).apply {
                resolve("main.m3u8").writeText("#EXTM3U")
                setLastModified(1_000_000L * (index + 1))
            }
        }

        closeResumePlaylist("file://${current.path}/master.m3u8")

        assertFalse(old.exists())
        assertTrue(current.exists())
        assertTrue(newer.exists())
    }

    @Test
    fun leavesTheFilesBesideAnyOtherPlaylistAlone() {
        val other = folder.newFolder("downloads", "other").apply { setLastModified(1_000_000L) }
        val film = folder.newFolder("downloads", "film")
        val media = film.resolve("main.m3u8").apply { writeText("#EXTM3U") }

        closeResumePlaylist("file://${film.path}/master.m3u8")

        assertTrue(other.exists())
        assertEquals("#EXTM3U", media.readText())
    }

    // mpv's event thread calls this: an error thrown there would take the app down.
    @Test
    fun survivesAPlaylistItCannotWrite() {
        val film = folder.newFolder("resume-playlist", "s1")
        film.resolve("main.m3u8").mkdir()

        closeResumePlaylist("file://${film.path}/master.m3u8")
    }

    @Test
    fun leavesAMissingPlaylistAlone() {
        closeResumePlaylist("file://${folder.root.path}/resume-playlist/gone/master.m3u8")
        closeResumePlaylist("https://jellyfin.example.com/videos/1/master.m3u8")
        closeResumePlaylist(null)

        assertEquals(emptyList<File>(), folder.root.listFiles()!!.toList())
    }
}
