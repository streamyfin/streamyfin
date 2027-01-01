package expo.modules.mpvplayer.nativeplayer.ui

import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inspector.WindowInspector
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import expo.modules.mpvplayer.nativeplayer.PlayerPresentConfigRecord
import expo.modules.mpvplayer.nativeplayer.PlayerTestLooper
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.StreamConfigRecord
import expo.modules.mpvplayer.nativeplayer.SystemVolumeController
import expo.modules.mpvplayer.nativeplayer.engine.RecordingLocalEngine
import expo.modules.mpvplayer.nativeplayer.ui.remote.SheetActivity
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * What the phone's own controls tell the delay that hides them: a menu, the subtitle size panel, a finger on the
 * volume. Native graphics: see AudioPlayerScreenTest.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ControlsHoldTest {
    // A menu's window has a title of its own, read from resources: on a plain activity it fails to open, in silence.
    private val activity = Robolectric.buildActivity(SheetActivity::class.java).setup().get()
    private val viewModel = PlayerViewModel().also { it.engine = RecordingLocalEngine() }

    @Before
    fun play() {
        PlayerTestLooper.holdFrames()
        viewModel.applyCapabilities(pictureInPictureSupported = false)
        viewModel.apply(PlayerPresentConfigRecord().apply {
            stream = StreamConfigRecord().apply { url = "https://server/stream" }
        })
        viewModel.onLoadingChanged(isLoading = false)
        viewModel.onPauseChanged(isPaused = false)
    }

    @After
    fun close() {
        viewModel.willTeardown()
        // An open menu asks for a frame after each one: left up, it would hold Compose for the tests after it.
        activity.setContentView(View(activity))
        settle()
        PlayerTestLooper.releaseFrames()
    }

    // A menu fades in and out over several frames.
    private fun settle() = repeat(10) { PlayerTestLooper.run() }

    private fun pass(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    private fun show(content: @Composable () -> Unit) {
        activity.setContentView(ComposeView(activity).apply { setContent { content() } })
        viewModel.showControls()
        settle()
    }

    private fun views(root: View): List<View> =
        if (root is ViewGroup) listOf(root) + (0 until root.childCount).flatMap { views(root.getChildAt(it)) } else listOf(root)

    /** The screen's nodes and those of an open menu, which has a window of its own. */
    private fun nodes(): List<SemanticsNode> {
        fun walk(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::walk)
        return WindowInspector.getGlobalWindowViews().flatMap(::views).filterIsInstance<ViewRootForTest>()
            .flatMap { walk(it.semanticsOwner.rootSemanticsNode) }
    }

    private fun press(description: String) = nodes()
        .single { description in it.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() }.press()

    private fun SemanticsNode.press() {
        config[SemanticsActions.OnClick].action!!()
        settle()
    }

    private fun SemanticsNode.texts() = config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }

    private fun showBar() = show { if (viewModel.controlsVisible) PlayerTopBar(viewModel, compact = false) }

    @Test
    fun aMenuLeftOpenKeepsItsControls() {
        showBar()
        press("Speed")
        pass(20_000)
        assertTrue(viewModel.controlsVisible)

        // Fails too if the menu closed meanwhile.
        nodes().single { "1.5×" in it.texts() }.press()
        pass(3_000)
        assertTrue("the whole delay starts over", viewModel.controlsVisible)
        pass(1_500)
        assertFalse(viewModel.controlsVisible)
    }

    // The bar takes its open menu along: a hold left behind would keep the next controls up for good.
    @Test
    fun aMenuThatLeavesWithItsBarHoldsNothing() {
        showBar()
        press("Speed")
        viewModel.toggleControls()
        settle()
        viewModel.showControls()
        pass(4_500)
        assertFalse(viewModel.controlsVisible)
    }

    @Test
    fun theSubtitleSizePanelStaysUntilItIsClosed() {
        viewModel.showSubtitleScaleOverlay = true
        show { if (viewModel.showSubtitleScaleOverlay) SubtitleScaleOverlay(viewModel) }
        pass(20_000)
        assertTrue(viewModel.showSubtitleScaleOverlay)
        assertTrue(viewModel.controlsVisible)

        press("Close")
        assertFalse(viewModel.showSubtitleScaleOverlay)
        pass(4_500)
        assertFalse(viewModel.controlsVisible)
    }

    @Test
    fun aVolumeDragCutShortByTheLockLetsGo() {
        val volume = SystemVolumeController(activity).also { viewModel.volumeController = it }
        show { GesturePlane(viewModel) }
        val down = SystemClock.uptimeMillis()
        val window = activity.window.decorView
        fun touch(action: Int, share: Float) {
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, window.width * 0.8f, window.height * share, 0)
            window.dispatchTouchEvent(event)
            event.recycle()
            settle()
        }
        touch(MotionEvent.ACTION_DOWN, 0.6f)
        touch(MotionEvent.ACTION_MOVE, 0.5f)
        touch(MotionEvent.ACTION_MOVE, 0.4f)
        assertTrue("the drag holds the volume", volume.isUserInteracting)

        viewModel.lockControls()
        settle()
        assertFalse(volume.isUserInteracting)
    }
}
