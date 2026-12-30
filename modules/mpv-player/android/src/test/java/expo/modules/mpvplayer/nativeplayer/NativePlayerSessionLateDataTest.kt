package expo.modules.mpvplayer.nativeplayer

import android.view.SurfaceView
import android.view.WindowManager
import androidx.activity.ComponentActivity
import expo.modules.kotlin.Promise
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * What JS sends once the player answered that it is up, while its engine still starts. mpv takes about 100 ms to
 * start, and the config used to be applied only then, over what had come in between: a downloaded episode, whose
 * neighbours are known at once, lost its next episode button about every other time.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativePlayerSessionLateDataTest {
    /** Holds the renderer, as a player still closing does: the engine under test waits for it. */
    private val previousPlayer = Any()
    private var answered = 0
    private val emitted = mutableListOf<String>()
    private val promise = object : Promise {
        override fun resolve(value: Any?) { answered++ }
        override fun reject(code: String?, message: String?, cause: Throwable?) {
            throw AssertionError("$code: $message")
        }
    }
    private val activity by lazy { Robolectric.buildActivity(ComponentActivity::class.java).setup().get() }
    private val session = NativePlayerSession(
        emit = { event, _ -> emitted += event },
        onTornDown = {},
        presenterProvider = { activity },
    )
    private val viewModel get() = session.viewModel

    @Before
    fun presentWhileTheRendererIsHeld() {
        PlayerTestLooper.holdFrames()
        MpvOwnership.claim(MpvOwnership.Owner.EMBEDDED_VIEW, previousPlayer) {}
        session.present(config("first"), promise)
        PlayerTestLooper.run()
        assertEquals("JS is told the player is up", 1, answered)
    }

    // The renderer token is process-wide: held, it would keep the next test's engine from starting.
    @After
    fun releaseTheRenderer() {
        session.teardownImmediately()
        MpvOwnership.release(previousPlayer)
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    // ExoPlayer: mpv's native library does not load on the JVM.
    private fun config(item: String) = PlayerPresentConfigRecord().apply {
        engine = "exoplayer"
        // Nothing listens on the discard port: these tests need no media.
        stream = StreamConfigRecord().apply { url = "http://127.0.0.1:9/Videos/$item/stream.mkv" }
        metadata = MetadataRecord().apply { itemId = item }
    }

    private fun startTheEngine() {
        MpvOwnership.release(previousPlayer)
        PlayerTestLooper.run()
        assertEquals(MpvOwnership.Owner.NATIVE_SESSION, MpvOwnership.owner)
    }

    /** Robolectric lays out no window, so it never creates the surface a stream waits for. */
    private fun createTheSurface() {
        session.surfaceCreated(SurfaceView(RuntimeEnvironment.getApplication()).holder)
        PlayerTestLooper.run()
    }

    private fun keepsScreenOn() =
        activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON != 0

    @Test
    fun theNextEpisodeIsKept() {
        viewModel.updateNextEpisode(NextEpisodeRecord().apply { itemId = "second" })
        startTheEngine()
        assertEquals("second", viewModel.nextEpisode?.itemId)
    }

    @Test
    fun theEpisodeListIsKept() {
        viewModel.updateEpisodeList(listOf(EpisodeListItemRecord().apply { itemId = "first"; isCurrent = true }))
        startTheEngine()
        assertEquals(listOf("first"), viewModel.episodeList.map { it.itemId })
    }

    @Test
    fun theSegmentsAreKept() {
        viewModel.updateSegments(listOf(MediaSegmentRecord().apply { type = "Intro"; startSec = 10.0; endSec = 60.0 }))
        startTheEngine()
        assertEquals(listOf("Intro"), viewModel.segments.map { it.type })
    }

    @Test
    fun theSyncPlayGroupIsKept() {
        viewModel.updateSyncPlay(SyncPlayStateRecord().apply { groupId = "group"; connected = true })
        startTheEngine()
        assertEquals("group", viewModel.syncPlay?.groupId)
    }

    // Another episode asked for before the engine started: its own late data is kept the same way.
    @Test
    fun aLoadBeforeTheEngineStartsKeepsWhatFollowsIt() {
        session.load(config("second"))
        PlayerTestLooper.run()
        assertEquals("second", viewModel.metadata?.itemId)

        viewModel.updateNextEpisode(NextEpisodeRecord().apply { itemId = "third" })
        startTheEngine()
        assertEquals("second", viewModel.metadata?.itemId)
        assertEquals("third", viewModel.nextEpisode?.itemId)
    }

    // load comes on Expo's queue and its config is applied on main. Answered before that, JS sent the new
    // episode's data first and the config erased it.
    @Test
    fun aLoadAnswersOnceItsConfigIsApplied() {
        startTheEngine()
        var itemAtAnswer: String? = null
        Thread { session.load(config("second")) { itemAtAnswer = viewModel.metadata?.itemId } }.apply { start(); join() }
        PlayerTestLooper.run()
        assertEquals("second", itemAtAnswer)
    }

    // JS refuses the next episode until the stream loads. Left marked as asked for, it could not be asked for again:
    // the button was dead, and the end of the file closed the player.
    @Test
    fun aNextEpisodeTappedBeforeTheEngineStartsCanBeTappedAgain() {
        viewModel.updateNextEpisode(NextEpisodeRecord().apply { itemId = "second" })
        viewModel.playNextEpisodeNow()
        startTheEngine()
        createTheSurface()
        viewModel.playNextEpisodeNow()
        assertEquals(2, emitted.count { it == "onNextEpisodeRequested" })
    }

    // The engine can be up before its surface, and the stream still waits then: JS refuses this tap as well.
    @Test
    fun aNextEpisodeTappedBeforeTheSurfaceIsReadyCanBeTappedAgain() {
        startTheEngine()
        viewModel.updateNextEpisode(NextEpisodeRecord().apply { itemId = "second" })
        viewModel.playNextEpisodeNow()
        createTheSurface()
        viewModel.playNextEpisodeNow()
        assertEquals(2, emitted.count { it == "onNextEpisodeRequested" })
    }

    // The same episode loaded again, for another audio track: a countdown the user cancelled stays cancelled.
    @Test
    fun aReloadOfTheEpisodeKeepsItsCountdownCancelled() {
        startTheEngine()
        createTheSurface()
        val next = NextEpisodeRecord().apply { itemId = "second"; countdownSeconds = 30.0 }
        viewModel.updateNextEpisode(next)
        viewModel.cancelNextEpisodeCountdown()
        session.load(config("first"))
        PlayerTestLooper.run()
        // The load clears it and JS sends it again: without it, the end of the file would ask for nothing anyway.
        viewModel.updateNextEpisode(next)
        viewModel.onPlaybackEnded()
        assertEquals(0, emitted.count { it == "onNextEpisodeRequested" })
    }

    // Another quality picked in a pause: the film opens paused, and nothing ever plays to say the screen may sleep.
    @Test
    fun aReloadOfAPausedFilmLetsTheScreenSleepOnceLoaded() {
        startTheEngine()
        createTheSurface()
        viewModel.onLoadingChanged(false)
        viewModel.onPauseChanged(false)
        viewModel.onPauseChanged(true)
        assertFalse("a pause lets the screen sleep", keepsScreenOn())

        session.load(config("first").apply { stream.autoplay = false })
        PlayerTestLooper.run()
        assertTrue("the screen stays on while the stream loads", keepsScreenOn())
        viewModel.onLoadingChanged(false)
        assertFalse("loaded and still paused, the screen may sleep", keepsScreenOn())
    }

    // The same, asked for before the engine started: the stream only waits, and its pause is as long.
    @Test
    fun aPausedLoadBeforeTheEngineStartsLetsTheScreenSleepOnceLoaded() {
        session.load(config("first").apply { stream.autoplay = false })
        PlayerTestLooper.run()
        assertTrue("the screen stays on while the engine starts", keepsScreenOn())

        startTheEngine()
        createTheSurface()
        viewModel.onLoadingChanged(false)
        assertFalse("loaded and still paused, the screen may sleep", keepsScreenOn())
    }

    // Replaced by one that plays before the engine started: it stays on, as for a first stream.
    @Test
    fun aPlayingLoadAfterAPausedOneKeepsTheScreenOn() {
        session.load(config("first").apply { stream.autoplay = false })
        session.load(config("first"))
        PlayerTestLooper.run()
        viewModel.onLoadingChanged(false)
        assertTrue("not started yet, the screen stays on", keepsScreenOn())
    }

    // No engine will load what comes next: the error stays, rather than a spinner nothing ends.
    @Test
    fun aLoadKeepsTheErrorOfAnEngineThatNeverStarted() {
        viewModel.onError("Failed to start renderer")
        session.load(config("second"))
        PlayerTestLooper.run()
        assertEquals("Failed to start renderer", viewModel.errorMessage)
    }
}
