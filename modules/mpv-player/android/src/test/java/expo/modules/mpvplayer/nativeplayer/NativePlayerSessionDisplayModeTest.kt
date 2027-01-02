package expo.modules.mpvplayer.nativeplayer

import android.app.UiModeManager
import android.content.Context
import android.content.res.Configuration
import android.os.Looper
import android.view.Display
import android.view.SurfaceView
import androidx.activity.ComponentActivity
import expo.modules.kotlin.Promise
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.RecordingLocalEngine
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDisplayManager

/**
 * Refresh-rate matching asks the window for a display mode; the window applies it a few frames later. The stream has
 * to wait for that instead of loading into the mode the display is leaving.
 *
 * Measured on the box this was found on (SEI Robotics/AcerAITV, Amlogic, API 34, direct play 4K HEVC + E-AC3
 * passthrough): the attribute was set and `engine.load` called 3 ms later, while the window manager only applied the
 * mode ~210 ms in, and the HDMI link then renegotiated (avmute, HDCP restart, the raw E-AC3 output torn down and
 * reopened). The decoder and the audio output were created inside that renegotiation, and a skip landing in it is the
 * case where audio and video came back apart. With `matchRefreshRate` off, no renegotiation happens and the audio
 * output is opened right after the decoder is allocated.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativePlayerSessionDisplayModeTest {
    /** Notes in order what the session asks of its engine. */
    private class OrderedEngine(base: RecordingLocalEngine = RecordingLocalEngine()) : PlayerEngine by base {
        val asked = mutableListOf<String>()
        override fun load(config: VideoLoadConfig) { asked += "load" }
        override fun play() { asked += "play" }
        override fun pause() { asked += "pause" }
    }

    private val engine = OrderedEngine()
    private val controller by lazy { Robolectric.buildActivity(ComponentActivity::class.java).setup() }
    private val holder by lazy { SurfaceView(RuntimeEnvironment.getApplication()).holder }
    private val promise = object : Promise {
        override fun resolve(value: Any?) {}
        override fun reject(code: String?, message: String?, cause: Throwable?) {
            throw AssertionError("$code: $message")
        }
    }
    private val session = NativePlayerSession(
        emit = { _, _ -> },
        onTornDown = {},
        presenterProvider = { controller.get() },
    )
    private val viewModel get() = session.viewModel

    /** The mode the content's rate needs: a 24 Hz mode the panel is not on. */
    private lateinit var twentyFour: Display.Mode

    @Before
    fun aTelevisionOffTheContentRate() {
        PlayerTestLooper.holdFrames()
        val activity = controller.get()
        shadowOf(activity.getSystemService(Context.UI_MODE_SERVICE) as UiModeManager)
            .setCurrentModeType(Configuration.UI_MODE_TYPE_TELEVISION)
        val display = activity.windowManager.defaultDisplay
        val current = display.mode
        twentyFour = displayMode(current.modeId + 100, current.physicalWidth, current.physicalHeight, 23.976f)
        ShadowDisplayManager.setSupportedModes(display.displayId, current, twentyFour)
    }

    @After
    fun closeThePlayer() {
        session.teardownImmediately()
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    // The window asked for 24 Hz and has not applied it: the stream is not the engine's yet.
    @Test
    fun theStreamWaitsForTheModeItAskedFor() {
        openTheFilm(contentFrameRate = 23.976025)

        assertEquals(
            "the window asked for the 24 Hz mode",
            twentyFour.modeId,
            controller.get().window.attributes.preferredDisplayModeId,
        )
        assertEquals("nothing was handed to the engine yet", emptyList<String>(), engine.asked)
    }

    // A refused or slow switch must never hold playback: the stream opens anyway.
    @Test
    fun aModeThatNeverArrivesStillPlays() {
        openTheFilm(contentFrameRate = 23.976025)
        assertEquals(emptyList<String>(), engine.asked)

        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(2))

        assertEquals(listOf("load", "play"), engine.asked)
    }

    // Nothing to match is nothing to wait for: the stream opens in the same call.
    @Test
    fun aConfigWithNoContentRateLoadsAtOnce() {
        openTheFilm(contentFrameRate = null)

        assertEquals(listOf("load", "play"), engine.asked)
    }

    // A stream that arrives with no surface still supersedes the one waiting: its wait must not hand it over afterwards.
    @Test
    fun aStreamThatArrivesWithNoSurfaceSupersedesTheWait() {
        openTheFilm(contentFrameRate = 23.976025)
        assertEquals(emptyList<String>(), engine.asked)

        session.surfaceDestroyed(holder)
        session.load(config(23.976025))

        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(2))
        assertEquals("the superseded stream never loads", emptyList<String>(), engine.asked)

        session.surfaceCreated(holder)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(2))
        assertEquals("the stream queued behind it does", listOf("load", "play"), engine.asked)
    }

    // A pause given while the display settles wins over the autoplay the config carried, as it does for a stream
    // waiting for its surface: the load must not play it back.
    @Test
    fun aPauseGivenDuringTheDisplayWaitWins() {
        openTheFilm(contentFrameRate = 23.976025)
        assertEquals(emptyList<String>(), engine.asked)

        viewModel.pause()
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(2))

        // The pause reaches the outgoing engine, then the stream opens paused.
        assertEquals(listOf("pause", "load", "pause"), engine.asked)
    }

    // An in-place swap leaves the outgoing stream playing while the display settles: what keeps its end and its
    // position off the replacement is the gate on the engine's reports (GatedEngineReportsTest), not a pause.
    @Test
    fun aSwapWaitsWithoutTouchingTheOutgoingStream() {
        openTheFilm(contentFrameRate = null)
        assertEquals(listOf("load", "play"), engine.asked)
        engine.asked.clear()

        session.load(config(23.976025))

        assertEquals(emptyList<String>(), engine.asked)
    }

    private fun openTheFilm(contentFrameRate: Double?) {
        session.present(config(contentFrameRate), promise)
        PlayerTestLooper.run()
        // Presented with ExoPlayer, as mpv's native library does not load on the JVM.
        session.engine?.stop()
        session.engine = engine
        viewModel.engine = engine
        session.surfaceCreated(holder)
    }

    private fun config(contentFrameRate: Double?) = PlayerPresentConfigRecord().apply {
        engine = "exoplayer"
        stream = StreamConfigRecord().apply {
            url = "http://127.0.0.1:9/Videos/film/stream.mkv"
            autoplay = true
            this.contentFrameRate = contentFrameRate
        }
        metadata = MetadataRecord().apply { itemId = "film" }
    }

    /**
     * `Display.Mode` is hidden from the SDK, so it cannot be constructed from a test: the JVM runs against
     * Robolectric's `android-all`, where the constructor exists.
     */
    private fun displayMode(id: Int, width: Int, height: Int, refreshRate: Float): Display.Mode {
        val constructor = Display.Mode::class.java.getDeclaredConstructor(
            Int::class.javaPrimitiveType,
            Int::class.javaPrimitiveType,
            Int::class.javaPrimitiveType,
            Float::class.javaPrimitiveType,
        )
        constructor.isAccessible = true
        return constructor.newInstance(id, width, height, refreshRate)
    }
}
