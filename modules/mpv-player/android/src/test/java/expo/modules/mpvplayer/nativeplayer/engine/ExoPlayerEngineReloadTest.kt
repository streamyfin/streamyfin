package expo.modules.mpvplayer.nativeplayer.engine

import androidx.media3.exoplayer.ExoPlayer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * The engine's own reloads (stall watchdog, resume recovery) rebuild the ExoPlayer, whose fresh
 * instance starts paused at 1x. Observed on the Android TV emulator before this was fixed: the
 * rebuilt player ran at 1.0 under a chrome still showing 1.5x, and the server received a pause
 * and a resume for each reload.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ExoPlayerEngineReloadTest {
    private val pauses = mutableListOf<Boolean>()
    private val engine = ExoPlayerEngine(RuntimeEnvironment.getApplication()).apply {
        delegate = object : PlayerEngine.Delegate {
            override fun onPositionChanged(position: Double, duration: Double, cacheSeconds: Double) {}
            override fun onPauseChanged(isPaused: Boolean) {
                pauses += isPaused
            }
            override fun onLoadingChanged(isLoading: Boolean) {}
            override fun onReadyToSeek() {}
            override fun onTracksReady() {}
            override fun onError(message: String) {}
            override fun onVideoDimensionsChanged(width: Int, height: Int) {}
        }
    }

    // Nothing listens on the discard port: the load never gets media, which these tests do not need.
    private val config = VideoLoadConfig(url = "http://127.0.0.1:9/Videos/item/stream.mkv")

    /** The engine's ExoPlayer, private outside tests. */
    private fun player(): ExoPlayer =
        ExoPlayerEngine::class.java.getDeclaredField("player")
            .apply { isAccessible = true }
            .get(engine) as ExoPlayer

    @After
    fun releasePlayer() {
        player().release()
    }

    @Test
    fun aReloadRebuildsThePlayerAtTheSpeedItHad() {
        engine.load(config)
        engine.setSpeed(1.5)
        val before = player()

        engine.reloadCurrentItem()

        assertNotSame(before, player())
        assertEquals(1.5f, player().playbackParameters.speed)
    }

    @Test
    fun aReloadReportsNoPause() {
        engine.load(config)
        pauses.clear()

        engine.reloadCurrentItem()

        assertEquals(emptyList<Boolean>(), pauses)
    }

    // A new item still starts paused for the chrome until the session plays it: the outgoing
    // player's "playing" must not survive onto it.
    @Test
    fun aNewLoadStillReportsTheFreshPausedState() {
        engine.load(config)

        assertEquals(listOf(true), pauses)
    }

    // A remote-path source (IPTV, .strm) streams the same URL on every negotiation: a load that
    // only brings a sidecar back must not be dropped as the stream already playing.
    @Test
    fun aLoadThatChangesOnlyTheSidecarsIsNotDropped() {
        engine.load(config.copy(externalSubtitles = listOf("file:///cache/subtitles/a.srt")))
        val before = player()

        engine.load(config.copy(externalSubtitles = listOf("file:///cache/subtitles/a.srt")))
        assertSame(before, player())

        engine.load(
            config.copy(
                externalSubtitles = listOf("file:///cache/subtitles/a.srt", "file:///cache/subtitles/b.srt"),
            ),
        )
        assertNotSame(before, player())
        assertEquals(2, sidecarFlags().size)
    }

    // Default-flagged, a sidecar was selected by every rebuilt player on its own and its cues
    // drawn, subtitles off included, until the session's selection landed.
    @Test
    fun sidecarsWaitForTheSessionToSelectThem() {
        engine.load(config.copy(externalSubtitles = listOf("file:///cache/subtitles/a.srt")))

        assertEquals(listOf(0), sidecarFlags())
    }

    private fun sidecarFlags(): List<Int> =
        player().currentMediaItem!!.localConfiguration!!.subtitleConfigurations.map { it.selectionFlags }

    // A subtitle added mid-play (a downloaded one) joins the running item; replayed, the same
    // load must not rebuild the player at its start position and lose that subtitle.
    @Test
    fun aReplayedLoadIsTheSameStreamAfterASubtitleWasAdded() {
        val withSidecar = config.copy(externalSubtitles = listOf("file:///cache/subtitles/a.srt"))
        engine.load(withSidecar)
        engine.addSubtitleFile("file:///downloads/b.srt", select = false)
        val before = player()

        engine.load(withSidecar)

        assertSame(before, player())
    }

    // A channel has no resume point. Another bitrate restarts its transcode
    // from where it airs, and a load at the position read so far waited for
    // the transcode to get there: a minute on the Android TV emulator for a
    // channel watched a minute.
    @Test
    fun aLiveStreamLoadsWhereItAirs() {
        engine.load(config.copy(startPosition = 56.0, isLive = true))

        assertEquals(0L, player().currentPosition)
    }

    @Test
    fun aFilmLoadsAtItsResumePoint() {
        engine.load(config.copy(startPosition = 56.0))

        assertEquals(56_000L, player().currentPosition)
    }

    @Test
    fun aFilmReplacesALiveStreamAtTheSameUrl() {
        val live = config.copy(startPosition = 56.0, isLive = true)
        val film = live.copy(isLive = false)
        engine.load(live)
        val livePlayer = player()

        engine.load(live)
        assertSame(livePlayer, player())

        engine.load(film)
        val filmPlayer = player()
        assertNotSame(livePlayer, filmPlayer)
        assertEquals(56_000L, filmPlayer.currentPosition)

        engine.load(film)
        assertSame(filmPlayer, player())
    }

    // The engine's own reloads rebuild the config: a channel stays one.
    @Test
    fun aLiveStreamReloadedByTheEngineStillLoadsWhereItAirs() {
        engine.load(config.copy(isLive = true))
        playedSoFar(56.0)

        engine.reloadCurrentItem()
        assertEquals(0L, player().currentPosition)

        engine.recoverVideoOutput(null)
        assertEquals(0L, player().currentPosition)
    }

    @Test
    fun aFilmReloadedByTheEngineResumesWhereItWas() {
        engine.load(config)
        playedSoFar(56.0)

        engine.reloadCurrentItem()

        assertEquals(56_000L, player().currentPosition)
    }

    /** The position the progress loop caches, private outside tests. */
    private fun playedSoFar(seconds: Double) {
        ExoPlayerEngine::class.java.getDeclaredField("cachedPositionSec")
            .apply { isAccessible = true }
            .set(engine, seconds)
    }
}
