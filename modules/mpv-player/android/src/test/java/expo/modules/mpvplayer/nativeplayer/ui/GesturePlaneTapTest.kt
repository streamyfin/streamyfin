package expo.modules.mpvplayer.nativeplayer.ui

import android.os.SystemClock
import android.view.MotionEvent
import android.view.ViewConfiguration
import androidx.activity.ComponentActivity
import androidx.compose.ui.platform.ComposeView
import expo.modules.mpvplayer.nativeplayer.MetadataRecord
import expo.modules.mpvplayer.nativeplayer.PlayerPresentConfigRecord
import expo.modules.mpvplayer.nativeplayer.PlayerTestLooper
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.StreamConfigRecord
import expo.modules.mpvplayer.nativeplayer.UIOptionsRecord
import expo.modules.mpvplayer.nativeplayer.engine.RecordingLocalEngine
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Taps on the picture: how soon the controls answer (#2280), and what a double tap does. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class GesturePlaneTapTest {
    private val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
    private val engine = RecordingLocalEngine()
    private val viewModel = PlayerViewModel().also {
        it.engine = engine
        it.applyCapabilities(pictureInPictureSupported = false, allowCast = false)
    }

    @Before
    fun holdFrames() = PlayerTestLooper.holdFrames()

    @After
    fun close() {
        waitOutTheDoubleTap()
        viewModel.willTeardown()
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    private fun show(doubleTapToSeek: Boolean) {
        viewModel.apply(PlayerPresentConfigRecord().apply {
            stream = StreamConfigRecord().apply { url = "https://server/film" }
            metadata = MetadataRecord().apply {
                itemId = "film"
                durationSec = 7200.0
            }
            ui = UIOptionsRecord().apply { doubleTapToSeekEnabled = doubleTapToSeek }
        })
        viewModel.onPositionChanged(600.0, duration = 7200.0, cacheSeconds = 0.0)
        viewModel.controlsVisible = false
        activity.setContentView(ComposeView(activity).apply { setContent { GesturePlane(viewModel) } })
        PlayerTestLooper.run()
    }

    /** Down and up in the right half. The clock moves by a few frames, well inside the double tap timeout. */
    private fun tap() {
        val view = activity.window.decorView
        val downAt = SystemClock.uptimeMillis()
        listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP).forEach { action ->
            val event = MotionEvent.obtain(downAt, SystemClock.uptimeMillis(), action, view.width * 0.75f, view.height / 2f, 0)
            view.dispatchTouchEvent(event)
            event.recycle()
            PlayerTestLooper.run()
        }
    }

    /**
     * Compose waits for the second tap with a coroutine delay, on the wall clock and not on
     * Robolectric's. After every test too: a delay that ends between two tests loses its message,
     * and Compose draws nothing more for the rest of the run.
     */
    private fun waitOutTheDoubleTap() {
        val end = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(ViewConfiguration.getDoubleTapTimeout() + 200L)
        while (System.nanoTime() < end) {
            Thread.sleep(10)
            PlayerTestLooper.run()
        }
    }

    @Test
    fun aTapShowsTheControlsAtOnceWhenNoDoubleTapSeeks() {
        show(doubleTapToSeek = false)

        tap()

        assertTrue(viewModel.controlsVisible)
    }

    @Test
    fun aDoubleTapStillSeeksAndLeavesTheControlsAlone() {
        show(doubleTapToSeek = true)

        tap()
        tap()
        assertEquals("the right half goes forward", true, viewModel.doubleTapSeekForward)
        waitOutTheDoubleTap()

        assertFalse(viewModel.controlsVisible)
    }

    // The setting can change between two episodes, under the same screen.
    @Test
    fun aSingleTapWaitsOnlyWhileADoubleTapSeeks() {
        show(doubleTapToSeek = true)

        tap()
        assertFalse(viewModel.controlsVisible)
        waitOutTheDoubleTap()

        assertTrue(viewModel.controlsVisible)
    }
}
