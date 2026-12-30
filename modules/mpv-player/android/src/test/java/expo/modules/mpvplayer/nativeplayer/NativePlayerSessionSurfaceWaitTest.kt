package expo.modules.mpvplayer.nativeplayer

import android.os.Looper
import android.view.Surface
import android.view.SurfaceView
import android.view.WindowManager
import androidx.activity.ComponentActivity
import expo.modules.kotlin.Promise
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.RecordingLocalEngine
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A film reloaded while the app is away: with no surface to draw on, its stream waits for the return. A play or a
 * pause given meanwhile reached the engine only, and the stream then opened as it had been asked to before.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativePlayerSessionSurfaceWaitTest {
    /** Notes in order what the session asks of its engine, mpv or ExoPlayer: it drives both the same way. */
    private class OrderedEngine(base: RecordingLocalEngine = RecordingLocalEngine()) : PlayerEngine by base {
        val asked = mutableListOf<String>()
        override fun load(config: VideoLoadConfig) { asked += "load" }
        override fun play() { asked += "play" }
        override fun pause() { asked += "pause" }
        override fun recoverVideoOutput(surface: Surface?) { asked += "recover" }
    }

    private val engine = OrderedEngine()
    private val controller by lazy { Robolectric.buildActivity(ComponentActivity::class.java).setup() }
    private val holder by lazy { SurfaceView(RuntimeEnvironment.getApplication()).holder }
    /** The play state each onLoad gave JS. */
    private val openedPlaying = mutableListOf<Any?>()
    private val promise = object : Promise {
        override fun resolve(value: Any?) {}
        override fun reject(code: String?, message: String?, cause: Throwable?) {
            throw AssertionError("$code: $message")
        }
    }
    private val session = NativePlayerSession(
        emit = { event, payload -> if (event == "onLoad") openedPlaying += payload["isPlaying"] },
        onTornDown = {},
        presenterProvider = { controller.get() },
    )
    private val viewModel get() = session.viewModel

    @Before
    fun openTheFilm() {
        PlayerTestLooper.holdFrames()
        session.present(config("film", autoplay = true), promise)
        PlayerTestLooper.run()
        // Presented with ExoPlayer, as mpv's native library does not load on the JVM. Stopped, it gives back the
        // renderer, which is process-wide.
        session.engine?.stop()
        session.engine = engine
        viewModel.engine = engine
        session.surfaceCreated(holder)
        PlayerTestLooper.run()
        assertEquals(listOf("load", "play"), engine.asked)
        openedPlaying.clear()
    }

    @After
    fun closeThePlayer() {
        session.teardownImmediately()
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    private fun config(stream: String, autoplay: Boolean) = PlayerPresentConfigRecord().apply {
        engine = "exoplayer"
        this.stream = StreamConfigRecord().apply {
            url = "http://127.0.0.1:9/Videos/$stream/stream.mkv"
            this.autoplay = autoplay
        }
        metadata = MetadataRecord().apply { itemId = "film" }
    }

    private fun leaveTheApp() {
        controller.pause().stop()
        session.surfaceDestroyed(holder)
        PlayerTestLooper.run()
    }

    private fun reload(stream: String = "film-480p", autoplay: Boolean) {
        session.load(config(stream, autoplay))
        PlayerTestLooper.run()
    }

    /** What the engine is asked for on the way back, up to the end of the resume recovery's delay. */
    private fun comeBack(): List<String> {
        engine.asked.clear()
        controller.restart().start().resume()
        session.surfaceCreated(holder)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
        return engine.asked.toList()
    }

    @Test
    fun aPlayGivenDuringTheWaitWins() {
        leaveTheApp()
        reload(autoplay = false)
        viewModel.play()
        assertEquals(listOf("load", "play"), comeBack())
        assertEquals("JS is told it plays", listOf<Any?>(true), openedPlaying)
    }

    @Test
    fun aPauseGivenDuringTheWaitWins() {
        leaveTheApp()
        reload(autoplay = true)
        viewModel.pause()
        assertEquals(listOf("load", "pause"), comeBack())
        assertEquals("JS is told it is paused", listOf<Any?>(false), openedPlaying)

        // Nothing ever plays to say the screen may sleep.
        viewModel.onLoadingChanged(false)
        val flags = controller.get().window.attributes.flags
        assertFalse("the screen may sleep", flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON != 0)
    }

    @Test
    fun aFilmReloadedToStayPausedStaysPausedWithoutAnOrder() {
        leaveTheApp()
        reload(autoplay = false)
        assertEquals(listOf("load", "pause"), comeBack())
    }

    @Test
    fun aFilmReloadedToPlayPlaysWithoutAnOrder() {
        leaveTheApp()
        reload(autoplay = true)
        assertEquals(listOf("load", "play"), comeBack())
    }

    // Leaving pauses a film that plays: one whose stream waits comes back paused too, as with nothing changed.
    @Test
    fun aFilmLeftWhileItsStreamWaitsComesBackPaused() {
        viewModel.onPauseChanged(false)
        session.surfaceDestroyed(holder)
        reload(autoplay = true)
        controller.pause().stop()
        assertEquals(listOf("load", "pause"), comeBack())
    }

    // The recovery is only dropped for a new stream: with none, it is what draws a paused film again.
    @Test
    fun aPausedFilmWithNoStreamWaitingIsStillRecovered() {
        leaveTheApp()
        assertEquals(listOf("recover"), comeBack())
    }

    // ExoPlayer skips the load of the stream it already has: only the recovery draws it again.
    @Test
    fun theSameStreamLoadedAgainIsStillRecovered() {
        leaveTheApp()
        reload(stream = "film", autoplay = false)
        assertEquals(listOf("load", "pause", "recover"), comeBack())
    }
}
