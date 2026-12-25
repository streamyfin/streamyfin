package expo.modules.mpvplayer.nativeplayer.engine

import android.net.Uri
import android.os.Looper
import androidx.media3.common.C
import androidx.media3.exoplayer.ExoPlayer
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Covers the runtime sidecar subtitle path in [ExoPlayerEngine]: off-main reading via
 * [SidecarCueTrack], registration without replacing the Media3 source, survival across engine
 * reloads, clearing on a new item load, deduplication, and pre-load calls.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ExoPlayerEngineSidecarTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private val engine = ExoPlayerEngine(RuntimeEnvironment.getApplication()).apply {
        delegate = object : PlayerEngine.Delegate {
            override fun onPositionChanged(position: Double, duration: Double, cacheSeconds: Double) {}
            override fun onPauseChanged(isPaused: Boolean) {}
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
    private fun playerOrNull(): ExoPlayer? =
        ExoPlayerEngine::class.java.getDeclaredField("player")
            .apply { isAccessible = true }
            .get(engine) as? ExoPlayer

    private fun player(): ExoPlayer = checkNotNull(playerOrNull())

    @After
    fun releasePlayer() {
        playerOrNull()?.release()
    }

    private fun writeSrt(name: String = "sidecar.srt"): String {
        val file = tempFolder.newFile(name)
        file.writeText(
            """
            1
            00:00:01,000 --> 00:00:04,000
            Hello from sidecar
            """.trimIndent(),
        )
        return Uri.fromFile(file).toString()
    }

    private fun awaitSidecar(uri: String) {
        val deadlineNanos = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (System.nanoTime() < deadlineNanos) {
            shadowOf(Looper.getMainLooper()).idle()
            if (engine.getSubtitleTracks().any { it["externalFilename"] == uri }) {
                return
            }
            Thread.sleep(10)
        }
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue(
            "Timed out waiting for sidecar track $uri to register",
            engine.getSubtitleTracks().any { it["externalFilename"] == uri },
        )
    }

    @Test
    fun addingASidecarListsItAndSelectsItWithoutReplacingTheMediaSource() {
        engine.load(config)
        val mediaItemBefore = player().currentMediaItem
        assertNotNull(mediaItemBefore)
        val uri = writeSrt()

        engine.addSubtitleFile(uri, select = true)
        awaitSidecar(uri)

        val tracks = engine.getSubtitleTracks()
        assertEquals(1, tracks.size)
        val track = tracks.single()
        assertEquals(true, track["external"])
        assertEquals(uri, track["externalFilename"])
        assertEquals(track["id"], engine.getCurrentSubtitleTrack())
        assertSame(mediaItemBefore, player().currentMediaItem)
        assertTrue(C.TRACK_TYPE_TEXT in player().trackSelectionParameters.disabledTrackTypes)
    }

    @Test
    fun anEngineReloadKeepsTheSidecarAndItsSelection() {
        engine.load(config)
        val uri = writeSrt()
        engine.addSubtitleFile(uri, select = true)
        awaitSidecar(uri)
        val playerBefore = player()

        engine.reloadCurrentItem()
        shadowOf(Looper.getMainLooper()).idle()

        assertNotSame(playerBefore, player())
        val tracks = engine.getSubtitleTracks()
        assertEquals(1, tracks.size)
        val track = tracks.single()
        assertEquals(uri, track["externalFilename"])
        assertEquals(track["id"], engine.getCurrentSubtitleTrack())
    }

    // The rebuilt player has no tracks until onTracksChanged; the lists from before the reload
    // must hold until then. Robolectric never delivers media tracks, so the audio list is planted.
    @Test
    fun anEngineReloadKeepsTheTrackListsUntilTheNewPlayerReportsTracks() {
        engine.load(config)
        val uri = writeSrt()
        engine.addSubtitleFile(uri, select = true)
        awaitSidecar(uri)
        val plantedAudio = listOf(mapOf<String, Any>("id" to 1, "title" to "Main", "lang" to "eng"))
        ExoPlayerEngine::class.java.getDeclaredField("cachedAudioTracks")
            .apply { isAccessible = true }
            .set(engine, plantedAudio)
        val subtitlesBefore = engine.getSubtitleTracks()

        engine.reloadCurrentItem()
        shadowOf(Looper.getMainLooper()).idle()

        assertEquals(plantedAudio, engine.getAudioTracks())
        assertEquals(subtitlesBefore, engine.getSubtitleTracks())
    }

    @Test
    fun aNewLoadClearsTheSidecar() {
        engine.load(config)
        val uri = writeSrt()
        engine.addSubtitleFile(uri, select = true)
        awaitSidecar(uri)

        engine.load(config.copy(url = "http://127.0.0.1:9/Videos/other/stream.mkv"))
        shadowOf(Looper.getMainLooper()).idle()

        assertTrue(engine.getSubtitleTracks().none { it["externalFilename"] == uri })
        assertEquals(0, engine.getCurrentSubtitleTrack())
    }

    @Test
    fun addingTheSameFileTwiceKeepsOneEntry() {
        engine.load(config)
        val uri = writeSrt()

        engine.addSubtitleFile(uri, select = true)
        awaitSidecar(uri)
        engine.addSubtitleFile(uri, select = true)
        shadowOf(Looper.getMainLooper()).idle()

        val tracks = engine.getSubtitleTracks()
        assertEquals(1, tracks.size)
        assertEquals(uri, tracks.single()["externalFilename"])
    }

    @Test
    fun turningSubtitlesOffWhileTheSidecarIsReadingKeepsThemOff() {
        engine.load(config)
        val uri = writeSrt()

        engine.addSubtitleFile(uri, select = true)
        engine.disableSubtitles()
        awaitSidecar(uri)

        assertTrue(engine.getSubtitleTracks().any { it["externalFilename"] == uri })
        assertEquals(0, engine.getCurrentSubtitleTrack())
    }

    @Test
    fun pickingAnotherTrackWhileTheSidecarIsReadingKeepsThatPick() {
        engine.load(config)
        val first = writeSrt("first.srt")
        engine.addSubtitleFile(first, select = true)
        awaitSidecar(first)
        val firstId = engine.getSubtitleTracks().single { it["externalFilename"] == first }["id"] as Int
        val second = writeSrt("second.srt")

        engine.addSubtitleFile(second, select = true)
        engine.setSubtitleTrack(firstId)
        awaitSidecar(second)

        assertEquals(firstId, engine.getCurrentSubtitleTrack())
    }

    @Test
    fun reselectingARegisteredSidecarWhileAnotherIsReadingKeepsTheReselection() {
        engine.load(config)
        val registered = writeSrt("registered.srt")
        engine.addSubtitleFile(registered, select = true)
        awaitSidecar(registered)
        val registeredId =
            engine.getSubtitleTracks().single { it["externalFilename"] == registered }["id"] as Int
        val reading = writeSrt("reading.srt")

        engine.addSubtitleFile(reading, select = true)
        engine.addSubtitleFile(registered, select = true)
        awaitSidecar(reading)

        assertEquals(registeredId, engine.getCurrentSubtitleTrack())
    }

    @Test
    fun aSidecarAddedAfterSubtitlesWereTurnedOffIsSelected() {
        engine.load(config)
        val uri = writeSrt()

        engine.disableSubtitles()
        engine.addSubtitleFile(uri, select = true)
        awaitSidecar(uri)

        val track = engine.getSubtitleTracks().single { it["externalFilename"] == uri }
        assertEquals(track["id"], engine.getCurrentSubtitleTrack())
    }

    // Pins the documented contract: JS attaches runtime sidecars only after onTracksReady, so a
    // call arriving before any item is loaded is dropped rather than queued onto the next load.
    @Test
    fun aSidecarAddedBeforeAnyLoadIsIgnoredWithoutCrashing() {
        val uri = writeSrt()

        engine.addSubtitleFile(uri, select = true)
        shadowOf(Looper.getMainLooper()).idle()

        engine.load(config)
        shadowOf(Looper.getMainLooper()).idle()

        assertTrue(engine.getSubtitleTracks().none { it["externalFilename"] == uri })
        assertEquals(0, engine.getCurrentSubtitleTrack())
    }
}
