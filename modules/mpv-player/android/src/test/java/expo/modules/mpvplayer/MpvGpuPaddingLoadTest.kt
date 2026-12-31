package expo.modules.mpvplayer

import android.app.UiModeManager
import android.content.Context
import android.content.res.Configuration
import dev.jdtech.mpv.MPVLib as LibMPV
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow

/** When a TV's renderer on "gpu" tells mpv how to draw, from one file to the next. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [HungLibMpv::class], instrumentedPackages = ["dev.jdtech.mpv"])
class MpvGpuPaddingLoadTest {
    private lateinit var renderer: MPVLayerRenderer
    private lateinit var mpv: HungLibMpv
    private val measured = CountDownLatch(1)

    @Before fun setUp() {
        val app = RuntimeEnvironment.getApplication()
        shadowOf(app.getSystemService(Context.UI_MODE_SERVICE) as UiModeManager)
            .setCurrentModeType(Configuration.UI_MODE_TYPE_TELEVISION)
        renderer = MPVLayerRenderer(app, voDriver = "gpu")
        val lib = Shadow.newInstanceOf(LibMPV::class.java)
        mpv = Shadow.extract(lib)
        mpv.coreAnswers.countDown()
        val wrapper = MPVLib::class.java.getDeclaredConstructor(LibMPV::class.java)
            .apply { isAccessible = true }
            .newInstance(lib)
        set("mpv", wrapper)
        set("isRunning", true)
    }

    @After fun tearDown() {
        measured.countDown()
        renderer.stop()
    }

    private fun set(field: String, value: Any) =
        MPVLayerRenderer::class.java.getDeclaredField(field)
            .apply { isAccessible = true }
            .set(renderer, value)

    private fun load(name: String) {
        val call = "loadfile https://server/$name"
        renderer.load(VideoLoadConfig(url = "https://server/$name"))
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (call !in mpv.received && System.nanoTime() < deadline) Thread.sleep(5)
        assertTrue("mpv never got $call: ${mpv.received}", call in mpv.received)
    }

    private fun measures(width: Int, height: Int, fps: Double) = mpv.properties.putAll(
        mapOf(
            "current-tracks/video/demux-w" to width,
            "current-tracks/video/demux-h" to height,
            "container-fps" to fps,
        ),
    )

    private fun choices() = mpv.received.filter { it.startsWith("gpu-dumb-mode=") }

    @Test fun cropsBeforeEachFileOpensAndLeavesFast4kToMpv() {
        load("fast-4k")
        assertTrue(mpv.received.indexOf("gpu-dumb-mode=no") in 0 until mpv.received.indexOf("loadfile https://server/fast-4k"))
        measures(3840, 2160, 60.0)
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        load("film")
        measures(1920, 818, 24.0)
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        assertEquals(listOf("no", "auto", "no", "no"), choices().map { it.substringAfter("=") })
    }

    // mpv answers for the old file once the next one is already on its way.
    @Test fun aReplacedFast4kFileDoesNotChooseForTheNextOne() {
        load("fast-4k")
        measures(3840, 2160, 60.0)
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        val measuring = CountDownLatch(1)
        mpv.whileWorkingOn = {
            if (it == "get container-fps") {
                measuring.countDown()
                measured.await()
            }
        }
        val events = thread { renderer.event(MPVLib.MPV_EVENT_FILE_LOADED) }
        assertTrue(measuring.await(5, TimeUnit.SECONDS))
        load("film")
        measured.countDown()
        events.join(5_000)
        assertFalse(events.isAlive)
        assertEquals(listOf("gpu-dumb-mode=no", "gpu-dumb-mode=no"), choices())
    }
}
