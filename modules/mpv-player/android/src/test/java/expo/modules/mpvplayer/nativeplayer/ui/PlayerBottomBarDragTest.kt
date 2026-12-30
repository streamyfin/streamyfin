package expo.modules.mpvplayer.nativeplayer.ui

import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import expo.modules.mpvplayer.nativeplayer.MetadataRecord
import expo.modules.mpvplayer.nativeplayer.PlayerPresentConfigRecord
import expo.modules.mpvplayer.nativeplayer.PlayerTestLooper
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.StreamConfigRecord
import expo.modules.mpvplayer.nativeplayer.engine.RecordingLocalEngine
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

/** A finger on the phone's bar while the length under it changes. Native graphics: see AudioPlayerScreenTest. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PlayerBottomBarDragTest {
    private val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
    private val engine = RecordingLocalEngine()
    private val viewModel = PlayerViewModel().also {
        it.engine = engine
        it.applyCapabilities(pictureInPictureSupported = false, allowCast = false)
        it.apply(film(startAt = 0.0))
    }

    private fun film(startAt: Double) = PlayerPresentConfigRecord().apply {
        stream = StreamConfigRecord().apply {
            url = "https://server/film"
            startPositionSec = startAt
        }
        metadata = MetadataRecord().apply {
            itemId = "film"
            durationSec = 7200.0
        }
    }

    private fun plays(length: Double) = viewModel.onPositionChanged(600.0, duration = length, cacheSeconds = 0.0)

    @Before
    fun show() {
        PlayerTestLooper.holdFrames()
        plays(7200.0)
        viewModel.onPauseChanged(isPaused = false)
        activity.setContentView(ComposeView(activity).apply { setContent { PlayerBottomBar(viewModel) } })
        PlayerTestLooper.run()
    }

    @After
    fun close() {
        viewModel.willTeardown()
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    private fun views(root: View): List<View> =
        if (root is ViewGroup) listOf(root) + (0 until root.childCount).flatMap { views(root.getChildAt(it)) } else listOf(root)

    private fun bar(): Rect {
        fun walk(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::walk)
        val root = views(activity.findViewById(android.R.id.content)).filterIsInstance<ViewRootForTest>().first()
        return walk(root.semanticsOwner.rootSemanticsNode).first {
            viewModel.playbackPositionLabel in it.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty()
        }.boundsInWindow
    }

    private var downAt = 0L

    private fun finger(action: Int, fraction: Float) {
        val bar = bar()
        if (action == MotionEvent.ACTION_DOWN) downAt = SystemClock.uptimeMillis()
        val event = MotionEvent.obtain(downAt, SystemClock.uptimeMillis(), action, bar.left + bar.width * fraction, bar.center.y, 0)
        activity.window.decorView.dispatchTouchEvent(event)
        event.recycle()
        PlayerTestLooper.run()
    }

    private fun drag() {
        finger(MotionEvent.ACTION_DOWN, 0.2f)
        finger(MotionEvent.ACTION_MOVE, 0.4f)
        finger(MotionEvent.ACTION_MOVE, 0.5f)
        assertTrue(viewModel.isScrubbing)
        assertEquals(1, engine.pauses)
    }

    private fun soughtTo() = engine.seeks.single().removePrefix("seekTo ").toDouble()

    // Auto quality lands under the finger, and the new stream's own length is a little off the one shown.
    @Test
    fun aNewStreamUnderAHeldDragPlaysOnOnRelease() {
        drag()
        viewModel.prepareForReload()
        viewModel.apply(film(startAt = 600.0))
        PlayerTestLooper.run()
        plays(7198.3)
        PlayerTestLooper.run()

        finger(MotionEvent.ACTION_UP, 0.5f)

        assertFalse(viewModel.isScrubbing)
        assertEquals(1, engine.played)
        assertEquals(emptyList<String>(), engine.seeks)
    }

    @Test
    fun aHeldDragOutlivesALengthThatChanges() {
        drag()
        plays(3600.0)
        PlayerTestLooper.run()

        finger(MotionEvent.ACTION_MOVE, 0.75f)
        finger(MotionEvent.ACTION_UP, 0.75f)

        assertFalse(viewModel.isScrubbing)
        assertEquals(1, engine.played)
        assertEquals(2700.0, soughtTo(), 30.0)
    }

    @Test
    fun aTapSeeksInTheLengthShownNow() {
        plays(3600.0)
        PlayerTestLooper.run()

        finger(MotionEvent.ACTION_DOWN, 0.5f)
        finger(MotionEvent.ACTION_UP, 0.5f)

        assertEquals(1800.0, soughtTo(), 30.0)
    }
}
