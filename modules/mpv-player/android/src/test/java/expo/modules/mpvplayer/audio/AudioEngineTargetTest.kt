package expo.modules.mpvplayer.audio

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Looper
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

/**
 * The audio engine as the lock screen, the notification, a headset and the audio focus see it
 * (MediaPlaybackTarget): every command goes through the core as a remote one, so it is carried out
 * at once and told to the app with its cause. The core is fed by hand, mpv stays out.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AudioEngineTargetTest {
    private class RecordingPlayer : AudioPlayerPort {
        val calls = mutableListOf<String>()
        override fun load(track: AudioTrack, startSeconds: Double, paused: Boolean) {
            calls += "load ${track.id}"
        }
        override fun setNext(track: AudioTrack?) {
            calls += "next ${track?.id}"
        }
        override fun setPaused(paused: Boolean) {
            calls += "paused $paused"
        }
        override fun seek(seconds: Double) {
            calls += "seek $seconds"
        }
        override fun setSpeed(rate: Double) {}
        override fun setVolume(volume: Double) {}
        override fun stop() {
            calls += "stop"
        }
    }

    private val app = RuntimeEnvironment.getApplication()
    private val events = mutableListOf<AudioEvent>()
    private val player = RecordingPlayer()
    private val engines = mutableListOf<AudioEngine>()

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun engine(kind: String, askPlayAfterPausedMs: Long? = null) =
        AudioEngine(app, { events += it }, Looper.getMainLooper(), player).also {
            engines += it
            it.setRemoteControls(kind, 15.0, 30.0, askPlayAfterPausedMs)
        }

    private fun track(id: String) = AudioTrack(id = id, url = "https://server.test/$id", title = id.uppercase())

    private fun lastFocusRequest() =
        shadowOf(app.getSystemService(Context.AUDIO_SERVICE) as AudioManager).lastAudioFocusRequest.audioFocusRequest

    /** A track playing, as the player would report it. */
    private fun playing(engine: AudioEngine) = engine.also {
        it.core.load(AudioTrack(id = "a", url = "https://server.test/a", title = "A"), 0.0, true, 1.0)
        it.core.onFileStarted("a")
        it.core.onFileLoaded("a", 90.0)
        idle()
    }

    /** The end of the track [playing] put on, at its duration: any earlier, the core takes it for a cut. */
    private fun ends(engine: AudioEngine) {
        engine.core.onPosition(90.0)
        engine.core.onEndFile(true)
    }

    private fun lastState() = events.filterIsInstance<AudioEvent.State>().last()

    @After
    fun release() {
        engines.forEach { it.release() }
        idle()
    }

    @Test
    fun musicOffersNextAndPreviousAndNoJumps() {
        val engine = engine("music")

        assertTrue(engine.canSkipToNext)
        assertTrue(engine.canSkipToPrevious)
        assertFalse(engine.jumpControls)
        assertTrue(engine.trackControls)
        assertEquals(AudioAttributes.CONTENT_TYPE_MUSIC, engine.focusContentType)
    }

    @Test
    fun aBookJumpsByTheGivenSeconds() {
        val engine = engine("book")

        assertTrue(engine.jumpControls)
        assertFalse(engine.trackControls)
        assertEquals(AudioAttributes.CONTENT_TYPE_SPEECH, engine.focusContentType)
        assertEquals(15.0, engine.seekBackSeconds, 0.0)
        assertEquals(30.0, engine.seekForwardSeconds, 0.0)
    }

    @Test
    fun theTargetCommandsGoThroughTheCoreAsRemoteOnes() {
        val engine = playing(engine("music"))
        assertTrue(engine.isPlaying)

        engine.pause()
        idle()
        assertEquals("paused true", player.calls.last())
        assertEquals(AudioCause.REMOTE, lastState().cause)
        assertFalse(engine.isPlaying)

        engine.play()
        idle()
        assertEquals("paused false", player.calls.last())
        assertEquals(AudioState.PLAYING, lastState().state)
        assertEquals(AudioCause.REMOTE, lastState().cause)

        engine.seekTo(42.0)
        engine.seekBy(-10.0)
        idle()
        assertEquals(listOf("seek 42.0", "seek 32.0"), player.calls.takeLast(2))
    }

    // Every arming has an id of its own: a long queue kept each one, headers included, until the next load.
    @Test
    fun onlyTheTracksInPlayAreKept() {
        val engine = playing(engine("music"))

        listOf("b", "c", "d").forEach { engine.core.setNext(track(it)) }
        assertEquals(setOf("a", "d"), engine.tracks.keys)

        ends(engine)
        engine.core.setNext(track("e"))
        assertEquals("the one opening stays", setOf("a", "d", "e"), engine.tracks.keys)
        engine.core.onFileStarted("d")
        engine.core.setNext(null)
        assertEquals(setOf("d"), engine.tracks.keys)
    }

    @Test
    fun nextAndPreviousAreAskedOfTheApp() {
        val engine = playing(engine("music"))

        engine.skipToNext()
        engine.skipToPrevious()
        idle()

        assertEquals(
            listOf("next", "previous"),
            events.filterIsInstance<AudioEvent.RemoteRequest>().map { it.request },
        )
    }

    @Test
    fun anInterruptionPausesAndItsEndResumes() {
        val engine = playing(engine("music"))

        engine.pauseForInterruption()
        idle()
        assertEquals(AudioState.PAUSED, lastState().state)
        assertEquals(AudioCause.INTERRUPTION, lastState().cause)

        engine.resumeAfterInterruption()
        idle()
        assertEquals(AudioState.PLAYING, lastState().state)
        assertEquals(AudioCause.INTERRUPTION, lastState().cause)
    }

    // Paused, the clock stopped and no event to say so: what JS reads still follows the command.
    @Test
    fun aCommandThatEmitsNothingStillReachesTheSnapshot() {
        val engine = engine("music")
        engine.perform { it.load(track("a"), 0.0, false, 1.0) }
        idle()

        engine.perform {
            it.setNext(track("b"))
            it.setRate(1.5)
            it.setSleepTimer(60_000L, 0L)
        }
        idle()

        val snapshot = engine.snapshot()!!
        assertEquals("b", snapshot["nextTrackId"])
        assertEquals(1.5, snapshot["rate"])
        assertEquals(60_000.0, snapshot["sleepTimerRemainingMs"])
    }

    // A book put back paused when the app starts: a headset play long after asks the app to rewind first.
    @Test
    fun aTrackLoadedPausedCountsAsPausedFromItsLoad() {
        val engine = engine("book", askPlayAfterPausedMs = 60_000L)
        engine.perform { it.load(track("a"), 0.0, false, 1.0) }
        idle()
        engine.core.onFileStarted("a")
        engine.core.onFileLoaded("a", 90.0)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMinutes(2))

        engine.play()
        idle()

        assertEquals(listOf("play"), events.filterIsInstance<AudioEvent.RemoteRequest>().map { it.request })
        assertFalse(player.calls.contains("paused false"))
    }

    // A chapter title on the lock screen stays when the same track opens again, after a stop or an error:
    // only another track clears it.
    @Test
    fun theSameTrackOpenedAgainKeepsTheTitleTheAppSet() {
        val engine = playing(engine("book"))
        engine.setNowPlaying("Chapter 12", null, null, null, null)
        idle()

        engine.stop()
        idle()
        engine.play()
        idle()

        assertEquals(listOf("load a", "stop", "load a"), player.calls.filter { it.startsWith("load") || it == "stop" })
        assertEquals("Chapter 12", engine.nowPlaying?.title)
    }

    // The title the app set ends with its track: once the next one played without a gap, opening the
    // first again shows its own title, not a chapter from the last time it played.
    @Test
    fun aTrackOpenedAgainAfterAnotherPlayedShowsItsOwnTitle() {
        val engine = playing(engine("book"))
        engine.setNowPlaying("Chapter 12", null, null, null, null)
        engine.perform { it.setNext(track("b")) }
        idle()
        ends(engine)
        engine.core.onFileStarted("b")
        idle()

        engine.perform { it.load(track("a"), 0.0, true, 1.0) }
        idle()

        assertEquals("A", engine.nowPlaying?.title)
    }

    // The session is still on screen while a release destroys mpv: a Play pressed then finds no engine,
    // instead of opening mpv again after the release and keeping it from the next video.
    @Test
    fun aPlayAfterTheReleaseOpensNothing() {
        val engine = playing(engine("music"))

        engine.release()
        engine.play()
        idle()

        assertEquals(listOf("load a", "stop"), player.calls.filter { it.startsWith("load") || it == "stop" })
    }

    // Music, then a book on the same session: the focus it holds is asked for again as speech, which
    // Android leaves to the app to pause rather than ducking it under a navigation prompt.
    @Test
    fun aBookAfterMusicAsksForTheHeldFocusAgainAsSpeech() {
        val engine = playing(engine("music"))
        assertEquals(AudioAttributes.CONTENT_TYPE_MUSIC, lastFocusRequest().audioAttributes.contentType)

        engine.setRemoteControls("book", 15.0, 30.0, null)
        idle()

        assertEquals(AudioAttributes.CONTENT_TYPE_SPEECH, lastFocusRequest().audioAttributes.contentType)
        assertTrue(lastFocusRequest().willPauseWhenDucked())
    }

    // A focus loss pauses through the engine's thread. Until the pause is carried out, the engine says it is on
    // its way, so the controller does not take the playing state from before the loss for a play. Paused
    // already, the core has nothing to say: the pause is still published as done.
    @Test
    fun anInterruptionPauseIsOnItsWayUntilTheEngineCarriesItOut() {
        val engine = playing(engine("music"))

        engine.pauseForInterruption()
        assertTrue(engine.pauseInFlight)
        assertTrue(engine.isPlaying)
        idle()
        assertFalse(engine.pauseInFlight)
        assertFalse(engine.isPlaying)

        engine.pauseForInterruption()
        assertTrue(engine.pauseInFlight)
        idle()
        assertFalse(engine.pauseInFlight)
    }

    @Test
    fun theServiceStaysWhenTheAppIsSwipedAway() {
        assertTrue(engine("music").keepsServiceAfterTaskRemoved)
    }

    // mpv 0.38 put an index before the per-file options of loadfile; before, the options came third.
    @Test
    fun loadfilePutsTheIndexBeforeTheOptionsFromMpv038() {
        assertEquals(
            listOf("loadfile", "u", "replace", "-1", "start=42"),
            AudioEngine.loadfileCommand("u", "replace", "start=42", "mpv v0.40.0").toList(),
        )
        assertEquals(
            listOf("loadfile", "u", "replace", "start=42"),
            AudioEngine.loadfileCommand("u", "replace", "start=42", "mpv 0.37.0").toList(),
        )
        assertEquals(
            listOf("loadfile", "u", "append"),
            AudioEngine.loadfileCommand("u", "append", null, "mpv v0.40.0").toList(),
        )
    }
}
